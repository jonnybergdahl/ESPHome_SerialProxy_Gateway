#!/usr/bin/env python3
"""Web GUI for the serial gateway.

Each HAT socket is in one mode:
  raw      ser2net, raw TCP on port 300N, fixed serial settings
  rfc2217  ser2net, RFC 2217 on port 300N, the settings are the start values
  esphome  ESPHome serial proxy, through the ESPHome API on port 6053
  usbtmc   USBTMC bridge, raw SCPI on TCP port 300N, for test instruments

- Status: what is plugged into each HAT socket, its mode, port and clients.
- Settings: mode, serial settings, max clients and whether only the web terminal
  may use the port (raw and RFC 2217), per socket. Saving writes
  /etc/ser2net.yaml (raw and RFC 2217 sockets only) and the links in
  /var/lib/serial-gateway/esphome/ that the ESPHome program opens (ESPHome
  sockets only) and the USBTMC bridge's config (USBTMC sockets only), then
  restarts whichever of them changed.
- Terminal: a browser terminal on any socket but an ESPHome one (one more
  client on its port, see max-connections). Its RTS, DTR and Bootloader buttons go
  through ser2net's admin interface, which only listens on this box.
- System: host name, addresses, Wi-Fi signal, uptime, service logs.

- Account: one user name and password, created in the browser on first
  start; the password can be changed on the Account page.

Needs python3-aiohttp. Forgot the password? Clear the account, and the next
visit asks for a new user name and password:
  sudo -u serialgw serial_gateway_gui.py --reset-account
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

SOCKETS = (1, 2, 3, 4)
PORT_BASE = 3000  # socket N: TCP port 300N, except in ESPHome mode
ESPHOME_API_PORT = 6053
SER2NET_ADMIN_PORT = 3000  # 127.0.0.1 only
MODES = ("raw", "rfc2217", "esphome", "usbtmc")
SESSION_HOURS = 12

CONFIG_DIR = Path(os.environ.get("SG_CONFIG_DIR", "/etc/serial-gateway"))
CONFIG_FILE = CONFIG_DIR / "gui.json"
SER2NET_YAML = Path(os.environ.get("SG_SER2NET_YAML", "/etc/ser2net.yaml"))
DEV_DIR = Path(os.environ.get("SG_DEV_DIR", "/dev/serial-gateway"))
# The ESPHome program opens ESPHOME_DIR/portN (see esphome/serial-gateway.yaml).
ESPHOME_DIR = Path(os.environ.get("SG_ESPHOME_DIR", "/var/lib/serial-gateway/esphome"))
ESPHOME_PROGRAM = Path(os.environ.get("SG_ESPHOME_PROGRAM", "/opt/serial-gateway/program"))
ESPHOME_UNIT = "serial-gateway"
# Read by usbtmc/usbtmc_bridge.py; only there while a socket is in USBTMC mode.
USBTMC_CONFIG = Path(os.environ.get("SG_USBTMC_CONFIG", "/var/lib/serial-gateway/usbtmc.json"))
USBTMC_UNIT = "serial-gateway-usbtmc"
STATIC_DIR = Path(__file__).resolve().parent / "static"

BAUD_RATES = (300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600)
DEFAULT_PORT = {"mode": "raw", "baud": 9600, "bits": 8, "parity": "n", "stop": 1, "flow": "none",
                "max_clients": 4, "web_only": False}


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
    ports = cfg.setdefault("ports", {})
    for n in SOCKETS:
        p = ports.setdefault(str(n), {})
        p.pop("rfc_baud", None)  # older configs had raw and RFC 2217 ports side by side
        for k, v in DEFAULT_PORT.items():
            p.setdefault(k, v)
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
    out["max_clients"] = int(p["max_clients"])
    if not 1 <= out["max_clients"] <= 8:
        raise ValueError("max clients must be 1-8")
    out["web_only"] = p.get("web_only", False)
    if not isinstance(out["web_only"], bool):
        raise ValueError("web terminal only must be true or false")
    return out


def render_ser2net(cfg):
    lines = [
        "%YAML 1.1",
        "---",
        "# Written by the serial gateway web GUI. Changes made here by hand are",
        "# overwritten the next time settings are saved in the GUI.",
        "#   HAT socket N: TCP port 300N, raw or RFC 2217 as set in the GUI.",
        "#   Sockets in ESPHome and USBTMC mode are left out: other programs have them.",
        "",
        "# ser2net won't start on a file without any entry, which is what is left",
        "# when no socket is in raw or RFC 2217 mode. This one does nothing.",
        "define: &gateway serial-gateway",
        "",
        "# The GUI's terminal sets DTR and RTS through this.",
        "admin:",
        f"  accepter: tcp,127.0.0.1,{SER2NET_ADMIN_PORT}",
        "",
    ]
    for n in SOCKETS:
        p = cfg["ports"][str(n)]
        if p["mode"] not in ("raw", "rfc2217"):
            continue
        # Web terminal only: listen on this box alone, where the GUI connects from.
        accepter = f"tcp,127.0.0.1,{PORT_BASE + n}" if p["web_only"] else f"tcp,{PORT_BASE + n}"
        if p["mode"] == "rfc2217":
            accepter = "telnet(rfc2217)," + accepter
        settings = f"{p['baud']}{p['parity']}{p['bits']}{p['stop']},local"
        if p["flow"] == "rtscts":
            settings += ",rtscts"
        lines += [
            f"connection: &socket{n}",
            f"  accepter: {accepter}",
            f"  options: {{kickolduser: true, max-connections: {p['max_clients']}}}",
            f"  connector: serialdev,{DEV_DIR}/port{n},{settings}",
            "",
        ]
    return "\n".join(lines)


def sync_esphome_links(cfg):
    """Link ESPHOME_DIR/portN to the socket's device for ESPHome sockets only.

    Returns True when a link was added or removed (the program then needs a
    restart to open or let go of the port).
    """
    changed = False
    if not ESPHOME_DIR.is_dir():
        if not any(cfg["ports"][str(n)]["mode"] == "esphome" for n in SOCKETS):
            return False
        ESPHOME_DIR.mkdir(parents=True)
    for n in SOCKETS:
        link = ESPHOME_DIR / f"port{n}"
        target = str(DEV_DIR / f"port{n}")
        want = cfg["ports"][str(n)]["mode"] == "esphome"
        have = link.is_symlink() and os.readlink(link) == target
        if want and not have:
            if link.is_symlink() or link.exists():
                link.unlink()
            link.symlink_to(target)
            changed = True
        elif not want and (link.is_symlink() or link.exists()):
            link.unlink()
            changed = True
    return changed


def write_usbtmc(cfg):
    """Write the USBTMC bridge's config, or remove it when no socket needs it.

    Returns True when it changed.
    """
    ports = {n: cfg["ports"][str(n)] for n in SOCKETS}
    sockets = {str(n): {"max_clients": p["max_clients"]} for n, p in ports.items() if p["mode"] == "usbtmc"}
    if not sockets:
        if not USBTMC_CONFIG.exists():
            return False
        USBTMC_CONFIG.unlink()
        return True
    text = json.dumps({"sockets": sockets}, indent=2)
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


def device_info(n):
    link = DEV_DIR / f"port{n}"
    usbtmc = not link.exists()
    if usbtmc:
        link = DEV_DIR / f"usbtmc{n}"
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


def tcp_clients():
    """Established connections to our ports: {local_port: [remote_ip, ...]}."""
    wanted = {PORT_BASE + n for n in SOCKETS} | {ESPHOME_API_PORT}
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


async def system_info():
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
    rc, out = await run("systemctl", "is-active", "ser2net")
    info["ser2net_state"] = out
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


PUBLIC = {"/login", "/api/login", "/api/auth-state", "/api/setup"}
MIN_PASSWORD = 8
USERNAME_MAX = 64


def has_account(cfg):
    return bool(cfg.get("username") and cfg.get("password_hash"))


def set_session_cookie(resp, cfg):
    resp.set_cookie("sg_session", make_session(cfg), httponly=True, samesite="Strict",
                    max_age=SESSION_HOURS * 3600)


def redirect(location):
    return web.Response(status=302, headers={"Location": location})


@web.middleware
async def auth_mw(request, handler):
    cfg = request.app["cfg"]
    # /static only holds the page assets (CSS, scripts, icons), which the sign-in page needs.
    if (request.path in PUBLIC or request.path.startswith("/static/")
            or valid_session(cfg, request.cookies.get("sg_session", ""))):
        return await handler(request)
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
    resp.del_cookie("sg_session")
    return resp


# ---------------------------------------------------------------- API

async def index(request):
    return web.FileResponse(STATIC_DIR / "index.html")


async def api_status(request):
    cfg = request.app["cfg"]
    clients = tcp_clients()
    sockets = []
    for n in SOCKETS:
        settings = cfg["ports"][str(n)]
        esphome = settings["mode"] == "esphome"
        port = ESPHOME_API_PORT if esphome else PORT_BASE + n
        sockets.append({
            "socket": n,
            "port": port,
            "device": device_info(n),
            "settings": settings,
            # ESPHome: the API clients of the whole program, not of this socket.
            "clients": clients.get(port, []),
        })
    return web.json_response({"sockets": sockets, "baud_rates": BAUD_RATES,
                              "esphome_installed": esphome_installed()})


async def api_system(request):
    return web.json_response(await system_info())


LOG_UNITS = {"ser2net": "ser2net", "esphome": ESPHOME_UNIT, "usbtmc": USBTMC_UNIT}


async def api_log(request):
    unit = LOG_UNITS.get(request.query.get("unit", "ser2net"))
    if not unit:
        raise web.HTTPBadRequest(text="unknown log")
    rc, out = await run("journalctl", "-u", unit, "-n", "100", "--no-pager", "-o", "short-iso")
    return web.json_response({"ok": rc == 0, "log": out})


async def restart(unit):
    return await run("sudo", "-n", "/usr/bin/systemctl", "restart", unit, timeout=60)


async def api_settings(request):
    cfg = request.app["cfg"]
    body = await request.json()
    try:
        new = {str(n): validate_port(body["ports"][str(n)]) for n in SOCKETS}
    except (KeyError, ValueError, TypeError) as e:
        return web.json_response({"ok": False, "error": f"Invalid settings: {e}"}, status=400)
    async with request.app["settings_lock"]:
        cfg["ports"] = new
        try:
            ser2net_changed = write_ser2net(cfg)
        except OSError as e:
            return web.json_response({"ok": False, "error": f"Could not write {SER2NET_YAML}: {e}"}, status=500)
        save_config(cfg)
        restarted = []
        # The USBTMC bridge before ser2net: it waits for a port that ser2net
        # still has, but ser2net doesn't wait for one that the bridge has.
        try:
            usbtmc_changed = write_usbtmc(cfg)
        except OSError as e:
            return web.json_response({"ok": False, "error": f"Could not write {USBTMC_CONFIG}: {e}"}, status=500)
        if usbtmc_changed:
            rc, out = await restart(USBTMC_UNIT)
            if rc != 0:
                return web.json_response(
                    {"ok": False, "error": f"Saved, but restarting the USBTMC bridge failed: {out}"}, status=500)
            restarted.append("the USBTMC bridge")
        # ser2net before ESPHome: a socket moving to ESPHome must be let go before ESPHome opens it.
        if ser2net_changed:
            rc, out = await restart("ser2net")
            if rc != 0:
                return web.json_response(
                    {"ok": False, "error": f"Saved, but restarting ser2net failed: {out}"}, status=500)
            restarted.append("ser2net")
        try:
            esphome_changed = sync_esphome_links(cfg)
        except OSError as e:
            return web.json_response({"ok": False, "error": f"Could not update {ESPHOME_DIR}: {e}"}, status=500)
        if esphome_changed and esphome_installed():
            rc, out = await restart(ESPHOME_UNIT)
            if rc != 0:
                return web.json_response(
                    {"ok": False, "error": f"Saved, but restarting ESPHome failed: {out}"}, status=500)
            restarted.append("ESPHome")
    return web.json_response({"ok": True, "restarted": restarted})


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
            asyncio.open_connection("127.0.0.1", SER2NET_ADMIN_PORT), 3)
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
        raise LineError("RTS is used for flow control on this socket")
    if command == "bootloader":
        await set_lines(n, BOOTLOADER)
        return {"command": command, "lines": {"dtr": False, "rts": False}}
    await set_lines(n, [(command.upper() + ("HI" if on else "LO"), 0)])
    return {"command": command, "lines": {command: on}}


async def ws_terminal(request):
    """Bridge a browser WebSocket to the socket's TCP port on this box."""
    n = int(request.match_info["n"])
    if n not in SOCKETS:
        raise web.HTTPNotFound()
    settings = request.app["cfg"]["ports"][str(n)]
    mode = settings["mode"]
    ws = web.WebSocketResponse(heartbeat=30)
    await ws.prepare(request)
    if mode == "esphome":
        await ws.send_str(json.dumps({"error": f"Socket {n} is in ESPHome mode; use it from Home Assistant"}))
        await ws.close()
        return ws
    port = PORT_BASE + n
    try:
        reader, writer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), 5)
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
    """Returns True when the file changed."""
    yaml = render_ser2net(cfg)
    if read_attr(SER2NET_YAML) == yaml.strip():
        return False
    SER2NET_YAML.write_text(yaml)
    return True


