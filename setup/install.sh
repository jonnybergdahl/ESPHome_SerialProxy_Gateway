#!/usr/bin/env bash
# Sets up a Pi Zero (W or 2 W) on stock Raspberry Pi OS Lite as a USB Port Gateway.
# Tested on a Zero W with Pi OS Lite 32-bit and a Zero 2 W with 64-bit (trixie).
#
# Usage: sudo ./install.sh [--esphome] [--no-gui] [--ethernet] [--overlayfs] [--hostname NAME]
#   (default)     the web GUI on port 80, and a ser2net per USB port;
#                 every port raw TCP
#   --esphome     also the ESPHome program, so ports can be put in ESPHome
#                 mode in the GUI. Build it first: tools/build-esphome.sh
#   --no-gui      without the web GUI: one ser2net, with four ports in
#                 /etc/ser2net.yaml to edit by hand
#   --ethernet    option A (PoE HAT): also turn off Wi-Fi
#   --overlayfs   make the root file system read-only (do this last; reboot needed)
#   --hostname    host name (default usb-gateway). Home Assistant takes the
#                 device name from the mDNS host name, and the ESPHome program
#                 is built with it, so build after setting it.
set -euo pipefail

ESPHOME=0
GUI=1
ETHERNET=0
OVERLAYFS=0
HOSTNAME_NEW=usb-gateway
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CONFIG_TXT=/boot/firmware/config.txt
MAX_SOCKETS=16  # as in gui/usb_port_gateway_gui.py

while [[ $# -gt 0 ]]; do
  case "$1" in
    --esphome) ESPHOME=1; shift ;;
    --no-gui) GUI=0; shift ;;
    --ethernet) ETHERNET=1; shift ;;
    --overlayfs) OVERLAYFS=1; shift ;;
    --hostname) HOSTNAME_NEW="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ $EUID -ne 0 ]]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

add_config_line() {
  grep -qxF "$1" "$CONFIG_TXT" || echo "$1" >> "$CONFIG_TXT"
}

if [[ $ESPHOME -eq 1 ]]; then
  # Check before changing anything else.
  BUILD="$REPO_DIR/esphome/.esphome/build/$HOSTNAME_NEW"
  PROGRAM="$BUILD/.pioenvs/$HOSTNAME_NEW/program"
  if [[ ! -x "$PROGRAM" || ! -f "$BUILD/usb-port-gateway.env" ]]; then
    echo "No ESPHome build for $HOSTNAME_NEW. Set the host name, then run" >&2
    echo "tools/build-esphome.sh as your normal user first." >&2
    exit 1
  fi
fi

echo "== Host name: $HOSTNAME_NEW"
if [[ "$(hostname)" != "$HOSTNAME_NEW" ]]; then
  raspi-config nonint do_hostname "$HOSTNAME_NEW"
fi

echo "== Radios"
add_config_line "dtoverlay=disable-bt"
systemctl disable --now hciuart.service bluetooth.service 2>/dev/null || true
if [[ $ETHERNET -eq 1 ]]; then
  add_config_line "dtoverlay=disable-wifi"
fi

echo "== Packages"
apt-get -o DPkg::Lock::Timeout=600 update
apt-get -o DPkg::Lock::Timeout=600 install -y avahi-daemon

echo "== Service user"
id usbgw &>/dev/null || useradd --system --no-create-home --user-group --groups dialout usbgw

echo "== udev: port names and raw mode on USB serial ports"
# The rules start this unit; it does nothing for sockets not in ESPHome mode.
install -m 0644 "$REPO_DIR/systemd/usb-port-gateway-replug@.service" /etc/systemd/system/
systemctl daemon-reload
install -d /opt/usb-port-gateway
install -m 0755 "$REPO_DIR/udev/serial-raw.py" /opt/usb-port-gateway/serial-raw
install -m 0644 "$REPO_DIR/udev/90-usb-port-gateway.rules" /etc/udev/rules.d/
udevadm control --reload
udevadm trigger --action=add --subsystem-match=tty
udevadm trigger --action=add --subsystem-match=usbmisc

echo "== ser2net"
apt-get -o DPkg::Lock::Timeout=600 install -y ser2net
# The GUI writes a ser2net config per raw or RFC 2217 socket and links the
# sockets in ESPHome mode here; the ESPHome program (same user) opens the links
# and keeps its preferences next to them.
install -d -o usbgw -g usbgw /var/lib/usb-port-gateway /var/lib/usb-port-gateway/esphome /var/lib/usb-port-gateway/ser2net
if [[ $GUI -eq 1 ]]; then
  # One ser2net per socket, in place of the packaged service. A unit only runs
  # while the GUI has a config for its socket (see the unit's condition).
  systemctl disable --now ser2net
  install -m 0644 "$REPO_DIR/systemd/usb-port-gateway-ser2net@.service" /etc/systemd/system/
  systemctl daemon-reload
  for n in $(seq "$MAX_SOCKETS"); do
    systemctl enable --quiet "usb-port-gateway-ser2net@$n"
    systemctl restart "usb-port-gateway-ser2net@$n"
  done
