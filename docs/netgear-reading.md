# Reading NETGEAR M4250/M4350 switches

`avnet_read_switch` and `avnet_network_report` read switches in two ways. Neither changes anything on the switch. **Neither has been tried on a real switch yet.**

## From pasted output

Works today with no setup. Run these on the switch console and pass the text, prompt lines included, as `switchOutputs`:

```text
show version
show port all
show mac-addr-table
show lldp remote-device all
show poe
show poe port info all
show igmpsnooping querier
show interface 0/1
```

Repeat the last command for each port in use. On an M4350, ports are `1/0/1`. A paste is a single reading, so it can't show whether errors are still happening.

## Live over SSH

1. Turn on SSH on the switch.
2. Get the switch's SSH host key fingerprint, ideally from a computer wired straight to it:
   ```bash
   ssh-keyscan 10.10.10.20 2>/dev/null | ssh-keygen -lf -
   ```
   A switch can list several keys. If the reader reports a mismatch, it shows the fingerprint it was sent; use that one only if it is in this list.
3. Create a config file outside this repository:
   ```json
   {
     "switches": [
       {
         "name": "Rack-SW",
         "host": "10.10.10.20",
         "username": "admin",
         "passwordEnv": "RACK_SW_PASSWORD",
         "hostKeySha256": "SHA256:..."
       }
     ]
   }
   ```
   Use the same names as in the network plan. `port` (22) and `enablePasswordEnv` are optional.
4. Set `AVNET_SWITCHES_CONFIG` to the file's path and put each password in the environment variable you named.

## Security

- **The login must be an administrator's.** NETGEAR's read-only accounts (level 1) cannot enter Privileged EXEC mode, where most of these commands live.
- **Only `show` commands are sent,** plus `enable` to reach that mode. Anything else is refused in code (`assertShowCommand`), including pipes and line breaks.
- **The host key must match** before the password is sent, so another machine at that address cannot collect it.
- **An agent can only name switches in the config file.** It cannot choose an address, and never sees a password.

## Check on real hardware

- [ ] The SSH login, `enable` and paging work on M4250 and M4350 firmware.
- [ ] `show version`, `show mac-addr-table` and `show igmpsnooping querier` match our parsers. The manual lists their fields but shows no example output.
- [ ] `notes` is empty for a healthy switch.