async def sync_on_start(app):
    # The GUI's settings are the source: after an update (or an edited
    # ser2net.yaml, or a wiped /var/lib) bring the services in line with them.
    try:
        if write_usbtmc(app["cfg"]):
            await restart(USBTMC_UNIT)
    except OSError as e:
        print(f"Could not write {USBTMC_CONFIG}: {e}", file=sys.stderr)
    try:
        if write_ser2net(app["cfg"]):
            await restart("ser2net")
    except OSError as e:
        print(f"Could not write {SER2NET_YAML}: {e}", file=sys.stderr)
    try:
        if sync_esphome_links(app["cfg"]) and esphome_installed():
            await restart(ESPHOME_UNIT)
    except OSError as e:
        print(f"Could not update {ESPHOME_DIR}: {e}", file=sys.stderr)


def make_app():
    app = web.Application(middlewares=[auth_mw])
    app["cfg"] = load_config()
    app["account_lock"] = asyncio.Lock()
    app["settings_lock"] = asyncio.Lock()
    app.on_response_prepare.append(no_cache)
    app.on_startup.append(sync_on_start)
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
    app.router.add_get("/ws/terminal/{n}", ws_terminal)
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
        cfg["secret"] = secrets.token_hex(32)  # sign out existing sessions
        save_config(cfg)
        print("Account removed. Restart the GUI (systemctl restart serial-gateway-gui), "
              "then open it in a browser to create a new one.")
        return

    web.run_app(make_app(), host=args.host, port=args.port, access_log=None)


if __name__ == "__main__":
    main()
