#!/usr/bin/env python3
"""Web GUI for the USB port gateway.

A socket is a USB port that a device can be plugged into. Which ones there are
is detected (see detect_sockets) and saved, so numbers don't move when a hub
drops out. Each socket is in one mode:
  raw      ser2net, raw TCP on port 3000+N, fixed serial settings
  rfc2217  ser2net, RFC 2217 on port 3000+N, the settings are the start values
  esphome  ESPHome serial proxy, through the ESPHome API on port 6053
  usbtmc   USBTMC bridge, raw SCPI on TCP port 3000+N, for test instruments

- Status: what is plugged into each socket, its mode, port and clients.
- Ports: a tab per socket with its settings and a browser terminal. (The pages
  say port where this file says socket.)
  Saving the connection settings writes the config of the socket's own ser2net
  (raw and RFC 2217), the links in /var/lib/usb-port-gateway/esphome/ that the
  ESPHome program opens and the USBTMC bridge's config, then restarts whichever
  of them changed. Every socket has a ser2net of its own, because restarting a
  shared one disconnects all sockets, and its reload (SIGHUP) crashes ser2net
  4.6.4 when a changed port is in use.
  The terminal is one more client on the socket's port (not for ESPHome
  sockets). Its RTS, DTR and Bootloader buttons go through ser2net's admin
  interface, which only listens on this box.
- System: host name, addresses, Wi-Fi signal, uptime, service logs, and
  detecting the ports again after another hub is connected. Also the access
  level and key of the MCP server (mcp_server.py).

- Account: one user name and password, created in the browser on first
  start; the password can be changed on the Account page.

Needs python3-aiohttp. Forgot the password? Clear the account, and the next
visit asks for a new user name and password:
  sudo -u usbgw usb_port_gateway_gui.py --reset-account
"""

import argparse
import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import socket
import sys
import time
from pathlib import Path

from aiohttp import WSMsgType, web

import mcp_server

ROOT_PORT = "1-1"  # where the hub (or a single device) is, in kernel names
DEFAULT_SOCKETS = ["1-1.1", "1-1.2", "1-1.3", "1-1.4"]  # until a hub is found
MAX_SOCKETS = 16  # as many as esphome/usb-port-gateway.yaml and the units have
PORT_BASE = 3000  # socket N: TCP port 3000+N, except in ESPHome mode
ESPHOME_API_PORT = 6053
ADMIN_PORT_BASE = 3100  # socket N: its ser2net's admin interface, 127.0.0.1 only
SER2NET_MODES = ("raw", "rfc2217")  # each such socket has its own ser2net
MODES = SER2NET_MODES + ("esphome", "usbtmc")
SESSION_HOURS = 12

CONFIG_DIR = Path(os.environ.get("UPG_CONFIG_DIR", "/etc/usb-port-gateway"))
CONFIG_FILE = CONFIG_DIR / "gui.json"
# N.yaml is there while socket N is in raw or RFC 2217 mode (systemd/usb-port-gateway-ser2net@.service).
SER2NET_DIR = Path(os.environ.get("UPG_SER2NET_DIR", "/var/lib/usb-port-gateway/ser2net"))
SER2NET_UNIT = "usb-port-gateway-ser2net@{}"
# udev/90-usb-port-gateway.rules: tty-1-1.3 or usbtmc-1-1.3 for what is on USB port 1-1.3.
DEV_DIR = Path(os.environ.get("UPG_DEV_DIR", "/dev/usb-port-gateway"))
USB_DIR = Path(os.environ.get("UPG_USB_DIR", "/sys/bus/usb/devices"))
# The ESPHome program opens ESPHOME_DIR/portN (see esphome/usb-port-gateway.yaml).
ESPHOME_DIR = Path(os.environ.get("UPG_ESPHOME_DIR", "/var/lib/usb-port-gateway/esphome"))
ESPHOME_PROGRAM = Path(os.environ.get("UPG_ESPHOME_PROGRAM", "/opt/usb-port-gateway/program"))
ESPHOME_UNIT = "usb-port-gateway-esphome"
# Read by usbtmc/usbtmc_bridge.py; only there while a socket is in USBTMC mode.
USBTMC_CONFIG = Path(os.environ.get("UPG_USBTMC_CONFIG", "/var/lib/usb-port-gateway/usbtmc.json"))
USBTMC_UNIT = "usb-port-gateway-usbtmc"
STATIC_DIR = Path(__file__).resolve().parent / "static"

BAUD_RATES = (300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600)
DEFAULT_PORT = {"mode": "raw", "baud": 9600, "bits": 8, "parity": "n", "stop": 1, "flow": "none",
                "web_only": False}
