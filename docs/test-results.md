# Test results

[Back to the README](../README.md)

## On the Pi

Pi Zero W v1.1, Raspberry Pi OS Lite 32-bit (trixie), ser2net 4.6.4, Waveshare 4-port USB HUB HAT, TinyS3 running the echo firmware (2026-12-20 and 2026-12-21). The sharing test ran while each USB port still had separate raw and RFC 2217 TCP ports:

| What | Result |
|---|---|
| Echo | Raw TCP and RFC 2217 echo; 20 lines of 192 characters intact on both |
| RFC 2217 | Baud and framing changes from the client reach the device |
| Ports | Each USB port on the HAT answers on its own TCP ports; an empty one closes the connection |
| Sharing | Two clients on one TCP port both see all output |
| ESPHome build | ESPHome 2026.11.0 installs from piwheels without compiling anything (22 min) and compiles in 11 min; the program is about 940 KB |
| ESPHome mode | Echo through the API at 9600 and 115200; the device sees the baud changes and DTR/RTS. The mDNS record is announced while it runs |
| Home Assistant | 2026.12.3 discovers the box, adds it without asking for a key and sets its own; after that, connections without that key are refused. **Settings** > **Connectivity** > **Serial** lists the device in an ESPHome port under its own name ("TinyS3 — Unexpected Maker"); other and empty ports are left out. An integration can open the port and set its baud rate. An unplugged device leaves the list within a second or two, and comes back when it's plugged in again |
| Replug | In ESPHome mode the program keeps the old, dead device, so a udev rule restarts it 3 seconds after a device is plugged in. The wait is for devices that appear twice, such as an ESP32-S3 with native USB. Echo then works again and Home Assistant reconnects by itself. The restart disconnects clients of the other ESPHome ports for a few seconds |
| Echo at plug-in | A device's start message no longer comes back to it: 20 of 20 reconnects clean with `serial-raw.py`, 7 of 10 with `stty`, which is too slow on a Zero |
| Reboot | ESPHome mode, the key and the mDNS record survive, and Home Assistant reconnects by itself |
| Changing modes | Port 1 through raw TCP, RFC 2217 and ESPHome from the GUI; each time only that mode answers, and saving takes about 2 seconds |
| Web GUI | First-start account setup, sign-in, Status (TinyS3 and a CP2104), terminal echo, saving settings with a ser2net restart, and the System page all work. RTS and DTR reach the TinyS3, and Bootloader puts an ESP32 board (CP2104) in download mode, over both raw TCP and RFC 2217 ports |

## On the Pi with the PoE HAT

Pi Zero 2 W Rev 1.0, Raspberry Pi OS Lite 64-bit (trixie), ETH/USB HUB HAT on PoE, TinyS3 with the echo firmware and an ESP32 board with a CP2104 (2026-12-22, unless noted):

| What | Result |
|---|---|
| Power and hub | No undervoltage; the hub and Ethernet run at high speed |
| Raw TCP | 20 lines of 192 characters echoed intact on each of the three ports |
| Plugging in | At the HAT: the hub and Ethernet often drop out. At the device's end of the cable: 5 of 5 replugs clean. See [PoE HAT](../README.md#poe-hat) |
| ESPHome build | 8 min including installing ESPHome; 21 s after a small change |
| Home Assistant | 2026.12.3 discovers and adds it, and sets its own key; connections without a key or with the all-zeros key are refused. The ESP32 board is listed as "CP2104 USB to UART Bridge Controller" |
| ESPHome mode, TinyS3 (2026-12-23) | 20 lines of 192 characters echoed intact at 115200; an unsupported baud rate and an empty port give the client an error |
| Hub stuck at full speed (2026-12-23) | The TinyS3 was detected but didn't answer. Reseating the HAT fixed it, see [PoE HAT](../README.md#poe-hat) |
| Reboot | ser2net and the web GUI start by themselves. In ESPHome mode Home Assistant also reconnects by itself (tested by cutting the power) |
| USBTMC | Rigol MSO1104Z in port 3, from a Mac over the network: 50 `*IDN?` in 0.6 s, PNG screenshots in 1.2 s, a 1.15 MB BMP in 2.4 s, all intact. Three clients at once each get their own replies. After a bad query it works again in 10 s, and restarting the bridge during a screenshot leaves nothing behind in the scope |
| USBTMC, second instrument | Rigol DM3058E multimeter, swapped in for the scope while the bridge kept running: 21 `*IDN?` at 5–9 ms each, and DC voltage readings at about two a second |
| Not tested | USBTMC with PyVISA, in the web terminal, with commands that carry binary data, or with the USB hub at high speed (it had fallen back to full speed); running for a long time |
| After the rename to USB Port Gateway (2026-12-23) | Cleaned and installed again. Raw TCP, RFC 2217 and ESPHome mode each echo 20 of 20 texts. Home Assistant discovers it under the new name and sets its key. Two replugs and a reboot recover by themselves. USBTMC not tested again |

