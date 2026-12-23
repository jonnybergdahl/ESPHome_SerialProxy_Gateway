# USB Port Gateway

*Put USB serial devices and test instruments on your network, over raw TCP, RFC 2217, ESPHome or USBTMC.*

A Raspberry Pi Zero (W or 2 W) with a USB hub, set up from a web page. Plug in serial devices, consoles, ESP32 boards or instruments such as oscilloscopes, and choose per USB port how it is shared: raw TCP and RFC 2217 for terminal apps and scripts, ESPHome for Home Assistant, and USBTMC for test instruments. A terminal in the browser and an MCP server for AI clients use the same ports.

> **Status:** runs on a Pi Zero W with the 4-port USB HUB HAT and on a Pi Zero 2 W with the PoE ETH/USB HUB HAT. All four modes work, and both boxes have been used with Home Assistant.

## How it works

Each USB port is in one mode, chosen in the [web GUI](#web-gui), and only that mode is exposed:

| Mode | Served by | Connect with | Serial settings |
|---|---|---|---|
| Raw TCP (default) | ser2net | `socket://<host>:300N` | Fixed, set in the GUI |
| RFC 2217 | ser2net | `rfc2217://<host>:300N` | Start values from the GUI; the client changes them, and DTR/RTS |
| ESPHome | ESPHome [host-platform](https://esphome.io/components/host/) program | [Serial proxy](https://esphome.io/components/serial_proxy/) "Port N" through the ESPHome API on port 6053 | Set by the client (Home Assistant) |
| USBTMC | [USBTMC bridge](#usbtmc-instruments) | Raw SCPI: `TCPIP::<host>::300N::SOCKET` in PyVISA, or `socket://<host>:300N` | None |

N is the port number, so port 1 is on TCP port 3001. The URLs work with [serialx](https://puddly.github.io/serialx/). A port is a USB connector, not a device, so moving a device to another USB port moves it to another TCP port.

The gateway detects which USB ports there are: three on the PoE ETH/USB HUB HAT, whose fourth hub port is its Ethernet adapter, four on the USB HUB HAT, and seven on a 7-port hub, up to 16 in all. It saves them, so the numbers stay the same when a hub drops out. After connecting another hub, select **Detect ports** on the GUI's System page. Settings stay with their USB port.

```mermaid
flowchart LR
  dev["USB device in port N"] --> mode{"Mode of port N"}
  mode -->|Raw TCP or RFC 2217| s2n["ser2net, TCP 300N"]
  mode -->|ESPHome| esp["ESPHome program, API 6053"]
  mode -->|USBTMC| tmc["USBTMC bridge, TCP 300N"]
  s2n --> client["serialx, terminal apps"]
  esp --> ha["Home Assistant"]
  tmc --> visa["PyVISA, SCPI clients"]
```

- **One owner per port:** each raw TCP or RFC 2217 port has a ser2net of its own, with a config that the GUI writes to `/var/lib/usb-port-gateway/ser2net/N.yaml`, so changing one port doesn't disconnect the others. The ESPHome program opens `/var/lib/usb-port-gateway/esphome/portN`, a link the GUI only creates for ports in ESPHome mode. Changing modes needs no rebuild.
- **The ESPHome program runs only when needed:** while at least one port is in ESPHome mode. Avahi announces it to Home Assistant only while it runs.
- **All 16 proxies are always in the API:** a client sees "Port 1" to "Port 16". Ports that don't exist, aren't in ESPHome mode, or were empty when the program started are reported as ports without a device, and Home Assistant leaves them out of its list.
- **Sharing:** up to 4 clients can share a raw TCP, RFC 2217 or USBTMC port. An ESPHome serial proxy takes one client at a time.

## USBTMC instruments

Many oscilloscopes, multimeters and generators use USBTMC on their USB port instead of a serial port. In USBTMC mode the gateway makes such an instrument look like one with a raw SCPI network port: a client sends commands that end with a newline, and gets the reply to each query.

```python
import pyvisa

scope = pyvisa.ResourceManager("@py").open_resource("TCPIP::usb-gateway.local::3003::SOCKET")
scope.read_termination = scope.write_termination = "\n"
scope.timeout = 12000  # ms, longer than the gateway's own 10 s
print(scope.query("*IDN?"))
```

- **Sharing:** the bridge finishes one command and its reply before the next, and only the client that asked gets the reply.
- **Binary data**, such as screenshots and waveforms, passes intact both ways when it's sent as a block with a length (`#9000036690...`). In PyVISA, read it with `query_binary_values`.
- **No reply:** a query the instrument doesn't answer (such as a misspelled one) holds up its other clients for 10 seconds. The bridge then clears the instrument and checks it with `*IDN?`. The client gets nothing, so give it a longer timeout than that, or it may take a late reply for the answer to its next query.
- **Left out:** the status byte, service requests, triggers and device clear of USBTMC. Raw SCPI has no way to send them.

An instrument with its own network port doesn't need the gateway.

## Install

On the Pi, in this repo:

1. Set up ser2net and the web GUI, with the host name you want:

   ```sh
   sudo setup/install.sh --hostname usb-gateway
   ```

2. For ESPHome mode, build the ESPHome program on the Pi as your normal user. The host name and MAC are compiled in. The first run takes about 35 minutes on a Pi Zero W (22 to install ESPHome, 11 to compile) and 8 minutes on a Zero 2 W:

   ```sh
   tools/build-esphome.sh
   ```

3. Install it. Use the same host name:

   ```sh
   sudo setup/install.sh --esphome --hostname usb-gateway
   ```

Home Assistant shows the box as "USB Port Gateway" plus its host name, such as "USB Port Gateway serial2".

The program has no API key until Home Assistant sets one when you add it, so add it right after putting the first port in ESPHome mode.

## Hardware

| Option | Parts | Device ports |
|---|---|---|
| A. PoE | Pi Zero 2 W, ETH/USB HUB HAT (PoE version), PoE switch port or 802.3af injector | 3 |
| B. Wi-Fi | Pi Zero W, 4-port USB HUB HAT, 5V ~2.5 A supply | 4 |

Both: microSD card 16 GB+ and one USB cable per device.

The Waveshare 4-port HAT didn't work with a Zero 2 W here: its hub kept dropping off the bus (USB error -71, full speed only). A Zero W v1.1 runs it stable at high speed.

### PoE HAT (option A)

The hub's fourth port is the Ethernet adapter, so three are left for devices:

| Port | Position on the HAT |
|---|---|
| 1 | Farthest from the Ethernet jack |
| 2 | Middle |
| 3 | Next to the Ethernet jack |

**Plugging or unplugging a cable at the HAT can make its whole USB hub drop out**, which cuts Ethernet and every port for up to 10 seconds. It recovers by itself. Plugging in at the device's end of the cable didn't cause it, so the likely cause is the contact between the HAT and the Pi moving, not power. Connect the cables to the HAT once and leave them there.

After a dropout the hub can come back at full speed (12 Mbit/s instead of 480). Ethernet gets slower, and some devices stop working: the TinyS3 was detected but didn't answer. Check the hub's speed with `lsusb -t`. A reboot didn't help. What did: shut the Pi down, unplug Ethernet to cut the power, take the HAT off and put it back firmly.

Wi-Fi can be turned off with `--ethernet` and a reboot. Ethernet is then the only way in. If it doesn't come up, put the SD card in another computer and remove the line `dtoverlay=disable-wifi` from `config.txt`; the box then uses Wi-Fi again, if it was set up before.

## Repository layout

| Path | What it is |
|---|---|
| `setup/install.sh` | Sets up stock Raspberry Pi OS Lite (32-bit on a Zero W): Bluetooth off, ser2net, the web GUI (unless `--no-gui`), the ESPHome program (`--esphome`), optional read-only root |
| `ser2net/ser2net.yaml.example` | ser2net config for use without the web GUI (`--no-gui`): USB ports 1–4 on raw TCP 3001–3004, up to 4 clients each |
| `gui/` | Web GUI: `usb_port_gateway_gui.py` (aiohttp), its MCP server `mcp_server.py`, and `static/` (pages in the Web_Bergdahl_Template look) |
| `systemd/usb-port-gateway-gui.service` | Web GUI service unit (user `usbgw`, port 80) |
| `esphome/usb-port-gateway.yaml` | ESPHome host config |
| `tools/build-esphome.sh` | Builds the ESPHome program on the Pi, for its host name and MAC |
| `systemd/usb-port-gateway-esphome.service` | ESPHome program service unit (runs only while a port is in ESPHome mode) |
| `usbtmc/usbtmc_bridge.py` | USBTMC bridge: raw SCPI over TCP, Python without extra packages |
| `systemd/usb-port-gateway-usbtmc.service` | USBTMC bridge service unit (runs only while a port is in USBTMC mode) |
| `systemd/usb-port-gateway-ser2net@.service` | ser2net for one port (runs only while the port is in raw TCP or RFC 2217 mode) |
| `systemd/usb-port-gateway-replug@.service` | Restarts the ESPHome program when a device is plugged into a port in ESPHome mode; started by the udev rules |
| `avahi/usb-port-gateway.service` | Template for the ESPHome mDNS record, so Home Assistant discovers the box |
| `udev/90-usb-port-gateway.rules` | Names devices by USB port, `/dev/usb-port-gateway/tty-1-1.3` for port 3 of the hub (`usbtmc-1-1.3` for USBTMC instruments), and puts USB serial ports in raw mode without echo when they appear |
| `udev/serial-raw.py` | Turns off echo on a new serial port right after opening it; run by the udev rules |
| `patches/host-uart-load-settings.patch`, `tools/prepare-components.sh` | Patched ESPHome `uart` + `serial_proxy`, so on host client baud changes work and clients see the USB device behind each port (see below) |
| `tools/serial-echo/` | Test firmware for an ESP32-S3 with native USB: echoes lines and reports the baud rate and DTR/RTS the host sets |
| `tools/serial-echo-uart/` | Test firmware for an ordinary ESP32 board with a USB serial chip: echoes lines, and `baud 57600` changes its speed |

## Web GUI

`setup/install.sh` installs a web GUI at `http://<host>/`. It uses the look of [Web_Bergdahl_Template](https://github.com/jonnybergdahl/Web_Bergdahl_Template): top bar, left menu, light and dark themes, Material Symbols icons (loaded from Google Fonts, so the browser needs internet access for the icons).

On first start it asks for a user name and password (at least 8 characters) and creates the account; after that it asks for them to sign in. Change the password on the **Account** page (account menu, top right). Forgot it? Remove the account, and the next visit creates a new one (port settings are kept):

```sh
sudo -u usbgw python3 /opt/usb-port-gateway/gui/usb_port_gateway_gui.py --reset-account
sudo systemctl restart usb-port-gateway-gui
```

Until the account is created, anyone who can reach the gateway can create it, so do that right after installing.

| Page | What it does |
|---|---|
| Status | One card per port: the device (product, tty, driver, USB ID, serial number), its mode, address or port, and connected clients. Refreshes every 3 seconds |
| Ports | A tab per USB port. At the top the settings, which can be collapsed: mode, baud rate, format (such as 8N1), RTS/CTS flow control, and whether it is reachable from the **Network** or only from the **Web terminal**, so a console can only be used from this page after signing in. **Connect** opens the terminal, and saves changed settings first (in ESPHome mode, which has no terminal, the button is **Save**). Saving disconnects that port's clients only, except that ports in ESPHome mode share one program, and those in USBTMC mode one bridge. Below them a terminal ([xterm.js](https://xtermjs.org)) on a raw TCP, RFC 2217 or USBTMC port, as one more client. It stays connected while you look at another port. Every key goes straight to the device, so logins, Tab, arrow keys, Ctrl+C and full-screen programs work, for example on the serial console of a firewall or server. **Whole lines** sends one line at a time instead; USBTMC ports always use it. Enter sends CR, LF or CR+LF, the screen fits the page or is 80 × 24, and there is a hex view; these are saved per port. **RTS** and **DTR** switch the two control lines, and **Bootloader** runs the reset sequence that puts an ESP32 or ESP8266 board with the usual auto-reset circuit in download mode. Turning **RTS** on and off again then restarts it normally. Hold the mouse over a setting for help |
| System | Host name, addresses, Wi-Fi signal, uptime, load, memory, CPU temperature, state of ser2net, the ESPHome program and the USBTMC bridge, their logs, **Detect ports**, and the access level and key of the [MCP server](#mcp-server) |
| Account | The user name, and changing the password (signs out other browsers) |

It runs as the `usbgw` user (group `dialout`, `adm` for the journal), binds port 80 through `CAP_NET_BIND_SERVICE`, and keeps its settings, user name, password hash (scrypt) and session secret in `/etc/usb-port-gateway/gui.json`. Sessions are an HMAC-signed cookie valid for 12 hours. A sudoers rule lets it restart the ports' ser2net services (`usb-port-gateway-ser2net@N`), the ESPHome program (`usb-port-gateway-esphome`) and the USBTMC bridge (`usb-port-gateway-usbtmc`) and nothing else. Its settings win: at start it rewrites the ports' ser2net configs if they differ. It is plain HTTP, meant for a trusted LAN. With `--overlayfs` (read-only root), saved settings are lost at reboot.

Files in `gui/static/`: `index.html` and `login.html`, the template's `css/theme.css`, `css/app.css`, `js/app.js` and `js/theme.js` unchanged, and the gateway's own `css/gui.css`, `js/gui.js` and `assets/app-icon.svg`. `vendor/xterm/` holds xterm.js 6.0.0 and its fit add-on 0.11.0, unmodified from npm (MIT, licenses included), so the terminal works without internet access.

## Flashing an ESP32 through the gateway

An ESP32 board with a USB serial chip and the usual auto-reset circuit can be flashed while it's plugged into the gateway:

1. Put the port in raw TCP mode at 115200 8N1.
2. Connect the GUI's terminal to the port and select **Bootloader**. It should show "waiting for download". Leave the terminal connected, so that the port stays open.
3. Flash with esptool, without its own reset:

   ```sh
   esptool --port socket://serial2.local:3001 --chip esp32 --before no-reset --after no-reset \
     write-flash 0x1000 bootloader.bin 0x8000 partitions.bin 0xe000 boot_app0.bin 0x10000 app.bin
   ```

4. In the terminal, turn RTS on and off again to start the new firmware.

esptool's own reset didn't work over RFC 2217 (`Wrong boot mode detected`), so the gateway has to start the bootloader. Raw TCP has a fixed speed, so leave out `--baud`. The files and addresses above are what `arduino-cli compile --output-dir` makes for an ESP32; `boot_app0.bin` comes with the Arduino core.

## MCP server

The web GUI has an MCP server at `http://<host>/mcp`, so AI clients such as Claude Code can use the ports. It is off until you turn it on under **System** > **MCP server**:

| Access | What a client can do |
|---|---|
| Off | Nothing |
| Read-only | See the ports with their devices, settings and clients, the system info and the service logs, and listen to a port for up to 60 seconds |
| Full control | Also send text or bytes, set RTS and DTR, start the bootloader, and change a port's mode, baud rate, format and flow control |

The level applies to all ports, and a change takes effect right away. Turning it on makes a key, and the card shows the command that adds the server to Claude Code:

```sh
claude mcp add --transport http serial2 http://serial2.local/mcp --header "Authorization: Bearer <key>"
```

The key is only shown when it is made; the gateway keeps a hash of it. **New key** replaces it. Removing the account with `--reset-account` also turns the server off and removes the key.

- **Not through MCP:** the account, the key, the access level, detecting ports, and **Reachable from**. A port that is only reachable from the web terminal can't be put in ESPHome or USBTMC mode either, because that would open it to the network. MCP clients can use such a port.
- **Full control and consoles:** a client can type into whatever is logged in on a console. Use **Read-only** on a gateway with consoles, unless you want that.
- **Clients:** a tool call is one more client on the port while it runs. If the port already has four, it refuses rather than disconnect the oldest.
- **Listening:** nothing is recorded, so a client only sees what arrives while it listens. If nobody else is connected, listening opens the serial port, which restarts some boards.
- **ESPHome ports** can be listed and switched to another mode, but not read or written.
- **Encryption:** there is none, so the key can be read on the network, like the GUI's password. Use it only on a network you trust.

It speaks MCP 2026-07-28 and the older versions from 2025-03-26, over Streamable HTTP. Requests from web pages (with an `Origin` header) are refused. Each full control call is written to the GUI's journal, without what was sent: `journalctl -u usb-port-gateway-gui`.

## Tested so far

### On the Pi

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

### On the Pi with the PoE HAT

Pi Zero 2 W Rev 1.0, Raspberry Pi OS Lite 64-bit (trixie), ETH/USB HUB HAT on PoE, TinyS3 with the echo firmware and an ESP32 board with a CP2104 (2026-12-22, unless noted):

| What | Result |
|---|---|
| Power and hub | No undervoltage; the hub and Ethernet run at high speed |
| Raw TCP | 20 lines of 192 characters echoed intact on each of the three ports |
| Plugging in | At the HAT: the hub and Ethernet often drop out. At the device's end of the cable: 5 of 5 replugs clean. See [PoE HAT](#poe-hat-option-a) |
| ESPHome build | 8 min including installing ESPHome; 21 s after a small change |
| Home Assistant | 2026.12.3 discovers and adds it, and sets its own key; connections without a key or with the all-zeros key are refused. The ESP32 board is listed as "CP2104 USB to UART Bridge Controller" |
| ESPHome mode, TinyS3 (2026-12-23) | 20 lines of 192 characters echoed intact at 115200; an unsupported baud rate and an empty port give the client an error |
| Hub stuck at full speed (2026-12-23) | The TinyS3 was detected but didn't answer. Reseating the HAT fixed it, see [PoE HAT](#poe-hat-option-a) |
| Reboot | ser2net and the web GUI start by themselves. In ESPHome mode Home Assistant also reconnects by itself (tested by cutting the power) |
| USBTMC | Rigol MSO1104Z in port 3, from a Mac over the network: 50 `*IDN?` in 0.6 s, PNG screenshots in 1.2 s, a 1.15 MB BMP in 2.4 s, all intact. Three clients at once each get their own replies. After a bad query it works again in 10 s, and restarting the bridge during a screenshot leaves nothing behind in the scope |
| USBTMC, second instrument | Rigol DM3058E multimeter, swapped in for the scope while the bridge kept running: 21 `*IDN?` at 5–9 ms each, and DC voltage readings at about two a second |
| Not tested | USBTMC with PyVISA, in the web terminal, with commands that carry binary data, or with the USB hub at high speed (it had fallen back to full speed); RFC 2217, running for a long time |

### Web terminal

The GUI on a Mac with a simulated console, a shell on a pseudo-terminal (2026-12-22):

| What | Result |
|---|---|
| Keys | Typing, Tab completion, arrow keys, Ctrl+A/D/K/U, Backspace, Escape and paste reach the console; `vi` draws correctly. The page's own shortcuts stay out of the way |
| Whole lines, hex | Commands go out with the chosen line ending, and USBTMC ports switch to it by themselves |
| Reachable from the web terminal only | Saved, and ser2net's config then listens on 127.0.0.1 for that port |
| On the Pi | The serial console of a Home Assistant box on a Zero W, raw TCP at 115200: readable, and commands work |
| Not tested | Reachable from the web terminal only, on the Pi, copying with Ctrl+C on Windows and Linux |

### MCP server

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

### ESPHome program on macOS

An earlier one-port config on macOS with ESPHome 2026.11.0 (2026-11-21), with a UM TinyS3 running [tools/serial-echo](tools/serial-echo/serial-echo.ino) as the serial device, and serialx as the client over `esphome://`:

| What | Result |
|---|---|
| Build | `esphome/usb-port-gateway.yaml` compiles to a host binary (about 780 KB) and runs |
| API | Client connects with encryption and sees the port in `serial_proxies` (`name='Port 1'`, `port_type=TTL`) |
| Data | Echo works; 20 lines of 200 characters round-tripped intact in 0.4 s |
| DTR/RTS | Client changes reach the device |
| Runtime baud/parity | Stock ESPHome: **not applied** (the client gets OK, the port stays at the YAML baud rate). With the patched components: applied, see below |
| `port_type: USB_SERIAL` | Rejected on host (ESP32 `usb_uart` only), so host ports use `TTL` |
| Port missing at startup | Its uart is marked failed until the program restarts (on the Pi, plugging the device in restarts it) |
| mDNS | The host build announces nothing, hence the avahi service |
| Home Assistant | Home Assistant 2026.11.2 added it as an ESPHome device with encryption and listed `Port 1` in `serial_proxies`. The avahi file's records, announced from the Mac with `dns-sd`, were matched by the ESPHome zeroconf flow (a zeroconf discovery key on the entry) |
| Preferences | Written to `$HOME/.esphome/prefs/` |

The same tests straight from serialx to the TinyS3 (no gateway) apply baud, parity and DTR/RTS, so the gap is in ESPHome.

#### Runtime baud changes on host

In stock ESPHome 2026.11.0, `SerialProxy::configure()` stores the new settings but calls `load_settings()` only under `#if defined(USE_ESP8266) || defined(USE_ESP32)`, and `HostUartComponent` has no `load_settings()` that re-runs `tcsetattr`.

[patches/host-uart-load-settings.patch](patches/host-uart-load-settings.patch) fixes that, and more:

- `uart_component.h`: declares `load_settings()` for `USE_HOST` too.
- `uart_component_host.*`: the termios setup moves from `setup()` into `apply_settings_()`, which `load_settings()` calls again on the open port. RTS/CTS flow control is now honored instead of always being turned off.
- `serial_proxy.cpp`: calls `load_settings()` on `USE_HOST` too, and answers with an error when the port refuses the settings, such as a baud rate Linux doesn't have.
- `serial_proxy.*` and `uart_component_host.*`: report the USB device behind each port (names, IDs and serial number from `/sys`), and a port that couldn't be opened as one without a device. Home Assistant names the ports after that and leaves out the ones without a device. Stock ESPHome only does this for USB ports on an ESP32.
- `serial_proxy.*` and `api`: check once a second whether each device is still there, and tell connected clients when it's gone.
- `uart_component_host.*`: log a port error once instead of on every read, which filled the log when a client had an unplugged port open.
- `uart/__init__.py`: allows port paths with more than two levels, such as `/var/lib/usb-port-gateway/esphome/port1`. ESPHome 2026.11.0 only accepts paths like `/dev/ttyUSB0`. Fixed in ESPHome by [esphome/esphome#24623](https://github.com/esphome/esphome/pull/24623), so remove this part of the patch when upgrading to a release that has it.

`tools/prepare-components.sh` copies `api`, `uart` and `serial_proxy` from the installed ESPHome into `components/` (git-ignored, since it's ESPHome's GPLv3 source) and applies the patch. `esphome/usb-port-gateway.yaml` loads them as `external_components`. Run the script again after upgrading ESPHome, and drop it once the fix is in ESPHome.

```sh
tools/prepare-components.sh
cd esphome && ../.venv/bin/esphome compile usb-port-gateway.yaml
```

Tested through the proxy with the TinyS3: 9600 8E1, 57600 8O2, 19200 7N1 and 230400 8N1 all reached the device, with data echoed after each change.

## Open questions

- Does an ordinary USB hub on an OTG cable work instead of the HAT? The detection follows hubs behind hubs, which is how many 7-port hubs are built, but has only been tested with made-up ones.