MAX_CLIENTS = 4  # per socket; one more disconnects the oldest
# How the Terminal shows a socket: nothing here reaches the device's port.
DEFAULT_TERMINAL = {"input": "keys", "eol": "cr", "size": "fit", "hex": False}


# ---------------------------------------------------------------- sockets

def detect_sockets(port=ROOT_PORT):
    """The USB ports a device can be plugged into, in order: ["1-1.1", ...].

    Follows hubs behind hubs (a 7-port hub is often two 4-port ones), and
    leaves out ports with a network adapter, such as the Ethernet that is wired
    to the hub on the ETH/USB HUB HAT. Empty when nothing is connected.
    """
    dev = USB_DIR / port
    if not dev.exists():
        return [] if port == ROOT_PORT else [port]
    if read_attr(dev / "bDeviceClass") != "09":
        network = any(dev.glob("*:*/net/*")) and not any(dev.glob("*:*/tty*"))
        return [] if network else [port]
    children = int(read_attr(dev / "maxchild") or 0)
    return [p for i in range(1, children + 1) for p in detect_sockets(f"{port}.{i}")]


def use_sockets(cfg, found):
    """Number the sockets as found. Settings stay with their USB port."""
    old = cfg.get("sockets", DEFAULT_SOCKETS)
    ports = {p: cfg["ports"].get(str(n)) for n, p in enumerate(old, 1)}
    terminal = {p: cfg["terminal"].get(str(n)) for n, p in enumerate(old, 1)}
    cfg["sockets"] = found[:MAX_SOCKETS]
    cfg["ports"] = {str(n): ports.get(p) for n, p in enumerate(cfg["sockets"], 1)}
    cfg["terminal"] = {str(n): terminal.get(p) for n, p in enumerate(cfg["sockets"], 1)}
    fill_defaults(cfg)


def sockets(cfg):
    return range(1, len(cfg.get("sockets", DEFAULT_SOCKETS)) + 1)


def usb_port(cfg, n):
    return cfg.get("sockets", DEFAULT_SOCKETS)[n - 1]


def fill_defaults(cfg):
    for key, defaults in (("ports", DEFAULT_PORT), ("terminal", DEFAULT_TERMINAL)):
        old = cfg.get(key) or {}
        cfg[key] = {str(n): {k: (old.get(str(n)) or {}).get(k, v) for k, v in defaults.items()}
                    for n in sockets(cfg)}


# ---------------------------------------------------------------- config

def load_config():
    try:
        cfg = json.loads(CONFIG_FILE.read_text())
    except FileNotFoundError:
        cfg = {}
    cfg.setdefault("secret", secrets.token_hex(32))
    # Older configs had a password but no user name.
    if cfg.get("password_hash") and not cfg.get("username"):
        cfg["username"] = "admin"
    fill_defaults(cfg)
    return cfg


def save_config(cfg):
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    tmp = CONFIG_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=2))
    os.chmod(tmp, 0o600)
    tmp.replace(CONFIG_FILE)


def hash_password(password):
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return "scrypt$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()


def check_password(password, stored):
    try:
        _, salt, h = stored.split("$")
        calc = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), n=2**14, r=8, p=1)
        return hmac.compare_digest(calc, base64.b64decode(h))
    except Exception:
        return False


def esphome_installed():
    return ESPHOME_PROGRAM.exists()


def validate_port(p):
    out = {}
    out["mode"] = str(p.get("mode", "raw"))
    if out["mode"] not in MODES:
        raise ValueError("unknown mode")
    if out["mode"] == "esphome" and not esphome_installed():
        raise ValueError("ESPHome mode needs the ESPHome program (setup/install.sh --esphome)")
    out["baud"] = int(p["baud"])
    if out["baud"] not in BAUD_RATES:
        raise ValueError("unsupported baud rate")
    out["bits"] = int(p["bits"])
    if out["bits"] not in (5, 6, 7, 8):
        raise ValueError("data bits must be 5-8")
    out["parity"] = str(p["parity"]).lower()
    if out["parity"] not in ("n", "e", "o"):
        raise ValueError("parity must be n, e or o")
    out["stop"] = int(p["stop"])
    if out["stop"] not in (1, 2):
        raise ValueError("stop bits must be 1 or 2")
    out["flow"] = str(p.get("flow", "none"))
    if out["flow"] not in ("none", "rtscts"):
        raise ValueError("flow control must be none or rtscts")
    out["web_only"] = p.get("web_only", False)
    if not isinstance(out["web_only"], bool):
        raise ValueError("web terminal only must be true or false")
    return out


