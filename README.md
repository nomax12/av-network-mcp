# av-network-mcp

An MCP server for **AV network** health and control: Dante, AES67 and PTP, multicast/IGMP, and **NETGEAR AV-line switches**. It is the companion to [`Q-SYS-MCP`](https://github.com/nomax12/Q-SYS-MCP), which handles Q-SYS Core (QRC) control. Agents connect to both servers and correlate findings across them (for example, a PoE brownout on a switch port explains a Q-SYS peripheral that shows as `Missing`).

Development follows [`AGENTS.md`](./AGENTS.md): branch, open a PR, have a different agent review it, then squash-merge.
