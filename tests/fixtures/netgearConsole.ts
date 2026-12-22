/**
 * Console output for tests. The port, LLDP, PoE and interface layouts follow the examples in NETGEAR's CLI
 * manual 202-12843-05. The manual only lists the fields of `show version`, `show mac-addr-table` and
 * `show igmpsnooping querier`, so those layouts are assumed. Replace them with real captures when we have some.
 */
const counters = (errors: number, flaps = 0): string => `Packets Received Without Error................. 90210
Packets Received With Error.................... ${errors}
Broadcast Packets Received..................... 12
Receive Packets Discarded...................... 0
Packets Transmitted Without Errors............. 5000
Transmit Packets Discarded..................... 0
Transmit Packet Errors......................... 0
Collision Frames............................... 0
Link Flaps..................................... ${flaps}
Time Since Counters Last Cleared............... 281 day 4 hr 9 min 0 sec
`;

export const CORE_MAC = "00:04:13:AA:BB:01";
export const PANEL_MAC = "00:04:13:AA:BB:02";

export const console_: Record<string, string> = {
  "show version": `System Description............................. M4250-10G2F-PoE+
Machine Model.................................. M4250-10G2F-PoE+
Software Version............................... 13.0.5.8
`,
  "show port all": `                 Admin     Physical   Physical   Link   Link    LACP   Actor
Intf      Type   Mode      Mode       Status     Status Trap    Mode   Timeout
--------- ------ --------- ---------- ---------- ------ ------- ------ --------
0/1              Enable    Auto       1000 Full  Up     Enable  Enable long
0/2              Enable    Auto       100 Half   Up     Enable  Enable long
0/3              Enable    Auto                  Down   Enable  Enable long
0/4              Disable   Auto                  Down   Enable  Enable long
0/5              Enable    Auto       1000 Full  Up     Enable  Enable long
1/1              Enable                          Down   Disable N/A    N/A
`,
  "show mac-addr-table": `VLAN ID  MAC Address         Interface  IfIndex  Status
-------  ------------------  ---------  -------  ------------
1        00:AA:BB:CC:DD:EE   5/1        65       Management
30       ${CORE_MAC}   0/1        1        Learned
20       ${PANEL_MAC}   0/2        2        Learned
30       00:04:13:AA:BB:03   0/5        5        Learned
`,
  "show lldp remote-device all": `LLDP Remote Device Summary

Local
Interface RemID   Chassis ID            Port ID             System Name
--------- ------- --------------------  ------------------  ------------------
0/1       2       00:04:13:AA:BB:01     00:04:13:AA:BB:01   Core
0/2
`,
  "show poe": `Firmware Version............................... 1.2.0.8
Total Power Available.......................... 125.0 Watts
Threshold Power................................ 112.5 Watts
Total Power Consumed........................... 8.0 Watts
`,
  "show poe port info all": `Intf    Power   Power     Class   Power    Current Voltage      Status             Fault
                 (mW)              (mW)      (mA)   (V)                            Status
------ ------- -------- -------- -------   ------- -------   ----------------- -------------
0/1      Yes   32000    Unknown 0          0       0         Searching         No Error
0/2      Yes   32000    4        4200      78      54        Delivering Power  No Error
0/3      Yes   32000    Unknown 0          0       0         Fault             Overload
`,
  "show igmpsnooping querier": `Admin Mode..................................... Enable
Admin Version.................................. 1
`,
  "show interface 0/1": counters(0),
  "show interface 0/2": counters(7, 12),
  "show interface 0/5": counters(0),
};
export { counters };

export const pasted = (outputs: Record<string, string> = console_): string =>
  Object.entries(outputs).map(([command, text]) => `(Rack-SW) #${command}\n\n${text}\n`).join("");