def validate_terminal(t):
    out = {k: t[k] for k in DEFAULT_TERMINAL}
    if (out["input"] not in ("keys", "lines") or out["eol"] not in ("cr", "lf", "crlf", "none")
            or out["size"] not in ("fit", "80x24") or not isinstance(out["hex"], bool)):
        raise ValueError("unknown terminal setting")
    return out


def render_ser2net(cfg, n):
    p = cfg["ports"][str(n)]
    # Web terminal only: listen on this box alone, where the GUI connects from.
    accepter = f"tcp,127.0.0.1,{PORT_BASE + n}" if p["web_only"] else f"tcp,{PORT_BASE + n}"
    if p["mode"] == "rfc2217":
        accepter = "telnet(rfc2217)," + accepter
    settings = f"{p['baud']}{p['parity']}{p['bits']}{p['stop']},local"
    if p["flow"] == "rtscts":
        settings += ",rtscts"
    return "\n".join([
        "%YAML 1.1",
        "---",
        f"# Port {n}. Written by the USB port gateway web GUI, which overwrites",
        "# changes made here by hand.",
        "",
        "# The GUI's terminal sets DTR and RTS through this.",
        "admin:",
        f"  accepter: tcp,127.0.0.1,{ADMIN_PORT_BASE + n}",
        "",
        f"connection: &socket{n}",
        f"  accepter: {accepter}",
        f"  options: {{kickolduser: true, max-connections: {MAX_CLIENTS}}}",
        f"  connector: serialdev,{DEV_DIR}/tty-{usb_port(cfg, n)},{settings}",
        "",
    ])


def sync_esphome_links(cfg):
    """Link ESPHOME_DIR/portN to the socket's device for ESPHome sockets only.

    Returns True when a link was added or removed (the program then needs a
    restart to open or let go of the port).
    """
    want = {f"port{n}": f"{DEV_DIR}/tty-{usb_port(cfg, n)}" for n in sockets(cfg)
            if cfg["ports"][str(n)]["mode"] == "esphome"}
    if not ESPHOME_DIR.is_dir():
        if not want:
            return False
        ESPHOME_DIR.mkdir(parents=True)
    changed = False
    for link in ESPHOME_DIR.glob("port*"):
        if not link.is_symlink() or os.readlink(link) != want.get(link.name):
            link.unlink()
            changed = True
    for name, target in want.items():
        link = ESPHOME_DIR / name
        if not link.is_symlink():
            link.symlink_to(target)
            changed = True
    return changed


def write_usbtmc(cfg):
    """Write the USBTMC bridge's config, or remove it when no socket needs it.

    Returns True when it changed.
    """
    config = {str(n): {"device": f"{DEV_DIR}/usbtmc-{usb_port(cfg, n)}",
                       "max_clients": MAX_CLIENTS}
              for n in sockets(cfg) if cfg["ports"][str(n)]["mode"] == "usbtmc"}
    if not config:
        if not USBTMC_CONFIG.exists():
            return False
        USBTMC_CONFIG.unlink()
        return True
    text = json.dumps({"sockets": config}, indent=2)
    if read_attr(USBTMC_CONFIG) == text:
        return False
    USBTMC_CONFIG.write_text(text + "\n")
    return True


# ---------------------------------------------------------------- status

def read_attr(path):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return None


def device_info(port):
    link = DEV_DIR / f"tty-{port}"
    usbtmc = not link.exists()
    if usbtmc:
        link = DEV_DIR / f"usbtmc-{port}"
        if not link.exists():
            return None
    tty = link.resolve().name
    info = {"tty": tty, "usbtmc": usbtmc}
    dev = Path(f"/sys/class/{'usbmisc' if usbtmc else 'tty'}/{tty}/device")
    if dev.exists():
        drv = dev / "driver"
        if drv.exists():
            info["driver"] = drv.resolve().name
        # ttyACM and usbtmc: device is the USB interface; ttyUSB: one level deeper
        # (usb-serial port). Walk up to the USB device itself.
        usb = dev.resolve()
        while usb != usb.parent and not (usb / "idVendor").exists():
            usb = usb.parent
        for attr in ("manufacturer", "product", "serial", "idVendor", "idProduct", "speed"):
            v = read_attr(usb / attr)
            if v:
                info[attr] = v
    by_id = Path("/dev/serial/by-id")
    if by_id.exists():
        for e in by_id.iterdir():
            if e.resolve().name == tty:
                info["by_id"] = e.name
                break
    return info


def _parse_addr(hexaddr):
    addr, port = hexaddr.split(":")
    raw = bytes.fromhex(addr)
    if len(raw) == 4:
        ip = ipaddress.IPv4Address(raw[::-1])
    else:
        words = b"".join(raw[i:i + 4][::-1] for i in range(0, 16, 4))
        ip = ipaddress.IPv6Address(words)
        if ip.ipv4_mapped:
            ip = ip.ipv4_mapped
    return str(ip), int(port, 16)


