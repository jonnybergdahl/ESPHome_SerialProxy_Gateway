// USB Port Gateway pages: status, ports (settings and terminal), system and account.
// What the pages call a port is a socket in the API and the rest of the gateway,
// where "port" could also mean a TCP port.
// Talks to the server's /api and /ws endpoints; a 401 sends the browser to the sign-in page.

(function () {
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  let status = null;

  async function api(path, opts) {
    const r = await fetch(path, opts);
    if (r.status === 401) {
      location.href = "/login";
      throw new Error("signed out");
    }
    return r;
  }

  const postJson = (path, body) =>
    api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  function setStatus(el, text, isError) {
    el.textContent = text;
    el.classList.toggle("is-error", Boolean(isError));
  }

  // ---------- Account name ----------

  api("/api/me").then((r) => r.json()).then((me) => {
    for (const el of document.querySelectorAll("[data-user-name]")) el.textContent = me.username;
  }).catch(() => {});

  // ---------- Status ----------

  const settingsText = (p) => `${p.baud} ${p.bits}${p.parity.toUpperCase()}${p.stop}${p.flow === "rtscts" ? " RTS/CTS" : ""}`;
  const MODES = { raw: "Raw TCP", rfc2217: "RFC 2217", esphome: "ESPHome", usbtmc: "USBTMC" };

  function modeDetails(s) {
    const p = s.settings;
    if (p.mode === "esphome") {
      return `<dt>Mode</dt><dd>ESPHome serial proxy</dd>
        <dt>API port</dt><dd><code>${s.port}</code></dd>
        <dt>API clients</dt><dd>${clientList(s.clients)}</dd>`;
    }
    if (p.mode === "usbtmc") {
      return `<dt>Mode</dt><dd>USBTMC, raw SCPI</dd>
        <dt>Address</dt><dd><code>socket://${esc(location.hostname)}:${s.port}</code></dd>
        <dt>PyVISA</dt><dd><code>TCPIP::${esc(location.hostname)}::${s.port}::SOCKET</code></dd>
        <dt>Clients</dt><dd>${clientList(s.clients)}</dd>`;
    }
    const scheme = p.mode === "rfc2217" ? "rfc2217" : "socket";
    const settings = p.mode === "rfc2217" ? `starts at ${settingsText(p)}` : settingsText(p);
    return `<dt>Mode</dt><dd>${MODES[p.mode]}</dd>
      <dt>Address</dt><dd>${p.web_only ? "Web terminal" : `<code>${scheme}://${esc(location.hostname)}:${s.port}</code>`}</dd>
      <dt>Serial</dt><dd>${settings}</dd>
      <dt>Clients</dt><dd>${clientList(s.clients)}</dd>`;
  }

  function clientList(list) {
    if (!list.length) return "–";
    return list.map((c) => (c.ip === "127.0.0.1" ? "Web terminal" : esc(c.ip))).join(", ");
  }

  function socketCard(s) {
    const d = s.device;
    const count = s.settings.mode === "esphome" ? 0 : s.clients.length;
    const name = d ? [d.manufacturer, d.product].filter(Boolean).join(" ") || d.tty : "Empty";
    const device = d
      ? `<dt>Device</dt><dd><code>/dev/${esc(d.tty)}</code>${d.driver ? " · " + esc(d.driver) : ""}</dd>
         ${d.idVendor ? `<dt>USB ID</dt><dd><code>${esc(d.idVendor)}:${esc(d.idProduct)}</code>${d.serial ? " · " + esc(d.serial) : ""}</dd>` : ""}`
      : "";
    const usbtmc = s.settings.mode === "usbtmc";
    const wrongMode = d && d.usbtmc !== usbtmc
      ? `<dt>Note</dt><dd>${usbtmc ? "This is a serial device. Pick another mode for it" : "This is a USBTMC instrument. Pick USBTMC mode for it"} in <a href="#ports" data-open="${s.socket}">Ports</a>.</dd>`
      : "";
    return `<div class="card">
      <header class="card-header">
        <span class="icon${d ? "" : " is-off"}">${d ? "usb" : "usb_off"}</span>
        <h2>Port ${s.socket}</h2>
        <span class="card-header-meta">${count ? `${count} client${count > 1 ? "s" : ""}` : ""}</span>
        <a class="icon-button" href="#ports" data-open="${s.socket}" aria-label="Open port ${s.socket}" title="Settings and terminal"><span class="icon">chevron_right</span></a>
      </header>
      <p class="socket-device${d ? "" : " is-empty"}">${esc(name)}</p>
      <dl class="details">
        ${device}
        ${modeDetails(s)}
        ${wrongMode}
      </dl>
    </div>`;
  }

  async function loadStatus() {
    try {
      status = await (await api("/api/status")).json();
    } catch {
      return;
    }
    $("[data-sockets]").innerHTML = status.sockets.map(socketCard).join("");
    for (const el of document.querySelectorAll("[data-new-ports]")) {
      el.hidden = !status.new_ports;
      el.innerHTML = `The connected hub has ${status.new_ports} ports, and some of them have no number yet. Go to <a href="#system">System</a> and select Refresh ports to use them.`;
    }
    if (!current || !socketOf(current)) selectSocket(status.sockets[0].socket);
    else showTabs();
  }

  // ---------- Ports: a tab per port ----------

  let current = 0;
  const drafts = {}; // connection settings that aren't saved yet, per socket
  const socketOf = (n) => status?.sockets.find((s) => s.socket === n);
  const deviceName = (s) => (s.device ? s.device.product || s.device.tty : "Empty");

  const tabs = $("[data-port-tabs]");

  function showTabs() {
    const html = status.sockets.map((s) => `<button class="tab" type="button" role="tab" data-tab="${s.socket}" aria-controls="port-panel"
      aria-selected="${s.socket === current}" tabindex="${s.socket === current ? 0 : -1}">
      <span>Port ${s.socket}${sessions[s.socket]?.ws ? '<span class="icon" title="Terminal connected">link</span>' : ""}</span>
      <small>${esc(deviceName(s))} · ${MODES[s.settings.mode]}</small>
    </button>`).join("");
    if (tabs.dataset.html === html) return; // keeps the focus on a tab
    const focused = tabs.contains(document.activeElement);
    tabs.innerHTML = tabs.dataset.html = html;
    if (focused) tabs.querySelector("[aria-selected=true]").focus();
  }

  tabs.addEventListener("keydown", (e) => {
    const list = status.sockets.map((s) => s.socket);
    const i = list.indexOf(current);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    selectSocket(list.at(to % list.length));
  });

  function selectSocket(n) {
    current = n;
    hideHelp();
    showTabs();
    tabs.querySelector("[aria-selected=true]").scrollIntoView({ block: "nearest", inline: "nearest" });
    showConnection();
    showTerminal();
  }

  document.addEventListener("click", (e) => {
    const n = Number(e.target.closest("[data-open], [data-tab]")?.dataset.open || e.target.closest("[data-tab]")?.dataset.tab);
    if (n && socketOf(n)) selectSocket(n);
  });

  // ---------- Connection settings ----------

  const connForm = $("[data-conn-form]");
  const connStatus = $("[data-conn-status]");
  let saving = false;

  // Data bits, parity and stop bits in one field: 8N1 first, then the other common ones.
  const FORMATS = ["8n1", "8e1", "8o1", "8n2", "7e1", "7o1", "7n1", "7n2", "8e2", "8o2", "7e2", "7o2",
    ...[6, 5].flatMap((b) => ["n", "e", "o"].flatMap((p) => [1, 2].map((st) => `${b}${p}${st}`)))]
    .map((f) => [f, f.toUpperCase()]);
  const FLOWS = [["none", "None"], ["rtscts", "RTS/CTS"]];
  const REACH = [["network", "Network"], ["web", "Web terminal"]];

  // Always the same fields; the ones a mode doesn't use are disabled.
  function selectField(name, label, values, value, { disabled = false, without = [] } = {}) {
    const options = values.map(([v, text]) =>
      `<option value="${v}"${String(v) === String(value) ? " selected" : ""}${without.includes(v) ? " disabled" : ""}>${text}</option>`).join("");
    return `<label class="field has-help" data-help="${name}"><span>${label}</span><span class="select"><select name="${name}"${disabled ? " disabled" : ""}>${options}</select></span></label>`;
  }

  const isSerial = (p) => p.mode === "raw" || p.mode === "rfc2217";

  function showConnection() {
    const s = socketOf(current);
    const p = drafts[current] || s.settings;
    const disabled = !isSerial(p);
    const modes = Object.entries(MODES).map(([value, text]) =>
      [value, value === "esphome" && !status.esphome_installed ? `${text} (not installed)` : text]);
    connForm.innerHTML =
      selectField("mode", "Mode", modes, p.mode, { without: status.esphome_installed ? [] : ["esphome"] }) +
      selectField("baud", "Baud rate", status.baud_rates.map((b) => [b, b]), p.baud, { disabled }) +
      selectField("format", "Format", FORMATS, `${p.bits}${p.parity}${p.stop}`, { disabled }) +
      selectField("flow", "Flow control", FLOWS, p.flow, { disabled }) +
      selectField("reach", "Reachable from", REACH, p.web_only && !disabled ? "web" : "network", { disabled });
    showAddress();
    showConnectButton();
    setStatus(connStatus, drafts[current] ? unsavedText(s, p) : "");
  }

  // Connect saves changed settings first. An ESPHome socket has no terminal, so there it can only save.
  function showConnectButton() {
    const connected = Boolean(session()?.ws);
    const [icon, text] = !drafts[current] ? (connected ? ["link_off", "Disconnect"] : ["link", "Connect"])
      : shown().mode === "esphome" ? ["save", "Save"]
        : connected ? ["sync", "Reconnect"] : ["link", "Connect"];
    connectButton.querySelector(".icon").textContent = icon;
    connectButton.querySelector(".icon + span").textContent = text;
    connectButton.disabled = saving || (!drafts[current] && !connected && saved().mode === "esphome");
  }

  // The header: the address, and when collapsed also the saved settings.
  function showAddress() {
    const s = socketOf(current);
    const p = s.settings;
    $("[data-conn-summary]").textContent = [MODES[p.mode], isSerial(p) && settingsText(p)].filter(Boolean).join(" · ");
    $("[data-conn-address]").textContent = p.web_only && isSerial(p) ? "Web terminal"
      : p.mode === "esphome" ? `ESPHome API, port ${s.port}`
        : `${p.mode === "rfc2217" ? "rfc2217" : "socket"}://${location.hostname}:${s.port}`;
  }

  // Remembered in this browser, for all ports.
  const collapse = $("[data-collapse]");

  function showSettings(open) {
    collapse.setAttribute("aria-expanded", String(open));
    $("[data-settings]").hidden = !open;
    $("[data-conn-summary]").hidden = open;
  }

  showSettings(localStorage.getItem("settings-collapsed") !== "1");
  collapse.addEventListener("click", () => {
    const open = collapse.getAttribute("aria-expanded") !== "true";
    localStorage.setItem("settings-collapsed", open ? "0" : "1");
    showSettings(open);
  });

  // ESPHome sockets share a program, and so do USBTMC sockets; the others have a ser2net each.
  function unsavedText(s, p) {
    const modes = [s.settings.mode, p.mode];
    const shared = ["esphome", "usbtmc"].filter((m) => modes.includes(m)).map((m) => MODES[m]);
    const button = p.mode === "esphome" ? "Saving" : session()?.ws ? "Reconnect saves the change and" : "Connect saves the change and";
    return `Not saved yet. ${button} disconnects this port's clients${shared.length ? `, and those of the other ${shared.join(" and ")} ports` : ""}.`;
  }

  connForm.addEventListener("change", () => {
    const s = socketOf(current);
    const p = { ...(drafts[current] || s.settings) };
    const f = Object.fromEntries(new FormData(connForm));
    if (f.mode !== p.mode) session().clear();
    p.mode = f.mode;
    if (f.baud) p.baud = Number(f.baud);
    if (f.format) {
      p.bits = Number(f.format[0]);
      p.parity = f.format[1];
      p.stop = Number(f.format[2]);
    }
    if (f.flow) p.flow = f.flow;
    if (f.reach) p.web_only = f.reach === "web";
    const changed = Object.keys(p).some((k) => p[k] !== s.settings[k]);
    if (changed) drafts[current] = p;
    else delete drafts[current];
    const focused = document.activeElement?.name;
    showConnection();
    if (focused) connForm.elements[focused]?.focus();
  });

  // Saves the changed settings of the current socket, then connects its terminal.
  async function saveAndConnect() {
    const n = current;
    const p = drafts[n];
    const session = sessions[n];
    const newMode = p.mode !== socketOf(n).settings.mode;
    saving = true;
    showConnectButton();
    setStatus(connStatus, "Saving…");
    let j;
    try {
      j = await (await postJson("/api/settings", { ports: { [n]: p } })).json();
    } catch {
      j = { error: "The gateway doesn't answer." };
    }
    saving = false;
    if (j.ok) delete drafts[n];
    await loadStatus();
    showConnection();
    showTerminal();
    if (!j.ok) {
      if (current === n) setStatus(connStatus, j.error, true);
      return;
    }
    if (newMode) session.clear(); // the old connection may have written more since the choice
    if (p.mode !== "esphome") return session.reconnect();
    session.disconnect();
    if (current === n) setStatus(connStatus, "Saved.");
  }

  // ---------- Help on the settings ----------

  // Shown while the mouse is over a setting, when it gets the keyboard focus, and when it is tapped.
  const HELP = {
    mode: () => `Raw TCP: fixed serial settings.
      RFC 2217: the client can change the settings, and DTR and RTS.
      ESPHome: for Home Assistant, which sets them itself. It sees this port as the serial proxy "Port ${current}".
      USBTMC: for test instruments such as oscilloscopes, which take SCPI commands and have no serial settings.`,
    baud: () => `${unused()}In RFC 2217 mode this is the start value. Garbage in the terminal usually means the wrong baud rate.`,
    format: () => `${unused()}Data bits, parity and stop bits. Most devices use 8N1. In RFC 2217 mode this is the start value.`,
    flow: () => `${unused()}RTS/CTS needs a device with both lines wired. In RFC 2217 mode this is the start value.`,
    reach: () => `${isSerial(shown()) ? "" : `Always the network in ${MODES[shown().mode]} mode.\n`}Network: clients connect to the address above, up to 4 at a time. One more disconnects the oldest.
      Web terminal: closes the port to the network, so the device can only be used from this page, after signing in. For consoles, such as a firewall or a server.`,
    rts: () => `${lineHelp(true)}Turns the RTS line on or off. On most ESP32 boards, turning it on and off again restarts the board.`,
    dtr: () => `${lineHelp(false)}Turns the DTR line on or off.`,
    bootloader: () => `${lineHelp(true)}Puts an ESP32 or ESP8266 board with a USB-serial chip in download mode. Turn RTS on and off to start its normal firmware again.
      An ESP32 sends its boot message at 115200 baud, so set the port to that or it shows as garbage. An ESP8266 sends it at 74880, which the gateway doesn't have.`,
    connect: () => (drafts[current] ? unsavedText(socketOf(current), drafts[current]) : saved().mode === "esphome" ? "The terminal can't be used in ESPHome mode, where the port belongs to Home Assistant." : ""),
    input: () => `Every key: goes straight to the device, so Tab, arrow keys and Ctrl+C work. You only see what you type if the device echoes it.
      Whole lines: for devices that take one command at a time. USBTMC ports always use it.`,
    eol: () => "What the Enter key sends to the device. If a device doesn't react to Enter, try another one.",
    size: () => "The device can't see how big the screen is. If a full-screen program looks wrong, pick 80 × 24.",
    hex: () => "Hex shows every received byte as two digits.",
  };
  const saved = () => socketOf(current).settings;
  const shown = () => drafts[current] || saved();
  const unused = () => (isSerial(shown()) ? "" : `Not used in ${MODES[shown().mode]} mode.\n`);
  const lineHelp = (rts) => (!isSerial(saved()) ? `Not used in ${MODES[saved().mode]} mode.\n`
    : rts && saved().flow === "rtscts" ? "Not available: RTS is used for flow control on this port.\n"
      : session()?.ws ? "" : "Connect the terminal first.\n");
  const help = $("#help");
  let helpTimer;

  function hideHelp() {
    clearTimeout(helpTimer);
    $("[aria-describedby=help]")?.removeAttribute("aria-describedby");
    help.hidden = true;
  }

  function showHelp(el) {
    hideHelp();
    const text = el.isConnected && HELP[el.dataset.help]();
    if (!text) return;
    help.textContent = text.replace(/\n\s+/g, "\n");
    help.hidden = false;
    el.querySelector("select, button")?.setAttribute("aria-describedby", "help");
    const at = el.getBoundingClientRect();
    const { width, height } = help.getBoundingClientRect();
    const below = at.bottom + 6 + height <= innerHeight;
    help.style.left = `${Math.max(8, Math.min(at.left, innerWidth - width - 8))}px`;
    help.style.top = `${below ? at.bottom + 6 : Math.max(8, at.top - height - 6)}px`;
  }

  const helpFor = (e) => e.target.closest?.("[data-help]");
  document.addEventListener("pointerover", (e) => {
    const el = helpFor(e);
    if (e.pointerType === "touch" || el?.contains(e.relatedTarget)) return;
    hideHelp();
    if (el) helpTimer = setTimeout(showHelp, 400, el);
  });
  document.addEventListener("pointerdown", hideHelp); // out of the way of an open list
  document.addEventListener("pointerup", (e) => {
    if (e.pointerType === "touch" && helpFor(e)) showHelp(helpFor(e));
  });
  document.addEventListener("focusin", (e) => {
    if (helpFor(e) && e.target.matches(":focus-visible")) showHelp(helpFor(e));
  });
  document.addEventListener("focusout", hideHelp);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideHelp();
  });
  $(".main").addEventListener("scroll", hideHelp);

  // ---------- Terminal ----------

  // xterm.js (static/vendor/xterm) draws the screen and turns keys into the bytes
  // a terminal sends. In "Every key" mode they go straight to the device; in
  // "Whole lines" mode the field below the screen sends one line at a time.
  // Every socket has a session of its own, which stays connected while the page
  // shows another socket. The controls around the screen are for the current one.
  const EOL = { cr: "\r", lf: "\n", crlf: "\r\n", none: "" };
  const form = $("[data-term-form]");
  const input = $("[data-term-input]");
  const connectButton = $("[data-term-connect]");
  const lineButtons = [...document.querySelectorAll("[data-term-line]")];
  const bootButton = $("[data-term-bootloader]");
  const termSettings = [...document.querySelectorAll("[data-term-set]")];
  const encoder = new TextEncoder();
  const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(" ") + " ";
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const sessions = {};
  const session = () => sessions[current];

  function termTheme() {
    const css = getComputedStyle(document.documentElement);
    const color = (name) => css.getPropertyValue(`--color-${name}`).trim();
    return {
      background: color("bg"),
      foreground: color("text"),
      cursor: color("accent"),
      cursorAccent: color("bg"),
      selectionBackground: color("accent") + "55",
    };
  }

  const updateTheme = () => {
    for (const s of Object.values(sessions)) s.term.options.theme = termTheme();
  };
  new MutationObserver(updateTheme).observe(document.documentElement, { attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", updateTheme);

  class Session {
    constructor(n, settings) {
      this.n = n;
      this.settings = settings; // input, eol, size and hex
      this.ws = null;
      this.lines = { rts: false, dtr: false };
      this.screen = document.createElement("div");
      this.screen.className = "terminal-screen";
      this.screen.hidden = true;
      $("[data-term-screens]").append(this.screen);
      this.term = new Terminal({
        fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim(),
        fontSize: 13,
        scrollback: 5000,
        minimumContrastRatio: 4.5, // keeps yellow and white readable in the light theme
        disableStdin: true,
        theme: termTheme(),
      });
      this.fit = new FitAddon.FitAddon();
      this.term.loadAddon(this.fit);
      new ResizeObserver(() => this.resize()).observe(this.screen);

      // Keys typed here are for the device, not for the page's own shortcuts (Ctrl+K, /, Esc).
      this.screen.addEventListener("keydown", (e) => {
        if (!e.metaKey) e.stopPropagation();
      });

      // Ctrl+C copies when text is selected, else it goes to the device. A Mac copies with ⌘C.
      this.term.attachCustomKeyEventHandler((e) => {
        if (isMac || !e.ctrlKey || e.altKey || e.key.toLowerCase() !== "c" || !this.term.hasSelection()) return true;
        if (e.type === "keydown") setTimeout(() => this.term.clearSelection());
        return false;
      });

      this.term.onData((data) => {
        if (!this.lineMode) this.send(encoder.encode(data.replace(/\r/g, EOL[this.settings.eol])));
      });
      this.term.onBinary((data) => {
        if (!this.lineMode) this.send(Uint8Array.from(data, (c) => c.charCodeAt(0)));
      });
    }

    get lineMode() {
      return this.settings.input === "lines";
    }

    // The screen can only be measured while it is shown, so open it then.
    resize() {
      if (!this.screen.clientWidth) return;
      if (!this.term.element) this.term.open(this.screen);
      const fixed = this.settings.size !== "fit";
      this.screen.classList.toggle("is-fixed", fixed);
      if (fixed) this.term.resize(...this.settings.size.split("x").map(Number));
      else this.fit.fit();
    }

    // Simple devices often end a line with LF alone; full-screen programs need it as sent.
    applySettings() {
      this.term.options.convertEol = this.lineMode;
      this.term.options.disableStdin = this.lineMode || !this.ws;
      this.term.options.cursorBlink = Boolean(this.ws);
      this.resize();
    }

    send(bytes) {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(bytes);
    }

    command(command, on) {
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ command, on }));
    }

    show(bytes) {
      this.term.write(this.settings.hex ? hex(bytes) : bytes);
    }

    // The gateway's own messages, on a line of their own.
    info(text) {
      const newline = this.term.buffer.active.cursorX ? "\r\n" : "";
      this.term.write(`${newline}\x1b[0;2;3m[${text}]\x1b[0m\r\n`);
    }

    // Empty the screen and the scrollback, after what is still being written. Unlike
    // the terminal's reset, this keeps the modes a running full-screen program has set.
    clear() {
      this.term.write("\x1b[0m\x1b[H\x1b[2J\x1b[3J");
    }

    // Leave whatever a full-screen program turned on, but keep the text.
    restore() {
      const alternate = this.term.buffer.active.type === "alternate" ? "\x1b[?1049l" : "";
      this.term.write(`${alternate}\x1b[!p\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[?25h`);
    }

    changed() {
      this.applySettings();
      showTabs();
      if (this.n === current) showControls();
    }

    connect() {
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/terminal/${this.n}`);
      this.ws = ws;
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        const p = socketOf(this.n)?.settings;
        const usbtmc = p?.mode === "usbtmc";
        // Opening the port turns both lines on. Another client on the socket may have changed them.
        this.lines = { rts: !usbtmc, dtr: !usbtmc };
        const speed = usbtmc ? ", USBTMC" : p ? `, ${p.mode === "rfc2217" ? "starts at " : ""}${settingsText(p)}` : "";
        this.info(`connected to port ${this.n}${speed}`);
        this.changed();
        if (this.n === current) termFocus();
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== "string") return this.show(new Uint8Array(e.data));
        const msg = JSON.parse(e.data);
        if (!msg.lines) return this.info(msg.error);
        Object.assign(this.lines, msg.lines);
        const text = Object.entries(msg.lines).map(([line, on]) => `${line.toUpperCase()} ${on ? "on" : "off"}`);
        this.info(`${msg.command === "bootloader" ? "Bootloader sequence sent, " : ""}${text.join(", ")}`);
        if (this.n === current) showControls();
      };
      ws.onclose = () => {
        if (this.ws !== ws) return; // already replaced by a new connection
        this.ws = null;
        this.lines = { rts: false, dtr: false };
        this.restore();
        this.term.write("", () => this.info("disconnected"));
        this.changed();
      };
    }

    disconnect() {
      this.ws?.close();
    }

    // Connect, also after new settings, when the old connection is dead or about to be.
    reconnect() {
      const old = this.ws;
      this.ws = null;
      old?.close();
      this.restore();
      this.connect();
    }
  }

  function termFocus() {
    const s = session();
    if (!s?.ws || $("[data-page=ports]").hidden) return;
    if (s.lineMode) input.focus();
    else s.term.focus();
    (s.lineMode ? form : s.screen).scrollIntoView({ block: "nearest" });
  }

  // The socket's screen and settings. An ESPHome socket has no terminal, so its controls are disabled.
  function showTerminal() {
    const s = socketOf(current);
    sessions[current] ??= new Session(current, { ...s.terminal });
    const mine = session();
    // Instruments take whole commands and don't echo.
    if (s.settings.mode === "usbtmc" && !mine.ws) mine.settings.input = "lines";
    for (const x of Object.values(sessions)) x.screen.hidden = x !== mine;
    mine.applySettings();
    showControls();
  }

  function showControls() {
    const s = session();
    const p = socketOf(current).settings;
    const connected = Boolean(s.ws);
    const usbtmc = p.mode === "usbtmc";
    const flow = p.flow === "rtscts";
    for (const el of termSettings) el.value = String(s.settings[el.dataset.termSet]);
    $("[data-term-set=eol] [value=none]").disabled = !s.lineMode;
    $("[data-term-set=input]").disabled = usbtmc;
    form.hidden = !s.lineMode;
    showConnectButton();
    input.disabled = $("[data-term-send]").disabled = !connected;
    for (const button of [...lineButtons, bootButton]) {
      button.disabled = !connected || !isSerial(p) || (flow && button.dataset.termLine !== "dtr");
    }
    for (const button of lineButtons) {
      const on = s.lines[button.dataset.termLine];
      button.setAttribute("aria-pressed", String(on));
      button.querySelector(".icon").textContent = on ? "toggle_on" : "toggle_off";
    }
  }

  // Saved per socket on the gateway; nothing is restarted.
  for (const el of termSettings) {
    el.addEventListener("change", async () => {
      const s = session();
      const name = el.dataset.termSet;
      s.settings[name] = name === "hex" ? el.value === "true" : el.value;
      if (name === "hex") s.clear();
      if (name === "input") s.settings.eol = s.lineMode ? "crlf" : "cr"; // what usually works
      s.applySettings();
      showControls();
      if (name === "input") termFocus();
      await postJson(`/api/terminal/${s.n}`, s.settings).catch(() => {});
    });
  }

  for (const button of lineButtons) {
    button.addEventListener("click", () =>
      session().command(button.dataset.termLine, button.getAttribute("aria-pressed") !== "true"));
  }
  bootButton.addEventListener("click", () => session().command("bootloader"));

  connectButton.addEventListener("click", () => {
    const s = session();
    if (drafts[current]) saveAndConnect();
    else if (s.ws) s.disconnect();
    else s.connect();
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const s = session();
    if (!s.ws) return;
    const text = input.value + EOL[s.settings.eol];
    const bytes = encoder.encode(text);
    s.send(bytes);
    s.term.write(`\x1b[36m${s.settings.hex ? hex(bytes) : text.replace(/\r\n?|\n/g, "\r\n")}\x1b[0m`);
    input.value = "";
  });

  $("[data-term-clear]").addEventListener("click", () => {
    session().term.clear();
    termFocus();
  });

  // Ctrl+W deletes a word in a shell but closes the tab in a browser; ask first.
  window.addEventListener("beforeunload", (e) => {
    if (Object.values(sessions).some((s) => s.ws && !s.lineMode)) e.preventDefault();
  });

  // ---------- System ----------

  function fmtUptime(s) {
    if (s == null) return "–";
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${d ? d + " d " : ""}${h} h ${m} min`;
  }

  const row = (k, v) => `<dt>${k}</dt><dd>${v}</dd>`;

  async function loadSystem() {
    const i = await (await api("/api/system")).json();
    $("[data-sys-info]").innerHTML =
      row("Host name", esc(i.hostname)) +
      row("Model", esc(i.model)) +
      row("Addresses", (i.addresses || []).map(esc).join("<br>")) +
      (i.wifi ? row("Wi-Fi", `${esc(i.wifi.signal_dbm)} dBm (quality ${esc(i.wifi.quality)}/70)`) : "") +
      row("Uptime", fmtUptime(i.uptime_s)) +
      row("Load", esc((i.load || []).join(" "))) +
      (i.mem_mb ? row("Memory", `${i.mem_mb.available} MB free of ${i.mem_mb.total} MB`) : "") +
      (i.cpu_temp_c != null ? row("CPU", `${i.cpu_temp_c} °C`) : "");
    $("[data-ports-info]").innerHTML = i.sockets.length
      ? row("Ports", `${i.sockets.length} <span class="muted">· USB paths ${i.sockets.map(esc).join(", ")}</span>`)
      : row("Ports", "No hub found yet, so four are shown");
    const service = (name, state, version, note) => {
      const icon = { active: "check_circle", inactive: "pause_circle" }[state] || "error";
      return row(name, `<span class="icon state-icon${icon === "error" ? " is-bad" : ""}">${icon}</span>${esc(state)}` +
        (version ? ` <span class="muted">· version ${esc(version)}</span>` : "") +
        (state !== "active" && note ? `<small class="service-note">${note}</small>` : ""));
    };
    $("[data-services-info]").innerHTML =
      service("ser2net", i.ser2net_state, i.ser2net_version, "Runs once per port in raw TCP or RFC 2217 mode.") +
      (i.esphome_installed
        ? service("ESPHome", i.esphome_state, i.esphome_version, "Runs while a port is in ESPHome mode.")
        : row("ESPHome", 'Not installed<small class="service-note">Install with <code>setup/install.sh --esphome</code>.</small>')) +
      service("USBTMC bridge", i.usbtmc_state, "", "Runs while a port is in USBTMC mode.");
    loadLog();
    showMcp(await (await api("/api/mcp")).json());
  }

  async function loadLog() {
    const j = await (await api(`/api/log?unit=${$("[data-log-unit]").value}`)).json();
    const pre = $("[data-log]");
    pre.textContent = j.log || "(empty)";
    pre.scrollTop = pre.scrollHeight;
  }

  $("[data-detect]").addEventListener("click", async (e) => {
    const button = e.currentTarget;
    const out = $("[data-detect-status]");
    button.disabled = true;
    setStatus(out, "Looking…");
    const j = await (await postJson("/api/detect", {})).json().catch(() => ({ error: "The gateway doesn't answer." }));
    button.disabled = false;
    if (j.ok) {
      // The numbers may have moved, so start over with the new sockets.
      for (const n of Object.keys(drafts)) delete drafts[n];
      for (const [n, s] of Object.entries(sessions)) {
        s.disconnect();
        s.screen.remove();
        delete sessions[n];
      }
      current = 0;
      await loadStatus();
      await loadSystem();
    }
    setStatus(out, j.ok ? `${status.sockets.length} port${status.sockets.length > 1 ? "s" : ""}.` : j.error, !j.ok);
  });

  // ---------- System: MCP server ----------

  const MCP_HINTS = {
    off: "No AI client can connect.",
    read: "Clients can see the ports, settings and logs, and listen to what the devices send. They can't send anything.",
    full: "Clients can also send to the devices, use RTS, DTR and the bootloader, and change the mode and serial settings of a port.",
  };
  let mcpKey = ""; // only known right after it was made

  function showMcp(j) {
    if (j.key) mcpKey = j.key;
    const name = /^[a-z]/i.test(location.hostname) ? location.hostname.split(".")[0] : "usb-gateway";
    $("[data-mcp-access]").value = j.access;
    $("[data-mcp-hint]").textContent = MCP_HINTS[j.access];
    $("[data-mcp-setup]").hidden = j.access === "off";
    $("[data-mcp-command]").value =
      `claude mcp add --transport http ${name} ${location.origin}/mcp --header "Authorization: Bearer ${mcpKey || "<key>"}"`;
    $("[data-mcp-copy]").disabled = !mcpKey;
    $("[data-mcp-key-hint]").textContent = mcpKey
      ? "Copy it now. The key isn't shown again after you leave or reload the page."
      : "The key was only shown when it was made. If you don't have it, make a new one.";
  }

  async function saveMcp(change, done) {
    const out = $("[data-mcp-status]");
    setStatus(out, "Saving…");
    const j = await (await postJson("/api/mcp", change)).json().catch(() => ({ error: "The gateway doesn't answer." }));
    showMcp(j.ok ? j : await (await api("/api/mcp")).json());
    setStatus(out, j.ok ? done : j.error, !j.ok);
  }

  $("[data-mcp-access]").addEventListener("change", (e) => saveMcp({ access: e.target.value }, "Saved."));
  $("[data-mcp-new-key]").addEventListener("click", () => {
    if (confirm("Make a new key? Clients that use the old one can't connect until you give them the new key.")) {
      saveMcp({ new_key: true }, "New key made. The old one no longer works.");
    }
  });
  $("[data-mcp-copy]").addEventListener("click", () => {
    // navigator.clipboard needs HTTPS, which the gateway doesn't have.
    $("[data-mcp-command]").select();
    const ok = document.execCommand("copy");
    setStatus($("[data-mcp-status]"), ok ? "Copied." : "Couldn't copy. Select the text and copy it yourself.", !ok);
  });

  $("[data-log-refresh]").addEventListener("click", loadLog);
  $("[data-log-unit]").addEventListener("change", loadLog);

  // ---------- Account ----------

  $("[data-password-form]").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const out = $("[data-password-status]");
    const current = form.elements.current.value;
    const next = form.elements.new.value;
    if (!current || !next) return setStatus(out, "Fill in all three fields.", true);
    if (next.length < 8) return setStatus(out, "The new password needs at least 8 characters.", true);
    if (next !== form.elements.new2.value) return setStatus(out, "The new passwords don't match.", true);
    setStatus(out, "Saving…");
    const r = await postJson("/api/password", { current, new: next });
    const j = await r.json().catch(() => ({}));
    if (j.ok) form.reset();
    setStatus(out, j.ok ? "Password changed." : j.error || "Couldn't change the password.", !j.ok);
  });

  // ---------- Page changes ----------

  function onPage() {
    const page = location.hash.slice(1) || "status";
    if (page === "system") loadSystem();
    if (page === "terminal" || page === "sockets") location.replace("#ports"); // older names
  }

  window.addEventListener("hashchange", onPage);
  loadStatus().then(onPage);
  setInterval(loadStatus, 3000);
})();
