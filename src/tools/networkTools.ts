import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CommandRunner, NetaudioClient } from "../dante/netaudioClient.js";
import { generateSwitchConfig } from "../netgear/switchConfig.js";
import { planNetwork } from "../planning/networkPlan.js";
import { parsePartsList } from "../planning/partsList.js";
import { buildNetworkReport, type ObservedDevice } from "../reporting/networkReport.js";
import { pingAll } from "../reporting/pingProbe.js";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false };

const json = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] });
const failure = (err: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: `Error: ${(err as Error).message}` }],
});

const vlanId = z.number().int().min(2).max(254).optional();
const ipv4 = z.string().ip({ version: "v4" });

// These values end up in switch commands, so nothing that could start a new line or command is allowed.
const deviceName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,47}$/);
const vlanNumber = z.number().int().min(2).max(254);
const portNumber = z.number().int().min(1).max(96);

export function registerNetworkTools(server: McpServer, netaudio: NetaudioClient, pingRunner?: CommandRunner): void {
  server.tool(
    "avnet_plan_network",
    "Design an AV network from a parts list: VLANs, subnets, addresses, DHCP reservations and switch port assignments for Q-SYS, Dante, video and control devices. Offline: it changes nothing. For a PDF, drawing or Word design document, read it first and pass what you find as `devices`. Show the user needsReview, warnings and assumptions.",
    {
      partsListText: z.string().max(1_000_000).optional().describe("The parts list as CSV, TSV or semicolon-separated text, with a header row."),
      devices: z
        .array(
          z.object({
            model: z.string().min(1),
            manufacturer: z.string().optional(),
            description: z.string().optional(),
            quantity: z.number().int().min(1).max(1000).optional(),
            name: z.string().optional(),
            location: z.string().optional().describe("Room or rack. Devices go on a switch in the same location when there is one."),
            mac: z.string().optional().describe("Needed for a DHCP reservation."),
            ip: ipv4.optional().describe("Keeps an address that is already in use."),
          })
        )
        .max(1000)
        .optional()
        .describe("Devices taken from a design document or a Q-SYS design. Can be combined with partsListText."),
      siteName: z.string().optional(),
      addressPrefix: z.string().optional().describe("First two octets for the site (default '10.10'). The VLAN ID is the third octet."),
      vlanIds: z
        .object({ management: vlanId, dante: vlanId, qsys: vlanId, control: vlanId, video: vlanId })
        .optional()
        .describe("Overrides the default VLAN IDs: management 10, dante 20, qsys 30, control 40, video 50."),
      switchPorts: z
        .record(z.object({ copper: z.number().int().min(1).max(96), poe: z.number().int().min(0).max(96) }))
        .optional()
        .describe("Port counts by switch model, for models the tool cannot read."),
    },
    READ_ONLY,
    async ({ partsListText, devices, ...options }) => {
      try {
        const parsed = partsListText ? parsePartsList(partsListText) : { items: [], skippedRows: [] };
        const items = [...parsed.items, ...(devices ?? [])];
        if (items.length === 0) throw new Error("Give a parts list in partsListText, or devices.");
        return json({ ...planNetwork(items, options), skippedRows: parsed.skippedRows });
      } catch (err) {
        return failure(err);
      }
    }
  );

  server.tool(
    "avnet_generate_switch_config",
    "Turn a plan from avnet_plan_network into NETGEAR M4250/M4350 commands (VLANs, access ports, uplinks, IGMP, DHCP server and reservations) and a DHCP reservation CSV for the NETGEAR Engage controller. It only writes text: it never contacts a switch. Always show the user the notes, and have a person review the commands before anyone enters them.",
    {
      plan: z
        .object({
          vlans: z
            .array(
              z.object({
                id: vlanNumber,
                role: z.enum(["management", "dante", "qsys", "control", "video"]),
                name: deviceName,
                subnet: z.string().regex(/^[\d.]+\/24$/),
                gateway: ipv4,
                dhcpPool: z.object({ start: ipv4, end: ipv4 }),
                igmpSnooping: z.boolean(),
                igmpQuerier: z.boolean(),
              })
            )
            .min(1),
          devices: z
            .array(
              z.object({
                name: deviceName,
                model: z.string().max(100),
                kind: z.enum(["switch", "qsys_core", "qsys_peripheral", "dante_device", "video_device", "control_device"]),
                vlanId: vlanNumber,
                ip: ipv4,
                poe: z.boolean(),
                switchName: deviceName.optional(),
                port: portNumber.optional(),
              })
            )
            .max(1000),
          dhcpReservations: z.array(
            z.object({ device: deviceName, mac: z.string().regex(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i), ip: ipv4, vlanId: vlanNumber })
          ),
        })
        .describe("The result of avnet_plan_network."),
      coreSwitch: deviceName.optional().describe("Name of the switch that serves DHCP and sends IGMP queries (default: the first one)."),
      dhcpServer: z.boolean().optional().describe("False when the site already has a DHCP server and gateway for these VLANs. Ask the user if unsure (default true)."),
      uplinkPorts: z.record(z.array(portNumber).max(16)).optional().describe("Ports that link switches together, by switch name."),
    },
    READ_ONLY,
    async ({ plan, ...options }) => {
      try {
        return json(generateSwitchConfig(plan, options));
      } catch (err) {
        return failure(err);
      }
    }
  );

  server.tool(
    "avnet_network_report",
    "Compare the devices that should be on the AV network with what is there: missing devices, packet loss, wrong addresses, unexpected devices, and faults shared by a whole switch or VLAN. Pings each device and checks Dante discovery. Pass Q-SYS-MCP's discovery results as qsysDevices to include Q-SYS. Read-only.",
    {
      expected: z
        .array(
          z.object({
            name: z.string(),
            ip: ipv4,
            mac: z.string().optional(),
            vlanId: z.number().int().optional(),
            switchName: z.string().optional(),
            port: z.number().int().optional(),
          })
        )
        .min(1)
        .max(1000)
        .describe("The `devices` list from avnet_plan_network, or your own list."),
      qsysDevices: z
        .array(z.object({ name: z.string(), ip: ipv4.optional(), mac: z.string().optional() }))
        .optional()
        .describe("Devices found by Q-SYS-MCP's network discovery."),
      includeDante: z.boolean().default(true),
      pingCount: z.number().int().min(1).max(100).default(20).describe("Pings per device. More pings find smaller losses."),
    },
    READ_ONLY,
    async ({ expected, qsysDevices, includeDante, pingCount }) => {
      try {
        const notes: string[] = [];
        const observed: ObservedDevice[] = (qsysDevices ?? []).map((d) => ({ source: "Q-SYS", ...d }));
        const [pings] = await Promise.all([
          pingAll(expected.map((d) => d.ip), pingCount, pingRunner),
          includeDante
            ? netaudio.listDevices().then(
                (found) => {
                  for (const { name, ip, mac } of found) observed.push({ source: "Dante", name, ip, mac });
                },
                (err: Error) => {
                  notes.push(`Dante devices were not checked: ${err.message}`);
                }
              )
            : undefined,
        ]);
        return json({ ...buildNetworkReport(expected, pings, observed), notes });
      } catch (err) {
        return failure(err);
      }
    }
  );
}