def tcp_clients(cfg):
    """Established connections to our ports: {local_port: [remote_ip, ...]}."""
    wanted = {PORT_BASE + n for n in sockets(cfg)} | {ESPHOME_API_PORT}
    out = {}
    for f in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            rows = Path(f).read_text().splitlines()[1:]
        except OSError:
            continue
        for row in rows:
            cols = row.split()
            if len(cols) < 4 or cols[3] != "01":
                continue
            lip, lport = _parse_addr(cols[1])
            rip, rport = _parse_addr(cols[2])
            if lport in wanted:
                out.setdefault(lport, []).append({"ip": rip, "port": rport})
    return out


async def run(*cmd, timeout=10):
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
    except OSError as e:
        return 127, str(e)
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), timeout)
    except asyncio.TimeoutError:
        proc.kill()
        return 124, "timeout"
    return proc.returncode, out.decode(errors="replace").strip()


async def system_info(cfg):
    info = {"hostname": socket.gethostname()}
    rc, out = await run("hostname", "-I")
    info["addresses"] = out.split() if rc == 0 else []
    up = read_attr("/proc/uptime")
    info["uptime_s"] = int(float(up.split()[0])) if up else None
    info["load"] = (read_attr("/proc/loadavg") or "").split()[:3]
    mem = {}
    for line in (read_attr("/proc/meminfo") or "").splitlines():
        k, v = line.split(":", 1)
        mem[k] = int(v.split()[0])
    if mem:
        info["mem_mb"] = {"total": mem.get("MemTotal", 0) // 1024,
                          "available": mem.get("MemAvailable", 0) // 1024}
    t = read_attr("/sys/class/thermal/thermal_zone0/temp")
    info["cpu_temp_c"] = round(int(t) / 1000, 1) if t else None
    wl = (read_attr("/proc/net/wireless") or "").splitlines()[2:]
    if wl:
        cols = wl[0].split()
        info["wifi"] = {"iface": cols[0].rstrip(":"), "quality": cols[2].rstrip("."),
                        "signal_dbm": cols[3].rstrip(".")}
    model = read_attr("/proc/device-tree/model")
    info["model"] = model.replace("\x00", "") if model else None
    rc, out = await run("/usr/sbin/ser2net", "-v")
    # "/usr/sbin/ser2net version 4.6.4" -> "4.6.4"
    info["ser2net_version"] = out.splitlines()[0].split()[-1] if out and "version" in out else None
    # One ser2net per raw or RFC 2217 socket; report the worst state.
    units = [SER2NET_UNIT.format(n) for n in sockets(cfg) if cfg["ports"][str(n)]["mode"] in SER2NET_MODES]
    info["ser2net_state"] = "inactive"
    if units:
        rc, out = await run("systemctl", "is-active", *units)
        info["ser2net_state"] = next((x for x in out.split() if x != "active"), "active")
    info["sockets"] = cfg.get("sockets", [])
    rc, out = await run("systemctl", "is-active", USBTMC_UNIT)
    info["usbtmc_state"] = out
    info["esphome_installed"] = esphome_installed()
    if info["esphome_installed"]:
        rc, out = await run("systemctl", "is-active", ESPHOME_UNIT)
        info["esphome_state"] = out
        info["esphome_version"] = read_attr(ESPHOME_PROGRAM.with_name("esphome-version"))
    return info


# ---------------------------------------------------------------- auth

def make_session(cfg):
    exp = str(int(time.time()) + SESSION_HOURS * 3600)
    sig = hmac.new(cfg["secret"].encode(), exp.encode(), hashlib.sha256).hexdigest()
    return f"{exp}.{sig}"


def valid_session(cfg, token):
    try:
        exp, sig = token.split(".")
        good = hmac.new(cfg["secret"].encode(), exp.encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig, good) and int(exp) > time.time()
    except Exception:
        return False


PUBLIC = {"/login", "/api/login", "/api/auth-state", "/api/setup",
          mcp_server.PATH}  # MCP clients send a key instead
MIN_PASSWORD = 8
USERNAME_MAX = 64


def has_account(cfg):
    return bool(cfg.get("username") and cfg.get("password_hash"))


def set_session_cookie(resp, cfg):
    resp.set_cookie("upg_session", make_session(cfg), httponly=True, samesite="Strict",
                    max_age=SESSION_HOURS * 3600)


def redirect(location):
    return web.Response(status=302, headers={"Location": location})


@web.middleware
async def auth_mw(request, handler):
    cfg = request.app["cfg"]
    # /static only holds the page assets (CSS, scripts, icons), which the sign-in page needs.
    if (request.path in PUBLIC or request.path.startswith("/static/")
            or valid_session(cfg, request.cookies.get("upg_session", ""))):
        return await handler(request)
    if request.path.startswith("/.well-known/"):
        raise web.HTTPNotFound()  # MCP clients look here for another way to sign in
    if request.path.startswith("/api/") or request.path.startswith("/ws/"):
        raise web.HTTPUnauthorized(text="login required")
    return redirect("/login")


async def login_page(request):
    return web.FileResponse(STATIC_DIR / "login.html")


async def read_json(request):
    try:
        data = await request.json()
    except Exception:
        raise web.HTTPBadRequest(text="expected JSON")
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text="expected a JSON object")
    return data


