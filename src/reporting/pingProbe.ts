import { execFile } from "node:child_process";
import { isIPv4 } from "node:net";
import type { CommandRunner } from "../dante/netaudioClient.js";

export interface PingResult {
  ip: string;
  sent: number;
  received: number;
  lossPercent: number;
  avgMs?: number;
  maxMs?: number;
}

const runPing: CommandRunner = (binary, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: timeoutMs, windowsHide: true, env: { ...process.env, LC_ALL: "C" } }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") {
        reject(new Error(err.code === "ENOENT" ? `"${binary}" is not installed on this host.` : `ping failed: ${err.message}`));
        return;
      }
      resolve({ stdout, stderr, exitCode: err ? Number(err.code) : 0 });
    });
  });

export function pingArgs(ip: string, count: number, platform: NodeJS.Platform = process.platform): string[] {
  if (!isIPv4(ip)) throw new Error(`"${ip}" is not an IPv4 address.`);
  if (platform === "win32") return ["-n", String(count), "-w", "1000", ip];
  // -W is seconds on Linux and milliseconds on macOS.
  return ["-n", "-c", String(count), "-i", "0.2", "-W", platform === "darwin" ? "1000" : "1", ip];
}

export function parsePing(ip: string, output: string): PingResult {
  const unix = output.match(/(\d+) packets transmitted, (\d+) (?:packets )?received/);
  const windows = output.match(/Sent = (\d+), Received = (\d+)/);
  const counts = unix ?? windows;
  if (!counts) throw new Error(`Could not read ping output for ${ip}: ${output.trim().slice(0, 200) || "(empty)"}`);
  const sent = Number(counts[1]);
  // Windows counts "Destination host unreachable" replies from a router as received.
  const unreachable = windows ? (output.match(/unreachable/gi) ?? []).length : 0;
  const received = Math.min(sent, Math.max(0, Number(counts[2]) - unreachable));
  const rtt = output.match(/= ([\d.]+)\/([\d.]+)\/([\d.]+)/);
  const winRtt = output.match(/Maximum = (\d+)ms, Average = (\d+)ms/);
  return {
    ip,
    sent,
    received,
    lossPercent: sent === 0 ? 100 : Math.round(((sent - received) / sent) * 1000) / 10,
    ...(rtt ? { avgMs: Number(rtt[2]), maxMs: Number(rtt[3]) } : {}),
    ...(winRtt ? { avgMs: Number(winRtt[2]), maxMs: Number(winRtt[1]) } : {}),
  };
}

/** ping prints no statistics when this host has no route to the address. That is a result, not a failure. */
const NO_ROUTE = /network is (unreachable|down)|no route to host|host is (down|unreachable)/i;

/** Pings each address, a few at a time so the probe itself does not add noticeable load. */
export async function pingAll(ips: string[], count: number, runner: CommandRunner = runPing, concurrency = 16): Promise<Map<string, PingResult>> {
  const queue = [...new Set(ips)];
  const results = new Map<string, PingResult>();
  const worker = async (): Promise<void> => {
    for (let ip = queue.shift(); ip !== undefined; ip = queue.shift()) {
      const { stdout, stderr, exitCode } = await runner("ping", pingArgs(ip, count), count * 1200 + 5000);
      const output = `${stdout}\n${stderr}`;
      const noRoute = exitCode !== 0 && NO_ROUTE.test(output) && !/packets transmitted|Sent = \d/.test(output);
      results.set(ip, noRoute ? { ip, sent: count, received: 0, lossPercent: 100 } : parsePing(ip, output));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return results;
}
