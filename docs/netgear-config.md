# NETGEAR M4250/M4350 configuration

`avnet_generate_switch_config` writes commands from a network plan. It never contacts a switch. **The commands follow NETGEAR's manual but have not been run on hardware yet.**

## Sources

- [CLI Command Reference Manual, 202-12843-05, September 2026](https://www.downloads.netgear.com/files/GDC/M4250/M4250_CLI_Manual_EN.pdf): M4250 firmware 13.0.0 and later, M4350 firmware 14.0.0 and later.
- [Configuration Example Guide for ProAV](https://www.downloads.netgear.com/files/ProAV/Configuration_Example_Guide_ProAV_Installations.pdf): AV profiles and the Engage reservation import.

## What the manuals say

| Topic | Finding |
|---|---|
| Port names | M4250 uses `slot/port` (`0/5`); M4350 uses `unit/slot/port` (`1/0/5`) |
| IGMP querier | The default version is **1**. Q-SYS uses IGMPv2, so the generator sets version 2 |
| IGMP snooping | Off by default on every VLAN except VLAN 1 |
| DHCP reservation | One pool per device, with `hardware-address` and `host` |
| DHCP clients that send option 61 | Matched by client identifier instead of MAC, so the generator sets `ip dhcp ignore-client-identifier` |
| Engage CSV | Columns `host`, `MAC address`, `IP address`, in that order. The VLAN needs routing and a DHCP server first |
| AV profiles | Applied in the AV UI or Engage; we found no CLI command for them. Audio Q-SYS needs PTP-TC enabled and an MTU of 1500 |

## Two ways to use a plan

1. **Engage (recommended where the site has it):** create the AV profiles with the plan's VLAN IDs, enable routing and DHCP on the core switch, then import `engageReservationCsv`. The profiles also set QoS and PTP.
2. **CLI:** review and enter the generated commands, then apply the AV profiles for QoS and PTP.

## Bench test before first use

- [ ] Every command is accepted on M4250 and M4350 firmware.
- [ ] A reserved device gets its reserved address, although that address is inside the excluded range.
- [ ] A device without a reservation gets an address from the general pool.
- [ ] `show igmpsnooping querier` shows one querier per audio VLAN, at version 2.
- [ ] Applying an AV profile afterwards keeps the port VLANs and IGMP settings.