async def verify_password(password, stored):
    # scrypt is slow on a Pi Zero; run it off the event loop.
    return await asyncio.get_running_loop().run_in_executor(None, check_password, password, stored)


async def make_hash(password):
    return await asyncio.get_running_loop().run_in_executor(None, hash_password, password)


async def api_auth_state(request):
    return web.json_response({"setup": not has_account(request.app["cfg"])})


async def api_setup(request):
    """First start: create the account. Refused once an account exists."""
    cfg = request.app["cfg"]
    data = await read_json(request)
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    if not username or len(username) > USERNAME_MAX:
        return web.json_response({"ok": False, "error": "Enter a user name."}, status=400)
    if len(password) < MIN_PASSWORD:
        return web.json_response(
            {"ok": False, "error": f"The password needs at least {MIN_PASSWORD} characters."}, status=400)
    async with request.app["account_lock"]:
        if has_account(cfg):
            return web.json_response({"ok": False, "error": "The account already exists. Sign in instead."},
                                     status=409)
        cfg["username"] = username
        cfg["password_hash"] = await make_hash(password)
        cfg["secret"] = secrets.token_hex(32)
        save_config(cfg)
    resp = web.json_response({"ok": True})
    set_session_cookie(resp, cfg)
    return resp


async def api_login(request):
    cfg = request.app["cfg"]
    data = await read_json(request)
    if not has_account(cfg):
        return web.json_response({"ok": False, "error": "No account yet. Reload the page to create one."},
                                 status=409)
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    ok = await verify_password(password, cfg["password_hash"])
    ok = ok and hmac.compare_digest(username.encode(), cfg["username"].encode())
    if not ok:
        await asyncio.sleep(1)
        return web.json_response({"ok": False, "error": "Wrong user name or password."}, status=401)
    resp = web.json_response({"ok": True})
    set_session_cookie(resp, cfg)
    return resp


async def api_me(request):
    return web.json_response({"username": request.app["cfg"].get("username", "")})


async def api_password(request):
    cfg = request.app["cfg"]
    data = await read_json(request)
    current = str(data.get("current", ""))
    new = str(data.get("new", ""))
    if len(new) < MIN_PASSWORD:
        return web.json_response(
            {"ok": False, "error": f"The new password needs at least {MIN_PASSWORD} characters."}, status=400)
    async with request.app["account_lock"]:
        if not await verify_password(current, cfg["password_hash"]):
            await asyncio.sleep(1)
            return web.json_response({"ok": False, "error": "The current password is wrong."}, status=403)
        cfg["password_hash"] = await make_hash(new)
        cfg["secret"] = secrets.token_hex(32)  # signs out every other session
        save_config(cfg)
    resp = web.json_response({"ok": True})
    set_session_cookie(resp, cfg)  # but keep this one
    return resp


async def api_logout(request):
    resp = redirect("/login")
    resp.del_cookie("upg_session")
    return resp


# ---------------------------------------------------------------- API

async def index(request):
    return web.FileResponse(STATIC_DIR / "index.html")


def socket_status(cfg):
    clients = tcp_clients(cfg)
    result = []
    for n in sockets(cfg):
        settings = cfg["ports"][str(n)]
        esphome = settings["mode"] == "esphome"
        port = ESPHOME_API_PORT if esphome else PORT_BASE + n
        result.append({
            "socket": n,
            "port": port,
            "usb_port": usb_port(cfg, n),
            "device": device_info(usb_port(cfg, n)),
            "settings": settings,
            "terminal": cfg["terminal"][str(n)],
            # ESPHome: the API clients of the whole program, not of this socket.
            "clients": clients.get(port, []),
        })
    return result


async def api_status(request):
    return web.json_response({"sockets": socket_status(request.app["cfg"]), "baud_rates": BAUD_RATES,
                              "esphome_installed": esphome_installed(),
                              # Set when a hub with other ports is connected.
                              "new_ports": request.app["hub"]["new_ports"]})


