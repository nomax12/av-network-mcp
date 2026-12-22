import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client, type ClientChannel } from "ssh2";
import { z } from "zod";
import type { ShowRunner } from "./switchSnapshot.js";

/**
 * Reads NETGEAR switches over SSH. NETGEAR's read-only accounts cannot run the `show` commands this
 * needs, so the login is an administrator's. The code therefore refuses to send anything but `show`.
 */

const SwitchLogin = z
  .object({
    name: z.string().min(1),
    host: z.string().min(1),
    port: z.number().int().min(1).max(65535).default(22),
    username: z.string().min(1),
    /** Name of the environment variable that holds the password. The password itself never goes in this file. */
    passwordEnv: z.string().min(1),
    enablePasswordEnv: z.string().min(1).optional(),
    /** The switch's SSH host key fingerprint, as `SHA256:...`. */
    hostKeySha256: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}=?$/, 'must look like "SHA256:..."'),
  })
  .strict();
export type SwitchLogin = z.infer<typeof SwitchLogin>;

export function loadSwitchLogins(path = process.env.AVNET_SWITCHES_CONFIG): SwitchLogin[] {
  if (!path) return [];
  const parsed = z.object({ switches: z.array(SwitchLogin) }).safeParse(JSON.parse(readFileSync(path, "utf8")));
  if (!parsed.success) {
    throw new Error(`AVNET_SWITCHES_CONFIG is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  const names = parsed.data.switches.map((s) => s.name.toLowerCase());
  if (new Set(names).size !== names.length) throw new Error("AVNET_SWITCHES_CONFIG has two switches with the same name.");
  return parsed.data.switches;
}

const PROMPT = /(?:^|[\r\n])\([^()\r\n]{1,64}\)\s?([#>])\s*$/;
const MORE = /--\s*More\s*--[^\r\n]*$/i;
const PASSWORD = /password:\s*$/i;

export function assertShowCommand(command: string): void {
  if (!/^show [a-z0-9 /-]+$/.test(command)) throw new Error(`Refusing to send "${command}": only show commands are allowed.`);
}

const fingerprint = (key: Buffer): string => `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

function readPassword(variable: string): string {
  const value = process.env[variable];
  if (!value) throw new Error(`The environment variable ${variable} is not set.`);
  // It is typed into the console, where a line break would end the password and start a command.
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error(`The environment variable ${variable} contains a line break or control character.`);
  return value;
}

/** Opens a session, hands a `show` runner to `use`, and always closes the session. */
export async function withSwitch<T>(login: SwitchLogin, use: (show: ShowRunner) => Promise<T>, commandTimeoutMs = 20_000): Promise<T> {
  const password = readPassword(login.passwordEnv);
  const enablePassword = login.enablePasswordEnv ? readPassword(login.enablePasswordEnv) : "";
  const client = new Client();
  try {
    const channel = await openShell(client, login, password);
    const session = new Session(channel, commandTimeoutMs);
    let mode = await session.waitForPrompt();
    if (mode === ">") mode = await session.enable(enablePassword);
    if (mode !== "#") throw new Error("The login has no privileged access. NETGEAR needs an administrator account for these commands.");
    return await use(async (command) => {
      assertShowCommand(command);
      return session.run(command);
    });
  } catch (err) {
    throw new Error(`${login.name}: ${(err as Error).message}`);
  } finally {
    client.end();
  }
}

function openShell(client: Client, login: SwitchLogin, password: string): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    let seen: string | undefined;
    client
      .on("ready", () => client.shell({ term: "vt100", cols: 200, rows: 48 }, (err, channel) => (err ? reject(err) : resolve(channel))))
      .on("keyboard-interactive", (_name, _instructions, _lang, prompts, finish) => finish(prompts.map(() => password)))
      // Stays attached so that a late socket error cannot crash the server.
      .on("error", (err) =>
        reject(
          seen && seen !== login.hostKeySha256.replace(/=+$/, "")
            ? new Error(`The host key does not match. Expected ${login.hostKeySha256}, but the switch sent ${seen}. Check that this is the right switch before you update the config.`)
            : err
        )
      )
      .on("close", () => reject(new Error("The switch closed the connection.")))
      .connect({
        host: login.host,
        port: login.port,
        username: login.username,
        password,
        tryKeyboard: true,
        readyTimeout: 15_000,
        hostVerifier: (key: Buffer) => {
          seen = fingerprint(key);
          return seen === login.hostKeySha256.replace(/=+$/, "");
        },
      });
  });
}

class Session {
  private buffer = "";
  private wake: () => void = () => {};
  private closed = false;

  constructor(
    private readonly channel: ClientChannel,
    private readonly timeoutMs: number
  ) {
    channel.on("data", (data: Buffer) => {
      this.buffer += data.toString("utf8");
      this.wake();
    });
    channel.on("close", () => {
      this.closed = true;
      this.wake();
    });
  }

  /** Waits until the output ends with one of the patterns, paging through long output on the way. */
  private async until(...patterns: RegExp[]): Promise<RegExpMatchArray> {
    const deadline = Date.now() + this.timeoutMs;
    for (;;) {
      if (MORE.test(this.buffer)) {
        this.buffer = this.buffer.replace(MORE, "");
        this.channel.write(" ");
      }
      for (const pattern of patterns) {
        const match = this.buffer.match(pattern);
        if (match) return match;
      }
      if (this.closed) throw new Error("The switch closed the session.");
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`The switch did not finish answering within ${this.timeoutMs / 1000} seconds.`);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  async waitForPrompt(): Promise<string> {
    return (await this.until(PROMPT))[1]!;
  }

  async enable(password: string): Promise<string> {
    this.buffer = "";
    this.channel.write("enable\n");
    if (PASSWORD.test((await this.until(PASSWORD, PROMPT))[0])) {
      this.buffer = "";
      this.channel.write(`${password}\n`);
      if (PASSWORD.test((await this.until(PASSWORD, PROMPT))[0])) {
        throw new Error("The switch refused the enable password. Check enablePasswordEnv.");
      }
    }
    return this.waitForPrompt();
  }

  async run(command: string): Promise<string> {
    this.buffer = "";
    this.channel.write(`${command}\n`);
    await this.waitForPrompt();
    const text = this.buffer.replace(PROMPT, "").replace(/\r(?!\n)/g, "\n").replace(/[\b\0]/g, "");
    // The first line is the echoed command.
    return text.replace(/^[^\n]*\n/, "");
  }
}
