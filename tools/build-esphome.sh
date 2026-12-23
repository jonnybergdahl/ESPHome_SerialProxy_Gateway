#!/usr/bin/env bash
# Builds the ESPHome program on the gateway itself. The host platform makes a
# native program for the machine it is built on, and the box's name and MAC
# are compiled in, so build it on the box it runs on.
#
# Usage, as your normal user (not root), in the repo on the gateway:
#   tools/build-esphome.sh
#   sudo setup/install.sh --esphome --hostname "$(hostname)"
#
# On a Pi Zero W the first run takes about 20 min to install ESPHome into
# ~/esphome-venv (piwheels has every package ready-built) and 11 min to
# compile, on a Zero 2 W about 8 min in all; later builds are quicker.
set -euo pipefail

ESPHOME_VERSION=2026.11.0  # patches/host-uart-load-settings.patch is made against it
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VENV="${VENV:-$HOME/esphome-venv}"
NAME="$(hostname)"
IFACE="$(ip route show default 2>/dev/null | awk '{print $5; exit}')"
IFACE="${IFACE:-wlan0}"
MAC="$(cat "/sys/class/net/$IFACE/address")"
case "$IFACE" in wl*) NETWORK=wifi ;; *) NETWORK=ethernet ;; esac

if [[ $EUID -eq 0 ]]; then
  echo "Run as your normal user, not root." >&2
  exit 1
fi

if ! "$VENV/bin/esphome" version 2>/dev/null | grep -qF "$ESPHOME_VERSION"; then
  echo "== Installing ESPHome $ESPHOME_VERSION into $VENV"
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install --prefer-binary "esphome==$ESPHOME_VERSION" ninja
fi

echo "== Patched components"
"$REPO_DIR/tools/prepare-components.sh" "$VENV/bin/python"

echo "== Compiling for $NAME ($IFACE, $MAC)"
cd "$REPO_DIR/esphome"
PATH="$VENV/bin:$PATH" esphome -s name "$NAME" -s mac "$MAC" compile usb-port-gateway.yaml

# What setup/install.sh needs for the mDNS record; it must match the build.
BUILD="$REPO_DIR/esphome/.esphome/build/$NAME"
printf 'MAC=%s\nNETWORK=%s\n' "$MAC" "$NETWORK" > "$BUILD/usb-port-gateway.env"
echo "Built $BUILD/.pioenvs/$NAME/program"
echo "Install it with: sudo setup/install.sh --esphome --hostname $NAME"
