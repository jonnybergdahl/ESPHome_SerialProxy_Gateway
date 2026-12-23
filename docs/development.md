# Development

[Back to the README](../README.md)

How the gateway works inside, what is where in the repo, and why ESPHome is patched. For what has been tested, see [Test results](test-results.md).

## How it works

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

## Web GUI

The GUI uses the look of [Web_Bergdahl_Template](https://github.com/jonnybergdahl/Web_Bergdahl_Template) and runs as the `usbgw` user (group `dialout`, `adm` for the journal), binds port 80 through `CAP_NET_BIND_SERVICE`, and keeps its settings, user name, password hash (scrypt) and session secret in `/etc/usb-port-gateway/gui.json`. Sessions are an HMAC-signed cookie valid for 12 hours. A sudoers rule lets it restart the ports' ser2net services (`usb-port-gateway-ser2net@N`), the ESPHome program (`usb-port-gateway-esphome`) and the USBTMC bridge (`usb-port-gateway-usbtmc`) and nothing else. Its settings win: at start it rewrites the ports' ser2net configs if they differ. It is plain HTTP, meant for a trusted LAN. With `--overlayfs` (read-only root), saved settings are lost at reboot.

Files in `gui/static/`: `index.html` and `login.html`, the template's `css/theme.css`, `css/app.css`, `js/app.js` and `js/theme.js` unchanged, and the gateway's own `css/gui.css`, `js/gui.js` and `assets/app-icon.svg`. `vendor/xterm/` holds xterm.js 6.0.0 and its fit add-on 0.11.0, unmodified from npm (MIT, licenses included), so the terminal works without internet access.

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
| `patches/host-uart-load-settings.patch`, `tools/prepare-components.sh` | Patched ESPHome `uart` + `serial_proxy`, so on host client baud changes work and clients see the USB device behind each port (see [below](#patched-esphome-components)) |
| `tools/serial-echo/` | Test firmware for an ESP32-S3 with native USB: echoes lines and reports the baud rate and DTR/RTS the host sets |
| `tools/serial-echo-uart/` | Test firmware for an ordinary ESP32 board with a USB serial chip: echoes lines, and `baud 57600` changes its speed |
| `docs/` | This page, [test results](test-results.md), and the guides that the README links to |

## Patched ESPHome components

`tools/build-esphome.sh` does all of this on the Pi. In stock ESPHome 2026.11.0, `SerialProxy::configure()` stores the new settings but calls `load_settings()` only under `#if defined(USE_ESP8266) || defined(USE_ESP32)`, and `HostUartComponent` has no `load_settings()` that re-runs `tcsetattr`.

[patches/host-uart-load-settings.patch](../patches/host-uart-load-settings.patch) fixes that, and more:

- `uart_component.h`: declares `load_settings()` for `USE_HOST` too.
- `uart_component_host.*`: the termios setup moves from `setup()` into `apply_settings_()`, which `load_settings()` calls again on the open port. RTS/CTS flow control is now honored instead of always being turned off.
- `serial_proxy.cpp`: calls `load_settings()` on `USE_HOST` too, and answers with an error when the port refuses the settings, such as a baud rate Linux doesn't have.
- `serial_proxy.*` and `uart_component_host.*`: report the USB device behind each port (names, IDs and serial number from `/sys`), and a port that couldn't be opened as one without a device. Home Assistant names the ports after that and leaves out the ones without a device. Stock ESPHome only does this for USB ports on an ESP32.
- `serial_proxy.*` and `api`: check once a second whether each device is still there, and tell connected clients when it's gone.
- `uart_component_host.*`: log a port error once instead of on every read, which filled the log when a client had an unplugged port open.
- `uart/__init__.py`: allows port paths with more than two levels, such as `/var/lib/usb-port-gateway/esphome/port1`. ESPHome 2026.11.0 only accepts paths like `/dev/ttyUSB0`. Fixed in ESPHome by [esphome/esphome#24623](https://github.com/esphome/esphome/pull/24623), so remove this part of the patch when upgrading to a release that has it.

`tools/prepare-components.sh` copies `api`, `uart` and `serial_proxy` from the installed ESPHome into `components/` (git-ignored, since it's ESPHome's GPLv3 source) and applies the patch. `esphome/usb-port-gateway.yaml` loads them as `external_components`. Run the script again after upgrading ESPHome, and drop it once the fix is in ESPHome.

To compile on a development machine, with ESPHome in `.venv`:

```sh
tools/prepare-components.sh
cd esphome && ../.venv/bin/esphome compile usb-port-gateway.yaml
```

Tested through the proxy with the TinyS3: 9600 8E1, 57600 8O2, 19200 7N1 and 230400 8N1 all reached the device, with data echoed after each change.
