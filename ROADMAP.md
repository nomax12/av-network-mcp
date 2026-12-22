# av-network-mcp — Roadmap

Companion to [`Q-SYS-MCP`](https://github.com/nomax12/Q-SYS-MCP). See [`docs/MIGRATION.md`](./docs/MIGRATION.md) for how this repo was split out. Ship **one PR per item**, following [`AGENTS.md`](./AGENTS.md).

> **Support gateway (2026-12-18):** [`nomax12/qsys-support-gateway`](https://github.com/nomax12/qsys-support-gateway) puts this server and Q-SYS-MCP behind a multi-tenant gateway for agentic client support. The gateway owns policy (tenant map, tiers, allowlists, approvals). This server stays an engine, runs on site with writes off by default, and acts as a second line of defence. Items the gateway depends on are marked **(gateway)** with the gateway item they unblock; see its `ROADMAP.md` for phases G0–G4.

---

### Phase N0 — Safety foundations *(do first; required before using write tools on a real network)*
- [ ] **N0.1 Write gate & dry-run defaults:** **(gateway G0.5)**
  - `AVNET_READ_ONLY` and `AVNET_ALLOW_WRITES` (writes off by default).
  - Every write defaults to `dryRun: true`.
  - Bulk Dante removal requires `allChannels: true`.
  - Carried over from Q-SYS-MCP PR #7 review items 1a–1c.
- [ ] **N0.2 Audit log:** **(gateway G0.4)**
  - Append-only JSONL (`AVNET_AUDIT_LOG_PATH`), in the same entry shape as Q-SYS-MCP's `WriteAuditEntry`, with previous state captured for rollback.
  - Add an `avnet_get_audit_log` tool.
  - Keep the field names joinable with the gateway's `GatewayAuditEntry` (caller, site, target, old value, new value).
- [ ] **N0.3 Transport & auth:** **(gateway G0.1)**
  - Add Streamable HTTP **with** a mandatory Bearer token when the host is not loopback, plus a `Host`/`Origin` allowlist.
  - Mirrors Q-SYS-MCP 5.2; needed for the Docker deployment on the NETGEAR Align Controller (GB406).
- [ ] **N0.4 Input & path safety:**
  - Reject argv values that start with `-`.
  - Sandbox Dante preset files to `AVNET_DANTE_PRESETS_DIR` with realpath and `.xml` checks.
  - Reuse Q-SYS-MCP's `src/security/` helpers once they exist (its item 5.3).
- [ ] **N0.5 Human confirmation:** MCP elicitation (with a `confirm: true` fallback) for bulk route changes, preset loads and any switch configuration write.

### Phase N1 — Read-only discovery & diagnostics **(gateway G1.1)**
- [ ] **N1.1 NETGEAR AV switch inventory (read-only), M4250/M4350 first:**
  - **First, verify** the available management interfaces against NETGEAR documentation and the actual firmware on site: REST API, SNMP, CLI over SSH, and the Engage controller. Document the findings in `docs/netgear-api.md` before building on any of them.
  - Then expose:
    - model, firmware and uptime;
    - the VLAN list;
    - per-port link, speed and errors (CRC, link flaps);
    - LLDP neighbours (the port-to-device map);
    - per-port PoE draw against class and budget.
  - **Done over SSH and from pasted output (`avnet_read_switch`):** model, firmware, port links and speeds, error counters, link flaps, MAC table, LLDP neighbours, PoE and the IGMP querier version.
  - **Left:** check against real firmware, then add uptime and the VLAN list. NETGEAR gives its REST API documentation out on request; SSH does not need it.
- [ ] **N1.2 Multicast & IGMP health:**
  - Per VLAN: is IGMP snooping on, is there exactly one querier, how is unregistered multicast handled (flood vs. drop), and what is in the multicast group table.
  - Cross-check against the Dante and AES67 flows that are actually multicast.
- [ ] **N1.3 PTP & QoS checks:**
  - Switch PTP mode (boundary/transparent clock) and the current PTP leader (via `netaudio clock` + switch view).
  - Check that DSCP/QoS queue mapping matches the Dante and Q-SYS recommendations (PTP events vs. audio vs. best effort).
  - Check that the expected NETGEAR AV profiles (Q-SYS / Dante / AES67) are applied to the right ports.
- [ ] **N1.4 Unified AV topology scan (`avnet_discover`):**
  - Run these concurrently: Dante mDNS (`_netaudio-arc/dbc/cmc._udp`), AES67 SAP (`239.255.255.255:9875`), PTP, camera WS-Discovery (`239.255.255.250:3702`) and mDNS (`224.0.0.251:5353`), plus switch LLDP.
  - Return one device list, with the switch port for each device.
  - Q-SYS-MCP merges this with its own QDP results to feed `qsys_generate_setup_guide`. (Moved from Q-SYS-MCP PR #5 and item 5.15.)
- [x] **N1.6 Network plan from a parts list (`avnet_plan_network`):** VLANs, addresses, DHCP reservations and port assignments. Offline and deterministic; unrecognised lines are reported, not guessed.
- [x] **N1.7 Network report (`avnet_network_report`):** missing devices, packet loss, wrong addresses, unexpected devices and shared faults, from ping, Dante and Q-SYS discovery.
  - With NETGEAR switches it also reports port errors, link flaps, PoE faults, wrong ports and wrong VLANs, and finds the MAC addresses that DHCP reservations need.
- [ ] **N1.5 Cross-layer diagnosis (`avnet_diagnose`):**
  - Combine `dante_diagnose` with the switch checks to produce root causes such as:
    - "Dante multicast flow on VLAN 50, but no IGMP querier";
    - "NV-32-H port at its PoE limit";
    - "PTP leader flapping between two devices";
    - "CRC errors on the uplink".
  - Each finding includes its remediation.

### Phase N2 — Controlled remediation *(only after N0 is complete)*
- [ ] **N2.1 Switch remediation with dry-run, confirmation and audit:**
  - Port PoE power-cycle (the classic NV-32-H or touch-panel recovery).
  - Enable an IGMP querier on a VLAN.
  - Apply or re-apply a NETGEAR AV profile to a port.
  - Every change must be previewable, confirmed and audited, and must capture the previous configuration.
  - Through the support gateway these are Tier 3 (a person approves every time) until a site's allowlist promotes one, such as a PoE power-cycle on a named port, to Tier 2 (gateway G3).
- [x] **N2.4 Generate NETGEAR configuration from a plan (`avnet_generate_switch_config`):** VLAN, port, IGMP and DHCP reservation commands for review, plus an Engage reservation CSV. Not yet tried on hardware.
- [ ] **N2.5 Send a generated configuration to a switch:** needs N0.1, N0.2, N0.5 and a bench test of N2.4 first.
- [ ] **N2.2 Golden network baseline & drift:** **(gateway G2.2)**
  - Capture the switch configuration (VLANs, IGMP, PTP, QoS, PoE settings) and the Dante routes as one "golden" baseline per site.
  - Diff it on demand or on a schedule (pairs with Q-SYS-MCP 5.7 design drift).
- [ ] **N2.3 Mock switch + netaudio fixtures:** **(gateway G0.7)** a fake switch and recorded `netaudio` output, so CI can test diagnosis without hardware.

### Phase N3 — Deployment
- [ ] **N3.1 Docker image:** a combined `docker-compose` with Q-SYS-MCP for the NETGEAR GB406 or another Linux host, using `network_mode: host` for mDNS/SAP/QDP multicast. Verify GB406 third-party container support first.
  - The same container is the on-site edge for the support gateway: it connects **outbound** to the gateway (see Q-SYS-MCP 5.16 and the gateway's G0.6 edge-link decision), so clients open no inbound ports.
- [ ] **N3.2 Release pipeline:** versioning, CHANGELOG, npm and GHCR publishing (mirrors Q-SYS-MCP 5.13).
