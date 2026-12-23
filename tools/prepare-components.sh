#!/usr/bin/env bash
# Copies ESPHome's api, uart and serial_proxy components from the installed ESPHome
# into components/ and applies patches/host-uart-load-settings.patch, so on the
# host platform a serial proxy client can change baud rate, parity, stop bits
# and flow control, and sees which USB device is behind each port. esphome/usb-port-gateway.yaml loads them as
# external_components.
#
# Usage: tools/prepare-components.sh [path/to/python]
#   Default python: .venv/bin/python (the one ESPHome is installed in)
#
# Made against ESPHome 2026.11.0. Drop this once the fix is in ESPHome.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON="${1:-$REPO_DIR/.venv/bin/python}"
PATCH="$REPO_DIR/patches/host-uart-load-settings.patch"

SRC="$("$PYTHON" -c 'import esphome.components, os; print(os.path.dirname(esphome.components.__file__))')"
VERSION="$("$PYTHON" -c 'import esphome.const; print(esphome.const.__version__)')"
echo "ESPHome $VERSION components from $SRC"

rm -rf "$REPO_DIR/components"
mkdir -p "$REPO_DIR/components"
cp -R "$SRC/api" "$SRC/uart" "$SRC/serial_proxy" "$REPO_DIR/components/"
find "$REPO_DIR/components" -name __pycache__ -prune -exec rm -rf {} +

patch -d "$REPO_DIR/components" -p1 --forward < "$PATCH"
echo "Patched components ready in components/"
