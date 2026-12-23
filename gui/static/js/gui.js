// Serial Gateway pages: status, sockets (settings and terminal), system and account.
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
        <dt>Port</dt><dd><code>socket://${esc(location.hostname)}:${s.port}</code></dd>
        <dt>PyVISA</dt><dd><code>TCPIP::${esc(location.hostname)}::${s.port}::SOCKET</code></dd>
        <dt>Clients</dt><dd>${clientList(s.clients)}</dd>`;
    }
    const scheme = p.mode === "rfc2217" ? "rfc2217" : "socket";
    const settings = p.mode === "rfc2217" ? `starts at ${settingsText(p)}` : settingsText(p);
    return `<dt>Mode</dt><dd>${MODES[p.mode]}</dd>
      <dt>Port</dt><dd>${p.web_only ? "Web terminal only" : `<code>${scheme}://${esc(location.hostname)}:${s.port}</code>`}</dd>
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
      ? `<dt>Note</dt><dd>${usbtmc ? "This is a serial device. Pick another mode for it" : "This is a USBTMC instrument. Pick USBTMC mode for it"} in <a href="#sockets" data-open="${s.socket}">Sockets</a>.</dd>`
      : "";
    return `<div class="card">
      <header class="card-header">
        <span class="icon${d ? "" : " is-off"}">${d ? "usb" : "usb_off"}</span>
        <h2>Socket ${s.socket}</h2>
        <span class="card-header-meta">${count ? `${count} client${count > 1 ? "s" : ""}` : ""}</span>
        <a class="icon-button" href="#sockets" data-open="${s.socket}" aria-label="Open socket ${s.socket}" title="Settings and terminal"><span class="icon">chevron_right</span></a>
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
      el.innerHTML = `The connected hub has ${status.new_ports} ports, and some of them have no socket yet. Go to <a href="#system">System</a> and select Detect ports to use them.`;
    }
    if (!current || !socketOf(current)) selectSocket(status.sockets[0].socket);
    else showTabs();
  }

  // ---------- Sockets: one socket at a time ----------

  let current = 0;
  const drafts = {}; // connection settings that aren't saved yet, per socket
  const socketOf = (n) => status?.sockets.find((s) => s.socket === n);
  const deviceName = (s) => (s.device ? s.device.product || s.device.tty : "Empty");

  function showTabs() {
    const tabs = $("[data-socket-tabs]");
    const html = status.sockets.map((s) => `<button class="socket-tab" type="button" data-tab="${s.socket}" aria-pressed="${s.socket === current}">
      <span>Socket ${s.socket}${sessions[s.socket]?.ws ? '<span class="icon" title="Terminal connected">link</span>' : ""}</span>
      <small>${esc(deviceName(s))} · ${MODES[s.settings.mode]}</small>
    </button>`).join("");
    if (tabs.dataset.html === html) return; // keeps the focus on a tab
    const focused = document.activeElement?.dataset?.tab;
    tabs.innerHTML = tabs.dataset.html = html;
    if (focused) tabs.querySelector(`[data-tab="${focused}"]`)?.focus();
  }

  function selectSocket(n) {
    current = n;
    showTabs();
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

  // Data bits, parity and stop bits in one field: 8N1 first, then the other common ones.
  const FORMATS = ["8n1", "8e1", "8o1", "8n2", "7e1", "7o1", "7n1", "7n2", "8e2", "8o2", "7e2", "7o2",
    ...[6, 5].flatMap((b) => ["n", "e", "o"].flatMap((p) => [1, 2].map((st) => `${b}${p}${st}`)))]
    .map((f) => [f, f.toUpperCase()]);
  const FLOWS = [["none", "None"], ["rtscts", "RTS/CTS"]];
  const CLIENTS = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, `Network, ${n} client${n > 1 ? "s" : ""}`]);

  function selectField(name, label, values, value, disabled = []) {
    const options = values.map(([v, text]) =>
      `<option value="${v}"${String(v) === String(value) ? " selected" : ""}${disabled.includes(v) ? " disabled" : ""}>${text}</option>`).join("");
    return `<label class="field"><span>${label}</span><span class="select"><select name="${name}">${options}</select></span></label>`;
  }

  function showConnection() {
    const s = socketOf(current);
    const p = drafts[current] || s.settings;
    const serial = p.mode === "raw" || p.mode === "rfc2217";
    const modes = Object.entries(MODES).map(([value, text]) =>
      [value, value === "esphome" && !status.esphome_installed ? `${text} (not installed)` : text]);
    let html = selectField("mode", "Mode", modes, p.mode, status.esphome_installed ? [] : ["esphome"]);
    if (serial) {
      html += selectField("baud", p.mode === "raw" ? "Baud rate" : "Start baud rate", status.baud_rates.map((b) => [b, b]), p.baud) +
        selectField("format", "Format", FORMATS, `${p.bits}${p.parity}${p.stop}`) +
        selectField("flow", "Flow control", FLOWS, p.flow);
    }
    if (p.mode !== "esphome") {
      html += selectField("reach", "Reachable from", serial ? [...CLIENTS, ["web", "Web terminal only"]] : CLIENTS,
        serial && p.web_only ? "web" : p.max_clients);
    }
    $("[data-conn-fields]").innerHTML = html;
    $("[data-conn-note]").textContent = p.mode === "esphome"
      ? `Home Assistant uses this socket, as the serial proxy "Socket ${current}", and sets the serial settings itself.` : "";
    $("[data-conn-note]").hidden = p.mode !== "esphome";
    showAddress();
    setStatus(connStatus, drafts[current] ? unsavedText(s, p) : "");
  }

  function showAddress() {
    const s = socketOf(current);
    const { mode, web_only: web } = s.settings;
    $("[data-conn-address]").textContent = web && (mode === "raw" || mode === "rfc2217") ? "Web terminal only"
      : mode === "esphome" ? `ESPHome API, port ${s.port}`
        : `${mode === "rfc2217" ? "rfc2217" : "socket"}://${location.hostname}:${s.port}`;
  }

  // ESPHome sockets share a program, and so do USBTMC sockets; the others have a ser2net each.
  function unsavedText(s, p) {
    const modes = [s.settings.mode, p.mode];
    const shared = ["esphome", "usbtmc"].filter((m) => modes.includes(m)).map((m) => MODES[m]);
    return `Not saved yet. Saving disconnects this socket's clients${shared.length ? `, and those of the other ${shared.join(" and ")} sockets` : ""}.`;
  }

  connForm.addEventListener("change", () => {
    const s = socketOf(current);
    const p = { ...(drafts[current] || s.settings) };
    const f = Object.fromEntries(new FormData(connForm));
    p.mode = f.mode;
    if (f.baud) p.baud = Number(f.baud);
    if (f.format) {
      p.bits = Number(f.format[0]);
      p.parity = f.format[1];
      p.stop = Number(f.format[2]);
    }
    if (f.flow) p.flow = f.flow;
    if (f.reach) {
      if (f.reach !== "web") p.max_clients = Number(f.reach);
      if (p.mode !== "usbtmc") p.web_only = f.reach === "web";
    }
    const changed = Object.keys(p).some((k) => p[k] !== s.settings[k]);
    if (changed) drafts[current] = p;
    else delete drafts[current];
    const focused = document.activeElement?.name;
    showConnection();
    if (focused) connForm.elements[focused]?.focus();
  });

  connForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const n = current;
    const p = drafts[n];
    if (!p) return setStatus(connStatus, "Nothing has changed.");
    const session = sessions[n];
    const reconnect = Boolean(session?.ws);
    const button = connForm.querySelector("[type=submit]");
    button.disabled = true;
    setStatus(connStatus, "Saving…");
    let j;
    try {
      j = await (await postJson("/api/settings", { ports: { [n]: p } })).json();
    } catch {
      j = { error: "The gateway doesn't answer." };
    }
    button.disabled = false;
    if (j.ok) delete drafts[n];
    await loadStatus();
    if (current === n) {
      if (j.ok) showConnection();
      showTerminal();
      setStatus(connStatus, j.ok ? "Saved." : j.error, !j.ok);
    }
    if (j.ok && reconnect) session.reconnect(p.mode !== "esphome");
  });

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
        this.info(`connected to socket ${this.n}${speed}`);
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

    // After new connection settings: the old connection is dead or about to be.
    reconnect(again) {
      const old = this.ws;
      if (!again) return this.disconnect();
      this.ws = null;
      old?.close();
      this.restore();
      this.connect();
    }
  }

  function termFocus() {
    const s = session();
    if (!s?.ws || $("[data-page=sockets]").hidden) return;
    if (s.lineMode) input.focus();
    else s.term.focus();
    (s.lineMode ? form : s.screen).scrollIntoView({ block: "nearest" });
  }

  // The socket's screen and settings, or nothing for an ESPHome socket.
  function showTerminal() {
    const s = socketOf(current);
    const esphome = s.settings.mode === "esphome";
    $("[data-term-card]").hidden = esphome;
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
    const flow = !usbtmc && p.flow === "rtscts";
    for (const el of termSettings) el.value = String(s.settings[el.dataset.termSet]);
    $("[data-term-set=eol] [value=none]").disabled = !s.lineMode;
    $("[data-term-set=input]").disabled = usbtmc;
    form.hidden = !s.lineMode;
    input.disabled = $("[data-term-send]").disabled = !connected;
    connectButton.querySelector(".icon").textContent = connected ? "link_off" : "link";
    connectButton.querySelector(".icon + span").textContent = connected ? "Disconnect" : "Connect";
    for (const button of [...lineButtons, bootButton]) {
      button.hidden = usbtmc;
      button.disabled = !connected || (flow && button.dataset.termLine !== "dtr");
    }
    for (const button of lineButtons) {
      const on = s.lines[button.dataset.termLine];
      button.setAttribute("aria-pressed", String(on));
      button.querySelector(".icon").textContent = on ? "toggle_on" : "toggle_off";
    }
    const note = $("[data-term-note]");
    note.hidden = !(connected && flow);
    note.textContent = note.hidden ? "" : "RTS is used for flow control on this socket.";
  }

  // Saved per socket on the gateway; nothing is restarted.
  for (const el of termSettings) {
    el.addEventListener("change", async () => {
      const s = session();
      const name = el.dataset.termSet;
      s.settings[name] = name === "hex" ? el.value === "true" : el.value;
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
    if (s.ws) s.disconnect();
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
      ? row("Sockets", i.sockets.length) + row("USB ports", i.sockets.map(esc).join(", "))
      : row("Sockets", "No hub found yet, so four are shown");
    const stateRow = (state) => {
      const icon = { active: "check_circle", inactive: "pause_circle" }[state] || "error";
      return row("State", `<span class="icon state-icon${icon === "error" ? " is-bad" : ""}">${icon}</span>${esc(state)}`);
    };
    $("[data-ser2net-info]").innerHTML = stateRow(i.ser2net_state) + row("Version", esc(i.ser2net_version || "–")) +
      (i.ser2net_state === "inactive" ? row("", "Runs once per socket in raw TCP or RFC 2217 mode.") : "");
    $("[data-usbtmc-info]").innerHTML = stateRow(i.usbtmc_state) +
      (i.usbtmc_state === "active" ? "" : row("", "Runs while a socket is in USBTMC mode."));
    $("[data-esphome-info]").innerHTML = i.esphome_installed
      ? stateRow(i.esphome_state) + row("Version", esc(i.esphome_version || "–")) +
        (i.esphome_state === "active" ? "" : row("", "Runs while a socket is in ESPHome mode."))
      : row("State", "Not installed") + row("", "Install with <code>setup/install.sh --esphome</code>.");
    loadLog();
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
    setStatus(out, j.ok ? `${status.sockets.length} sockets.` : j.error, !j.ok);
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
    if (page === "terminal" || page === "ports") location.replace("#sockets"); // the pages it replaced
  }

  window.addEventListener("hashchange", onPage);
  loadStatus().then(onPage);
  setInterval(loadStatus, 3000);
})();
