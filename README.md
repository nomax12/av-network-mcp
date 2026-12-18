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

Early (`0.1.0`). Only the Dante tools exist so far. **Read [`ROADMAP.md`](./ROADMAP.md) before using the write tools.** The P0 safety items (write gate, audit log, path sandboxing, argv validation) are not done yet.

## Tools

| Category | Tools |
|---|---|
| **Dante (`netaudio`)** | `dante_list_devices`, `dante_list_channels`, `dante_list_subscriptions`, `dante_diagnose` (read-only) · `dante_set_subscription`, `dante_rename_device`, `dante_preset`, `dante_self_heal` (**write**) |

Prompt: **`troubleshoot_dante_network`**, an end-to-end Dante + Q-SYS crosspoint troubleshooting playbook. It calls Q-SYS-MCP tools (`qsys_get_system_health`, `qsys_set_component`) when both servers are connected.

## Requirements

- Node.js ≥ 20
- [`netaudio`](https://pypi.org/project/netaudio/) CLI on `PATH` (`pip install netaudio`), or set `NETAUDIO_BIN`
- The host must be on the Dante VLAN (mDNS discovery)

| Env var | Purpose |
|---|---|
| `NETAUDIO_BIN` | Path to the `netaudio` binary (default `netaudio`) |
| `NETAUDIO_INTERFACE` | Dante interface name(s) or IPv4(s), comma-separated |
| `NETAUDIO_SERVER` | Remote netaudio daemon URL |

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