## Web terminal

The GUI on a Mac with a simulated console, a shell on a pseudo-terminal (2026-12-22):

| What | Result |
|---|---|
| Keys | Typing, Tab completion, arrow keys, Ctrl+A/D/K/U, Backspace, Escape and paste reach the console; `vi` draws correctly. The page's own shortcuts stay out of the way |
| Whole lines, hex | Commands go out with the chosen line ending, and USBTMC ports switch to it by themselves |
| Reachable from the web terminal only | Saved, and ser2net's config then listens on 127.0.0.1 for that port |
| On the Pi | The serial console of a Home Assistant box on a Zero W, raw TCP at 115200: readable, and commands work |
| Not tested | Reachable from the web terminal only, on the Pi, copying with Ctrl+C on Windows and Linux |

## MCP server

Claude Code connected to the PoE box, with the TinyS3 echo device in port 3 on raw TCP at 921600 (2026-12-23):

| What | Result |
|---|---|
| Read-only | Only the four read-only tools are offered; listing the ports and reading the ser2net log work |
| Send | Text and hex bytes come back from the device, and **until** stops at the text |
| Settings | Changed to 57600 and back; the device reports each speed |
| RTS and DTR | The device reports RTS off and on. With DTR off it reports nothing, probably because its USB serial port doesn't send without DTR |
| Bootloader | An ESP32 with a CP2104 says "waiting for download", and turning DTR and RTS off starts its firmware again, in raw TCP and RFC 2217 mode |
| RFC 2217 | 20 of 20 texts sent right after connecting are echoed by the ESP32. ser2net drops what it gets before the telnet negotiation is done, so the server waits for that |
| Flashing that ESP32 with esptool | 282 KB written and verified in 17 s at 115200, with the bootloader started through MCP |
| Empty port | Refused with "Nothing is plugged into port 2." |
| Protocol, on a Mac with stand-in devices | MCP 2026-07-28 and the older handshake, wrong and replaced keys, requests from web pages, a port with four clients, and a port that is only reachable from the web terminal |
| Not tested | USBTMC ports through MCP |

## ESPHome program on macOS

An earlier one-port config on macOS with ESPHome 2026.11.0 (2026-11-21), with a UM TinyS3 running [tools/serial-echo](../tools/serial-echo/serial-echo.ino) as the serial device, and serialx as the client over `esphome://`:

| What | Result |
|---|---|
| Build | `esphome/usb-port-gateway.yaml` compiles to a host binary (about 780 KB) and runs |
| API | Client connects with encryption and sees the port in `serial_proxies` (`name='Port 1'`, `port_type=TTL`) |
| Data | Echo works; 20 lines of 200 characters round-tripped intact in 0.4 s |
| DTR/RTS | Client changes reach the device |
| Runtime baud/parity | Stock ESPHome: **not applied** (the client gets OK, the port stays at the YAML baud rate). With the patched components: applied, see [Development](development.md#patched-esphome-components) |
| `port_type: USB_SERIAL` | Rejected on host (ESP32 `usb_uart` only), so host ports use `TTL` |
| Port missing at startup | Its uart is marked failed until the program restarts (on the Pi, plugging the device in restarts it) |
| mDNS | The host build announces nothing, hence the avahi service |
| Home Assistant | Home Assistant 2026.11.2 added it as an ESPHome device with encryption and listed `Port 1` in `serial_proxies`. The avahi file's records, announced from the Mac with `dns-sd`, were matched by the ESPHome zeroconf flow (a zeroconf discovery key on the entry) |
| Preferences | Written to `$HOME/.esphome/prefs/` |

The same tests straight from serialx to the TinyS3 (no gateway) apply baud, parity and DTR/RTS, so the gap is in ESPHome.

## Not tested yet

- Does an ordinary USB hub on an OTG cable work instead of the HAT? The detection follows hubs behind hubs, which is how many 7-port hubs are built, but has only been tested with made-up ones.