async def api_system(request):
    return web.json_response(await system_info(request.app["cfg"]))


LOG_UNITS = {"ser2net": SER2NET_UNIT.format("*"), "esphome": ESPHOME_UNIT, "usbtmc": USBTMC_UNIT}


async def read_log(name):
    return await run("journalctl", "-u", LOG_UNITS[name], "-n", "100", "--no-pager", "-o", "short-iso")


async def api_log(request):
    name = request.query.get("unit", "ser2net")
    if name not in LOG_UNITS:
        raise web.HTTPBadRequest(text="unknown log")
    rc, out = await read_log(name)
    return web.json_response({"ok": rc == 0, "log": out})


async def restart(unit):
    return await run("sudo", "-n", "/usr/bin/systemctl", "restart", unit, timeout=60)


async def apply_settings(cfg):
    """Write what the services read, and restart the ones that got something new.

    Returns what was restarted; raises RuntimeError with a message for the user.
    """
    restarted = []

    async def restart_unit(unit, name):
        rc, out = await restart(unit)
        if rc != 0:
            raise RuntimeError(f"Saved, but restarting {name} failed: {out}")
        restarted.append(name)

    try:
        # The USBTMC bridge before ser2net: it waits for a port that ser2net
        # still has, but ser2net doesn't wait for one that the bridge has.
        if write_usbtmc(cfg):
            await restart_unit(USBTMC_UNIT, "the USBTMC bridge")
        # ser2net before ESPHome: a socket moving to ESPHome must be let go before ESPHome opens it.
        for n in write_ser2net(cfg):
            await restart_unit(SER2NET_UNIT.format(n), f"port {n}")
        if sync_esphome_links(cfg) and esphome_installed():
            await restart_unit(ESPHOME_UNIT, "ESPHome")
    except OSError as e:
        raise RuntimeError(f"Could not write the settings: {e}")
    return restarted


async def save_and_apply(cfg):
    try:
        save_config(cfg)
        return web.json_response({"ok": True, "restarted": await apply_settings(cfg)})
    except (OSError, RuntimeError) as e:
        return web.json_response({"ok": False, "error": str(e)}, status=500)


async def api_settings(request):
    """Connection settings of one or more sockets; the others keep theirs."""
    cfg = request.app["cfg"]
    try:
        new = {n: validate_port(p) for n, p in (await read_json(request))["ports"].items()}
        if not new.keys() <= cfg["ports"].keys():
            raise ValueError("no such port")
    except (KeyError, ValueError, TypeError, AttributeError) as e:
        return web.json_response({"ok": False, "error": f"Invalid settings: {e}"}, status=400)
    async with request.app["settings_lock"]:
        cfg["ports"].update(new)
        return await save_and_apply(cfg)


async def api_terminal(request):
    """How the terminal shows one socket. Nothing is restarted."""
    cfg = request.app["cfg"]
    n = request.match_info["n"]
    if n not in cfg["terminal"]:
        raise web.HTTPNotFound()
    try:
        cfg["terminal"][n] = validate_terminal(await read_json(request))
    except (KeyError, ValueError, TypeError) as e:
        return web.json_response({"ok": False, "error": f"Invalid settings: {e}"}, status=400)
    async with request.app["settings_lock"]:
        save_config(cfg)
    return web.json_response({"ok": True})


async def api_detect(request):
    """Use the ports that are connected now."""
    cfg = request.app["cfg"]
    found = detect_sockets()
    await asyncio.sleep(2)  # a hub that was just plugged in shows up bit by bit
    if not found or detect_sockets() != found:
        error = "The USB ports are still changing. Try again." if found else "No USB hub or device found."
        return web.json_response({"ok": False, "error": error}, status=409)
    async with request.app["settings_lock"]:
        use_sockets(cfg, found)
        request.app["hub"]["new_ports"] = 0
        return await save_and_apply(cfg)


IAC, DONT, DO, WONT, WILL, SB, SE = 255, 254, 253, 252, 251, 250, 240
TELNET_OK = {0, 3}  # BINARY and SUPPRESS-GO-AHEAD; everything else (COM-PORT too) is refused