else
  # First run only: keep the packaged config and install the example.
  if [[ ! -f /etc/ser2net.yaml.orig ]]; then
    cp /etc/ser2net.yaml /etc/ser2net.yaml.orig 2>/dev/null || touch /etc/ser2net.yaml.orig
    cp "$REPO_DIR/ser2net/ser2net.yaml.example" /etc/ser2net.yaml
  fi
  systemctl enable ser2net
  systemctl restart ser2net || true
fi

echo "== USBTMC bridge"
# Starts only when a socket is in USBTMC mode (see the unit's condition).
install -m 0755 "$REPO_DIR/usbtmc/usbtmc_bridge.py" /opt/usb-port-gateway/
install -m 0644 "$REPO_DIR/systemd/usb-port-gateway-usbtmc.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable usb-port-gateway-usbtmc
systemctl restart usb-port-gateway-usbtmc

if [[ $ESPHOME -eq 1 ]]; then
  echo "== ESPHome program"
  # shellcheck source=/dev/null
  . "$BUILD/usb-port-gateway.env"  # MAC and NETWORK, written by tools/build-esphome.sh
  VERSION="$(sed -n 's/^#define ESPHOME_VERSION "\(.*\)"$/\1/p' "$BUILD/src/esphome/core/version.h")"
  install -d /opt/usb-port-gateway
  # install replaces the file, so a running program is not in the way.
  install -m 0755 "$PROGRAM" /opt/usb-port-gateway/program
  echo "$VERSION" > /opt/usb-port-gateway/esphome-version
  sed -e "s/@NAME@/$HOSTNAME_NEW/" -e "s/@MAC@/$(tr -d : <<< "$MAC")/" -e "s/@NETWORK@/$NETWORK/" -e "s/@VERSION@/$VERSION/" \
    "$REPO_DIR/avahi/usb-port-gateway.service" > /opt/usb-port-gateway/esphome-mdns.service
  chmod 0644 /opt/usb-port-gateway/esphome-version /opt/usb-port-gateway/esphome-mdns.service
  install -m 0644 "$REPO_DIR/systemd/usb-port-gateway-esphome.service" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable usb-port-gateway-esphome
  # Starts only when a socket is in ESPHome mode (see the unit's condition).
  systemctl restart usb-port-gateway-esphome
fi

if [[ $GUI -eq 1 ]]; then
  echo "== Web GUI"
  apt-get -o DPkg::Lock::Timeout=600 install -y python3-aiohttp
  install -d /opt/usb-port-gateway/gui
  install -m 0755 "$REPO_DIR/gui/usb_port_gateway_gui.py" /opt/usb-port-gateway/gui/
  install -m 0644 "$REPO_DIR/gui/mcp_server.py" /opt/usb-port-gateway/gui/
  # Pages, CSS, scripts and icons (in subfolders), replaced as a whole.
  rm -rf /opt/usb-port-gateway/gui/static
  cp -r "$REPO_DIR/gui/static" /opt/usb-port-gateway/gui/static
  chown -R root:root /opt/usb-port-gateway/gui/static
  find /opt/usb-port-gateway/gui/static -type d -exec chmod 0755 {} +
  find /opt/usb-port-gateway/gui/static -type f -exec chmod 0644 {} +
  # The GUI keeps its settings, account and password hash here.
  install -d -m 0700 -o usbgw -g usbgw /etc/usb-port-gateway
  # ...and may restart ser2net, the ESPHome program and the USBTMC bridge, nothing else.
  for unit in usb-port-gateway-esphome usb-port-gateway-usbtmc $(seq -f 'usb-port-gateway-ser2net@%g' "$MAX_SOCKETS"); do
    echo "usbgw ALL=(root) NOPASSWD: /usr/bin/systemctl restart $unit"
  done > /etc/sudoers.d/usb-port-gateway
  chmod 0440 /etc/sudoers.d/usb-port-gateway
  visudo -cf /etc/sudoers.d/usb-port-gateway
  install -m 0644 "$REPO_DIR/systemd/usb-port-gateway-gui.service" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable usb-port-gateway-gui
  systemctl restart usb-port-gateway-gui
  if grep -q password_hash /etc/usb-port-gateway/gui.json 2>/dev/null; then
    echo "Web GUI: http://$(hostname).local/"
  else
    echo "Web GUI: open http://$(hostname).local/ and create the user name and password there."
  fi
fi

if [[ $OVERLAYFS -eq 1 ]]; then
  echo "== Read-only root"
  raspi-config nonint enable_overlayfs
fi

echo "Done. Reboot to apply config.txt changes."
