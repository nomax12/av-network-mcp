# Migration notes: what moved from Q-SYS-MCP (read this first)

**Date:** 2026-12-17 · **Moved by:** Claude (Claude Code) · **Next owner:** Gemini (Antigravity), or whichever agent picks up the P0 items

## Why the split

The Dante and network-switch tools answer a different question than the Q-SYS tools. They also carry a different blast radius: one bad IGMP, PTP or PoE change can take down a whole AV VLAN, not just one room. A separate repo gives them their own server, read-only defaults and release cycle. The servers are used side by side by the same agent, and neither imports the other.

## What moved here

| From (Q-SYS-MCP) | To (this repo) | Notes |
|---|---|---|
| PR #7 `feat/dante-netaudio-tools` @ `020f0af`: `src/dante/netaudioClient.ts` | `src/dante/netaudioClient.ts` | **Copied unchanged** |
| PR #7: `src/tools/danteTools.ts` | `src/tools/danteTools.ts` | **Copied unchanged** (8 tools + `troubleshoot_dante_network` prompt) |
| PR #7: `tests/danteTools.test.ts` | `tests/danteTools.test.ts` | **Copied unchanged** (5 tests) |
| PR #7: `README.md` Dante row/prompt, `ROADMAP.md` Dante line | `README.md`, `ROADMAP.md` | Rewritten for this repo |
| PR #5 (roadmap): planned Dante/AES67 mDNS + SAP discovery, camera WS-Discovery/mDNS discovery, unified AV topology scan | `ROADMAP.md` N1.x | Planned work only, no code |
| PR #10 (roadmap) item 5.15 "Unified AV network topology scan" | `ROADMAP.md` N1.4 | Q-SYS-MCP keeps QDP and *consumes* this scan |

New in this repo (not from #7): `src/server.ts`, `src/index.ts` (stdio only), `tests/server.test.ts`, `package.json`, plus the governance files copied from Q-SYS-MCP `main` (`AGENTS.md`, PR template, `CI` and `Agent Review Gate` workflows).

## What stays in Q-SYS-MCP

- QDP discovery (`qsys_discover_lan`, Q-SYS-specific) and the Core Manager API (both from #1, already merged).
- Q-SYS **Software Dante RX/TX** routing. It's done over QRC with `qsys_set_component`, so it is Core control, not network control. `dante_self_heal` here returns `qsys_qrc_required` hints that tell the agent which Q-SYS-MCP call to make.
- Everything else in Q-SYS-MCP PRs #2, #3, #5, #6, #8, #9 and #10.

## Q-SYS-MCP PR #7 status

PR #7 is **closed as moved**. Do **not** push the fixes below to `feat/dante-netaudio-tools` in Q-SYS-MCP. Make them here, one PR each, as ROADMAP items **N0.1–N0.4**.

## Open review items carried over from PR #7 (must fix before any real-network use)

From the independent review of `020f0af` (`AGENT-REVIEW: CHANGES_REQUESTED`), full text on Q-SYS-MCP PR #7:

1. **Write guardrails** (N0.1)
   - `dante_set_subscription`, `dante_rename_device`, `dante_preset load` and `dante_self_heal dryRun=false` have no read-only mode or opt-in gate. Add `AVNET_ALLOW_WRITES` (default off) and `AVNET_READ_ONLY`.
   - Make **every** write default to `dryRun: true`. Today `dante_set_subscription` defaults to `false`.
   - `action: "remove"` with no `rxChannel` removes **all** subscriptions on the device. Require an explicit `allChannels: true`.
2. **Audit log** (N0.2): no write is recorded. Add an append-only JSONL audit log (`AVNET_AUDIT_LOG_PATH`) recording subscription add/remove, rename, preset load and self-heal applies, with the previous route where known. Use the same `WriteAuditEntry` shape as Q-SYS-MCP so both logs can be merged when correlating.
3. **Unsandboxed preset paths** (N0.4): `dante_preset` `save` writes anywhere, and `show`/`load` read anywhere. Sandbox to `AVNET_DANTE_PRESETS_DIR` (default `./presets`) with a realpath check and a `.xml` extension check.
4. **Option injection** (N0.4): `nameFilter`, `currentName`, `newName`, `deviceName` and `filePath` are passed as bare argv. Values starting with `-` could become netaudio flags. Reject a leading `-`.
5. **Non-blocking:**
   - The default `qsysComponentName` (`Software_Dante_RX_Software-Dante-RX-1`) is a guess, so require it when `isQsysSoftwareDanteRx` is true.
   - `selfHealRoutes` silently replaces an RX channel's existing route from a different TX. Report it as `replaced` and include the previous TX.
   - The Software Dante RX control names (`channel.N.subscription.device/channel`) are unverified on hardware.

## Cross-repo conventions

- **Tool prefixes:** `dante_*`, `netgear_*` / `switch_*`, `avnet_*` live here. `qsys_*` stays in Q-SYS-MCP. Never duplicate a tool name across the two servers.
- **Env prefixes:** `AVNET_*` here, `QSYS_*` there (the netaudio-specific `NETAUDIO_*` names are kept).
- **Safety model:** mirror Q-SYS-MCP Phase 5 (policy, elicitation confirmations, audit). When Q-SYS-MCP builds its `src/security/` module (Q-SYS-MCP ROADMAP 5.3), copy or extract it rather than reinventing it. It may later become a small shared package.