class Telnet:
    """Just enough telnet to be a plain client on an RFC 2217 port.

    Refuses the COM-PORT option, so ser2net keeps the socket's start settings.
    """

    def __init__(self):
        self.state = None
        self.answered = set()

    def feed(self, data):
        """Returns (payload, reply)."""
        out, reply = bytearray(), bytearray()
        for b in data:
            st = self.state
            if st is None:
                if b == IAC:
                    self.state = "iac"
                else:
                    out.append(b)
            elif st == "iac":
                if b == IAC:
                    out.append(IAC)
                    self.state = None
                elif b in (DO, DONT, WILL, WONT):
                    self.state = b
                elif b == SB:
                    self.state = "sb"
                else:
                    self.state = None
            elif st in (DO, DONT, WILL, WONT):
                if st in (DO, WILL) and (st, b) not in self.answered:
                    self.answered.add((st, b))
                    if st == DO:
                        reply += bytes((IAC, WILL if b in TELNET_OK else WONT, b))
                    else:
                        reply += bytes((IAC, DO if b in TELNET_OK else DONT, b))
                self.state = None
            elif st == "sb":
                if b == IAC:
                    self.state = "sb_iac"
            elif st == "sb_iac":
                self.state = None if b == SE else "sb"
        return bytes(out), bytes(reply)

    @staticmethod
    def escape(data):
        return data.replace(b"\xff", b"\xff\xff")


class LineError(Exception):
    pass


async def set_lines(n, steps):
    """Set DTR/RTS on a socket that has a client, through ser2net's admin interface.

    steps: [(controls, seconds to wait afterwards), ...], all on one connection.
    """
    async def until_prompt():
        return (await asyncio.wait_for(reader.readuntil(b"-> "), 3)).decode(errors="replace")

    writer = None
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection("127.0.0.1", ADMIN_PORT_BASE + n), 3)
        await until_prompt()
        for controls, wait in steps:
            writer.write(f"setportcontrol socket{n} {controls}\r\n".encode())
            answer = await until_prompt()
            for line in answer.splitlines():
                if line.lower().startswith("error"):
                    raise LineError(line.split(":", 1)[-1].strip())
            if wait:
                await asyncio.sleep(wait)
    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError) as e:
        raise LineError(f"ser2net doesn't answer ({e or type(e).__name__})")
    finally:
        if writer:
            writer.close()


# The usual auto-reset circuit on ESP32 and ESP8266 boards: RTS alone holds the
# chip in reset, DTR alone pulls the boot pin low. Same steps as esptool.
BOOTLOADER = [("DTRLO RTSHI", 0.1), ("DTRHI RTSLO", 0.05), ("DTRLO", 0)]


async def terminal_command(n, settings, text):
    """A text message from the terminal page. Returns the answer to send back."""
    try:
        msg = json.loads(text)
        command = msg["command"]
        on = bool(msg.get("on"))
    except (ValueError, KeyError, TypeError, AttributeError):
        raise LineError("unknown command")
    if command not in ("dtr", "rts", "bootloader"):
        raise LineError("unknown command")
    if settings["mode"] == "usbtmc":
        raise LineError("USBTMC instruments have no RTS and DTR")
    if command != "dtr" and settings["flow"] == "rtscts":
        raise LineError("RTS is used for flow control on this port")
    if command == "bootloader":
        await set_lines(n, BOOTLOADER)
        return {"command": command, "lines": {"dtr": False, "rts": False}}
    await set_lines(n, [(command.upper() + ("HI" if on else "LO"), 0)])
    return {"command": command, "lines": {command: on}}


async def open_port(port):
    """Connect to a socket's port. It needs a moment after new settings."""
    for wait in (0.3, 0.5, 1, 2, 0):
        try:
            return await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), 5)
        except ConnectionRefusedError:
            if not wait:
                raise
            await asyncio.sleep(wait)


async def ws_terminal(request):
    """Bridge a browser WebSocket to the socket's TCP port on this box."""
    n = int(request.match_info["n"])
    settings = request.app["cfg"]["ports"].get(str(n))
    if not settings:
        raise web.HTTPNotFound()
    mode = settings["mode"]
    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)
    if mode == "esphome":
        await ws.send_str(json.dumps({"error": f"Port {n} is in ESPHome mode; use it from Home Assistant"}))
        await ws.close()
        return ws
    port = PORT_BASE + n
    try:
        reader, writer = await open_port(port)
    except (OSError, asyncio.TimeoutError) as e:
        await ws.send_str(json.dumps({"error": f"Could not connect to port {port}: {e}"}))
        await ws.close()
        return ws
    telnet = Telnet() if mode == "rfc2217" else None

    async def tcp_to_ws():
        while True:
            data = await reader.read(4096)
            if not data:
                break
            if telnet:
                data, reply = telnet.feed(data)
                if reply:
                    writer.write(reply)
                if not data:
                    continue
            await ws.send_bytes(data)
        await ws.close()

    pump = asyncio.create_task(tcp_to_ws())
    try:
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                data = msg.data
            elif msg.type == WSMsgType.TEXT:
                try:
                    await ws.send_str(json.dumps(await terminal_command(n, settings, msg.data)))
                except LineError as e:
                    await ws.send_str(json.dumps({"error": str(e)}))
                continue
            else:
                break
            writer.write(Telnet.escape(data) if telnet else data)
            await writer.drain()
    finally:
        pump.cancel()
        writer.close()
    return ws


