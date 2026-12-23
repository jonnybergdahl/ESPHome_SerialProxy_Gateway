# USB Port Gateway

*Put USB serial devices and test instruments on your network, over raw TCP, RFC 2217, ESPHome or USBTMC.*

A Raspberry Pi Zero (W or 2 W) with a USB hub, set up from a web page. Plug in serial devices, consoles, ESP32 boards or instruments such as oscilloscopes, and choose per USB port how it is shared: raw TCP and RFC 2217 for terminal apps and scripts, ESPHome for Home Assistant, and USBTMC for test instruments. A terminal in the browser and an MCP server for AI clients use the same ports.

> **Status:** runs on a Pi Zero W with the 4-port USB HUB HAT and on a Pi Zero 2 W with the PoE ETH/USB HUB HAT. All four modes work, and both boxes have been used with Home Assistant.

## What you can do with it

Each USB port is in one mode, chosen in the web GUI:

| Mode | Use it for | Connect with | Serial settings |
|---|---|---|---|
| Raw TCP (default) | Serial consoles, terminal apps, scripts | `socket://<host>:300N` | Fixed, set in the GUI |
| RFC 2217 | Programs that change the serial settings themselves | `rfc2217://<host>:300N` | Start values from the GUI; the client changes them, and DTR/RTS |
| ESPHome | Home Assistant | "Port N" under its serial ports, see [Home Assistant](#home-assistant) | Set by Home Assistant |
| USBTMC | Oscilloscopes, multimeters and other test instruments | `TCPIP::<host>::300N::SOCKET` in PyVISA, see [USBTMC instruments](docs/usbtmc.md) | None |

N is the port number, so port 1 is on TCP port 3001. The URLs work with [serialx](https://puddly.github.io/serialx/). A port is a USB connector, not a device, so moving a device to another USB port moves it to another TCP port.

Up to 4 clients can share a raw TCP, RFC 2217 or USBTMC port. A port in ESPHome mode takes one client at a time.

## Hardware

| Option | Parts | Device ports |
|---|---|---|
| A. PoE | Pi Zero 2 W, ETH/USB HUB HAT (PoE version), PoE switch port or 802.3af injector | 3 |
| B. Wi-Fi | Pi Zero W, 4-port USB HUB HAT, 5V ~2.5 A supply | 4 |

Both: microSD card 16 GB+ and one USB cable per device.

The Waveshare 4-port HAT didn't work with a Zero 2 W here: its hub kept dropping off the bus (USB error -71, full speed only). A Zero W v1.1 runs it stable at high speed.

The gateway finds out which USB ports there are, up to 16, and saves their numbers, so they stay the same when a hub drops out. An ordinary USB hub should work instead of a HAT, but hasn't been tested.

### PoE HAT

The hub's fourth port is the Ethernet adapter, so three are left for devices:

| Port | Position on the HAT |
|---|---|
| 1 | Farthest from the Ethernet jack |
| 2 | Middle |
| 3 | Next to the Ethernet jack |

**Plugging or unplugging a cable at the HAT can make its whole USB hub drop out**, which cuts Ethernet and every port for up to 10 seconds. It recovers by itself. Plugging in at the device's end of the cable didn't cause it, so the likely cause is the contact between the HAT and the Pi moving, not power. Connect the cables to the HAT once and leave them there.

After a dropout the hub can come back at full speed (12 Mbit/s instead of 480). Ethernet gets slower, and some devices stop working: the TinyS3 was detected but didn't answer. Check the hub's speed with `lsusb -t`. A reboot didn't help. What did: shut the Pi down, unplug Ethernet to cut the power, take the HAT off and put it back firmly.

## Install

1. Write Raspberry Pi OS Lite to the SD card with [Raspberry Pi Imager](https://www.raspberrypi.com/software/): 32-bit for a Zero W, 64-bit for a Zero 2 W. Set a user name and password, turn on SSH, and enter your Wi-Fi if you use it.

2. Sign in to the Pi over SSH and get the code:

   ```sh
   sudo apt update && sudo apt install -y git
   git clone https://github.com/jonnybergdahl/USB_Port_Gateway.git
   cd USB_Port_Gateway
   ```

3. Install the gateway, with the host name you want:

   ```sh
   sudo setup/install.sh --hostname usb-gateway
   ```

4. Open `http://usb-gateway.local/` and create the user name and password (at least 8 characters). Do it right away: until then, anyone who can reach the gateway can.

5. Restart the Pi with `sudo reboot`.

### ESPHome mode

ESPHome mode needs a program that is built on the Pi, for its host name. Skip this if you don't use Home Assistant.

1. Build it as your normal user, after step 3 above. The first time takes about 35 minutes on a Zero W and 8 minutes on a Zero 2 W:

   ```sh
   tools/build-esphome.sh
   ```

2. Install it, with the same host name:

   ```sh
   sudo setup/install.sh --esphome --hostname usb-gateway
   ```

### Options

| Option | What it does |
|---|---|
| `--hostname NAME` | The host name. Without it, the box is renamed to `usb-gateway` |
| `--esphome` | Also installs the ESPHome program, see above |
| `--ethernet` | Turns off Wi-Fi after a restart. Ethernet is then the only way in |
| `--no-gui` | Leaves out the web GUI. Edit `/etc/ser2net.yaml` by hand instead |
| `--overlayfs` | Makes the SD card read-only. Settings saved after that are lost at a restart, so do this last |

If Ethernet doesn't come up after `--ethernet`, put the SD card in another computer and remove the line `dtoverlay=disable-wifi` from `config.txt`. The box then uses Wi-Fi again, if it was set up before.

### Update

Use the same options and host name as when you installed. This disconnects all clients for a moment. Your settings are kept.

```sh
cd USB_Port_Gateway
git pull
tools/build-esphome.sh                                    # only for ESPHome mode
sudo setup/install.sh --esphome --hostname usb-gateway    # leave out --esphome if you don't use it
```

## Web GUI

| Page | What it does |
|---|---|
| Status | What is plugged into each port, its mode, address and connected clients |
| Ports | Settings and a terminal for each port |
| System | Host name, addresses, load, temperature, service logs, **Refresh ports** and the MCP server |
| Account | Changes the password (account menu, top right) |

**Setting up a port:** open **Ports**, pick the port's tab, and choose mode, baud rate, format (such as 8N1) and flow control. **Connect** saves the settings and opens a terminal (in ESPHome mode, which has no terminal, the button is **Save**). Hold the mouse over a setting for help.

Saving disconnects only that port's clients. The exceptions are ports in ESPHome mode, which share one program, and ports in USBTMC mode, which share another: saving one disconnects the others in the same mode.

- **Terminal:** every key goes straight to the device, so logins, Tab, arrow keys, Ctrl+C and full-screen programs work. **Whole lines** sends one line at a time instead.
- **Reachable from:** pick **Web terminal** to close the port to the network, so a console can only be used after signing in to the GUI (or with the MCP server's key, when that is on).
- **RTS, DTR and Bootloader:** switch the two control lines, or put an ESP32 or ESP8266 board in download mode. See [Flashing an ESP32](docs/flashing-esp32.md).
- **Another hub:** after connecting one, select **Refresh ports** on the System page. Settings stay with their USB port.

The GUI, raw TCP, RFC 2217 and USBTMC have no encryption, so use the gateway only on a network you trust. The GUI's icons come from Google Fonts, so your browser needs internet access to show them.

### Forgot the password?

Remove the account, and the next visit creates a new one. Port settings are kept, but the MCP server is turned off and its key removed.

```sh
sudo -u usbgw python3 /opt/usb-port-gateway/gui/usb_port_gateway_gui.py --reset-account
sudo systemctl restart usb-port-gateway-gui
```

## Home Assistant

1. Install [ESPHome mode](#esphome-mode), and put a port in it on the GUI's Ports page.
2. In Home Assistant, go to **Settings** > **Devices & services**. The box is discovered as "USB Port Gateway" plus its host name. Add it. Do this right after step 1, because the box has no key until Home Assistant sets one.
3. The device shows up by name under **Settings** > **Connectivity** > **Serial**, and integrations that use a serial port can pick it.

Home Assistant only finds the box while at least one port is in ESPHome mode.

## More

- [USBTMC instruments](docs/usbtmc.md): using oscilloscopes and multimeters, with a PyVISA example
- [Flashing an ESP32](docs/flashing-esp32.md) while it's plugged into the gateway
- [MCP server](docs/mcp-server.md): lets AI clients such as Claude Code use the ports
- [Test results](docs/test-results.md): what has been tested, and what hasn't
- [Development](docs/development.md): how it works inside, the repo's layout and the patched ESPHome components
