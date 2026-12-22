# av-network-mcp

An MCP (Model Context Protocol) server for **AV network** health and control: **Dante**, **AES67/PTP**, **multicast/IGMP**, and **NETGEAR AV-line switches** (M4250/M4350 and the Engage controller).

It is the companion to [`nomax12/Q-SYS-MCP`](https://github.com/nomax12/Q-SYS-MCP):

| Repo | Answers | Talks to |
|---|---|---|
| **Q-SYS-MCP** | "What is the Q-SYS Core doing?" | Q-SYS Cores (QRC TCP/1710, Core Manager `/api/v0`, QDP), PARAPI, `.qplug` plugins |
| **av-network-mcp** (this repo) | "Is the network healthy enough for Q-SYS, Dante and AES67?" | Dante devices (`netaudio`), switches (NETGEAR first), PTP/SAP/mDNS multicast |

Agents connect to **both** servers and correlate across them. For example, a PoE budget limit on a switch port explains an NV-32-H that Q-SYS reports as `Missing`, and a VLAN without an IGMP querier explains Dante multicast flows that drop after a few minutes.

**Support gateway:** for helpdesk and support-portal use, [`nomax12/qsys-support-gateway`](https://github.com/nomax12/qsys-support-gateway) sits in front of this server and Q-SYS-MCP. It maps each ticket's organization to its site, enforces permission tiers and approvals, and audits every call. A support agent talks only to the gateway. This server serves the gateway's read-only network checks and runs on site with writes off.

> **Where did this come from?** The Dante tools were moved here from Q-SYS-MCP PR #7. See [`docs/MIGRATION.md`](./docs/MIGRATION.md) for what moved, what stayed, and the review items that still need fixing.

## Status

Early (`0.1.0`). The Dante tools, the network planner and the network report exist so far. Nothing here sends configuration to a switch yet. **Read [`ROADMAP.md`](./ROADMAP.md) before using the write tools.** The P0 safety items (write gate, audit log, path sandboxing, argv validation) are not done yet.

## Tools

| Category | Tools |
|---|---|
| **Network planning** | `avnet_plan_network` (offline): a parts list becomes VLANs, subnets, addresses, DHCP reservations and switch port assignments |
| **NETGEAR config** | `avnet_generate_switch_config` (offline): turns a plan into M4250/M4350 commands to review, and a DHCP reservation CSV for the Engage controller. See [`docs/netgear-config.md`](./docs/netgear-config.md) |
| **Network reporting** | `avnet_network_report` (read-only): missing devices, packet loss, wrong addresses, unexpected devices, and faults shared by a switch or VLAN. With NETGEAR switches it adds cable errors, link drops, PoE faults, and devices on the wrong port or VLAN |
| **NETGEAR switches** | `avnet_read_switch` (read-only): ports, error counters, the MAC on each port, LLDP, PoE and IGMP querier version, live over SSH or from pasted console output |
| **Dante (`netaudio`)** | `dante_list_devices`, `dante_list_channels`, `dante_list_subscriptions`, `dante_diagnose` (read-only) · `dante_set_subscription`, `dante_rename_device`, `dante_preset`, `dante_self_heal` (**write**) |

Prompt: **`troubleshoot_dante_network`**, an end-to-end Dante + Q-SYS crosspoint troubleshooting playbook. It calls Q-SYS-MCP tools (`qsys_get_system_health`, `qsys_set_component`) when both servers are connected.

### From parts list to network check

1. Give `avnet_plan_network` a CSV parts list. It needs a Model or Part Number column; Quantity, Manufacturer, Description, Room, MAC and IP are used when present. For a PDF or drawing, the agent reads the document and passes the devices it finds.
2. Review `needsReview` (lines it did not recognise), `warnings` and `assumptions`. A DHCP reservation needs the device's MAC, so devices without one are listed in `awaitingMac`.
3. Pass the plan to `avnet_generate_switch_config`, then review the commands and try them on a bench switch. Nothing is sent to a switch.
4. After installation, pass the plan's `devices` to `avnet_network_report`, with Q-SYS-MCP's discovery results as `qsysDevices`.

The report needs `ping` on the host and a route to each AV VLAN.

## Requirements

- Node.js ≥ 20
- [`netaudio`](https://pypi.org/project/netaudio/) CLI on `PATH` (`pip install netaudio`), or set `NETAUDIO_BIN`
- The host must be on the Dante VLAN (mDNS discovery)

| Env var | Purpose |
|---|---|
| `NETAUDIO_BIN` | Path to the `netaudio` binary (default `netaudio`) |
| `NETAUDIO_INTERFACE` | Dante interface name(s) or IPv4(s), comma-separated |
| `NETAUDIO_SERVER` | Remote netaudio daemon URL |
| `AVNET_SWITCHES_CONFIG` | Path to the JSON file that lists NETGEAR switches to read over SSH. See [`docs/netgear-reading.md`](./docs/netgear-reading.md) |

## Quick start

```bash
npm install
npm run build
npm test
```

Example MCP client config, running alongside Q-SYS-MCP:

```json
{
  "mcpServers": {
    "q-sys": { "command": "node", "args": ["/path/to/Q-SYS-MCP/dist/index.js"] },
    "av-network": { "command": "node", "args": ["/path/to/av-network-mcp/dist/index.js"] }
  }
}
```

Transport is **stdio only** for now. A Streamable HTTP transport will be added together with mandatory authentication (ROADMAP N0.3).

## Contributing

This repo is worked on by multiple agents (Claude in Claude Code, Gemini in Antigravity). Follow [`AGENTS.md`](./AGENTS.md): branch from `main`, open a PR, have a **different** agent review it with an `AGENT-REVIEW: APPROVED (<sha>)` sign-off, then squash-merge.

## Q-SYS agentic suite

Four repos that together give AI agents the tools to build, manage and support a Q-SYS environment. They share the GitHub topic [`qsys-agentic-suite`](https://github.com/topics/qsys-agentic-suite).

| Repo | What it does |
|---|---|
| [`Q-SYS-MCP`](https://github.com/nomax12/Q-SYS-MCP) | MCP server for Q-SYS Cores: monitoring, diagnosis, safe remediation with rollback, and `.qplug` plugin authoring |
| [`av-network-mcp`](https://github.com/nomax12/av-network-mcp) | MCP server for the AV network: Dante, AES67/PTP, multicast/IGMP and NETGEAR AV switches |
| [`qsys-support-gateway`](https://github.com/nomax12/qsys-support-gateway) | Multi-tenant gateway for agentic helpdesk support (Freshservice first): sign-in, tenant mapping, permission tiers, approvals and audit |
| [`Q-SYS-Plugins`](https://github.com/nomax12/Q-SYS-Plugins) | Q-SYS Designer `.qplug` plugins for third-party devices, and the planned gateway connector plugin |

## License

[MIT](./LICENSE) © 2026 Noah Maxwell