# ---------------------------------------------------------------- main

async def no_cache(request, response):
    # Pages and assets change on every update; make browsers revalidate them
    # (cheap: FileResponse answers with 304 when nothing changed).
    response.headers.setdefault("Cache-Control", "no-cache")


def write_ser2net(cfg):
    """Returns the sockets whose file changed, came or went."""
    want = {n: render_ser2net(cfg, n) for n in sockets(cfg) if cfg["ports"][str(n)]["mode"] in SER2NET_MODES}
    SER2NET_DIR.mkdir(parents=True, exist_ok=True)
    changed = []
    for n in range(1, MAX_SOCKETS + 1):
        path = SER2NET_DIR / f"{n}.yaml"
        if n not in want:
            if path.exists():
                path.unlink()
                changed.append(n)
        elif read_attr(path) != want[n].strip():
            path.write_text(want[n])
            changed.append(n)
    return changed


async def sync_on_start(app):
    # The GUI's settings are the source: after an update (or a wiped /var/lib)
    # bring the services in line with them.
    if "sockets" not in app["cfg"] and (found := detect_sockets()):
        use_sockets(app["cfg"], found)
        save_config(app["cfg"])
    try:
        await apply_settings(app["cfg"])
    except RuntimeError as e:
        print(e, file=sys.stderr)


async def watch_ports(app, interval=5, settle=6):
    """Notice a hub with ports that have no socket yet.

    Wait until it has looked the same for a while: when a hub drops out and
    comes back, its devices return one by one. Ports that are gone don't count,
    so that a dropout or an unplugged hub never changes any numbers.
    """
    last, same = None, 0
    while True:
        await asyncio.sleep(interval)
        try:
            found = detect_sockets()
        except (OSError, ValueError):
            continue
        same = same + 1 if found == last else 0
        last = found
        if same < settle:
            continue
        cfg = app["cfg"]
        if "sockets" not in cfg and found:
            async with app["settings_lock"]:
                use_sockets(cfg, found)
                await save_and_apply(cfg)
        new = set(found) - set(cfg.get("sockets", found))
        app["hub"]["new_ports"] = min(len(found), MAX_SOCKETS) if new and len(cfg["sockets"]) < MAX_SOCKETS else 0


async def background(app):
    task = asyncio.create_task(watch_ports(app))
    yield
    task.cancel()


def make_app():
    app = web.Application(middlewares=[auth_mw])
    app["cfg"] = load_config()
    app["account_lock"] = asyncio.Lock()
    app["settings_lock"] = asyncio.Lock()
    app.on_response_prepare.append(no_cache)
    app["hub"] = {"new_ports": 0}
    app.on_startup.append(sync_on_start)
    app.cleanup_ctx.append(background)
    save_config(app["cfg"])  # keep the generated secret across restarts
    app.router.add_get("/", index)
    app.router.add_get("/login", login_page)
    app.router.add_get("/api/auth-state", api_auth_state)
    app.router.add_post("/api/setup", api_setup)
    app.router.add_post("/api/login", api_login)
    app.router.add_get("/api/me", api_me)
    app.router.add_post("/api/password", api_password)
    app.router.add_get("/logout", api_logout)
    app.router.add_get("/api/status", api_status)
    app.router.add_get("/api/system", api_system)
    app.router.add_get("/api/log", api_log)
    app.router.add_post("/api/settings", api_settings)
    app.router.add_post("/api/terminal/{n}", api_terminal)
    app.router.add_post("/api/detect", api_detect)
    app.router.add_get(r"/ws/terminal/{n:\d+}", ws_terminal)
    mcp_server.setup(app, sys.modules[__name__])
    app.router.add_static("/static", STATIC_DIR)
    return app


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=80)
    ap.add_argument("--reset-account", action="store_true",
                    help="remove the user name and password; the next visit creates a new account")
    args = ap.parse_args()

    if args.reset_account:
        cfg = load_config()
        cfg.pop("username", None)
        cfg.pop("password_hash", None)
        cfg.pop("mcp", None)  # off, and its key no longer works
        cfg["secret"] = secrets.token_hex(32)  # sign out existing sessions
        save_config(cfg)
        print("Account removed. Restart the GUI (systemctl restart usb-port-gateway-gui), "
              "then open it in a browser to create a new one.")
        return

    web.run_app(make_app(), host=args.host, port=args.port, access_log=None)


if __name__ == "__main__":
    main()
