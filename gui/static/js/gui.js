// Serial Gateway pages: status, terminal, port settings, system and account.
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
      ? `<dt>Note</dt><dd>${usbtmc ? "This is a serial device. Pick another mode for it" : "This is a USBTMC instrument. Pick USBTMC mode for it"} in <a href="#ports">Port settings</a>.</dd>`
      : "";
    return `<div class="card">
      <header class="card-header">
        <span class="icon${d ? "" : " is-off"}">${d ? "usb" : "usb_off"}</span>
        <h2>Socket ${s.socket}</h2>
        <span class="card-header-meta">${count ? `${count} client${count > 1 ? "s" : ""}` : ""}</span>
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

    const select = $("[data-term-socket]");
    if (!select.options.length) {
      select.innerHTML = status.sockets.map((s) => `<option value="${s.socket}"></option>`).join("");
    }
    for (const option of select.options) {
      const s = status.sockets[option.value - 1];
      const esphome = s.settings.mode === "esphome";
      option.textContent = `${s.socket} – ${esphome ? "ESPHome" : s.device ? s.device.product || s.device.tty : "empty"}`;
      option.disabled = esphome;
    }
    if (select.selectedOptions[0]?.disabled && !ws) {
      const free = [...select.options].find((o) => !o.disabled);
      if (free) select.value = free.value;
    }
    if (!portsRendered) renderPorts();
  }

  // ---------- Port settings ----------

  let portsRendered = false;

  function selectField(name, values, current, label, size, disabledValues = []) {
    const options = values
      .map(([value, text]) => `<option value="${value}"${String(value) === String(current) ? " selected" : ""}${disabledValues.includes(value) ? " disabled" : ""}>${text}</option>`)
      .join("");
    return `<div class="field${size ? " is-" + size : ""}"><span class="select"><select name="${name}" aria-label="${label}">${options}</select></span></div>`;
  }

  // Data bits, parity and stop bits in one field: 8N1 first, then the other common ones.
  const FORMATS = ["8n1", "8e1", "8o1", "8n2", "7e1", "7o1", "7n1", "7n2", "8e2", "8o2", "7e2", "7o2",
    ...[6, 5].flatMap((b) => ["n", "e", "o"].flatMap((p) => [1, 2].map((st) => `${b}${p}${st}`)))]
    .map((f) => [f, f.toUpperCase()]);

  const FLOWS = [["none", "None"], ["rtscts", "RTS/CTS"]];

  function renderPorts() {
    if (!status) return;
    const bauds = status.baud_rates.map((b) => [b, b]);
    $("[data-ports-rows]").innerHTML = status.sockets.map((s) => {
      const p = s.settings;
      const n = s.socket;
      const modes = Object.entries(MODES).map(([value, text]) =>
        [value, value === "esphome" && !status.esphome_installed ? `${text} (not installed)` : text]);
      return `<tr data-socket="${n}">
        <td>${n}</td>
        <td>${selectField("mode", modes, p.mode, `Socket ${n} mode`, "mode", status.esphome_installed ? [] : ["esphome"])}</td>
        <td>${selectField("baud", bauds, p.baud, `Socket ${n} baud rate`, "wide")}</td>
        <td>${selectField("format", FORMATS, `${p.bits}${p.parity}${p.stop}`, `Socket ${n} data bits, parity and stop bits`, "mid")}</td>
        <td>${selectField("flow", FLOWS, p.flow, `Socket ${n} flow control`, "flow")}</td>
        <td><div class="field"><input name="max_clients" type="number" min="1" max="8" value="${p.max_clients}" aria-label="Socket ${n} max clients"></div></td>
        <td><div class="field"><input name="web_only" type="checkbox"${p.web_only ? " checked" : ""} aria-label="Socket ${n} web terminal only"></div></td>
      </tr>`;
    }).join("");
    for (const row of document.querySelectorAll("[data-ports-rows] tr")) setRowMode(row);
    portsRendered = true;
  }

  // ESPHome sockets take their serial settings from Home Assistant, and USBTMC
  // has none; it does have a maximum number of clients.
  function setRowMode(row) {
    const mode = row.querySelector("[name=mode]").value;
    for (const el of row.querySelectorAll("select:not([name=mode]), input")) {
      el.disabled = mode === "esphome" || (mode === "usbtmc" && el.name !== "max_clients");
      el.closest(".field").classList.toggle("is-unused", el.disabled);
    }
  }

  $("[data-ports-rows]").addEventListener("change", (e) => {
    if (e.target.name === "mode") setRowMode(e.target.closest("tr"));
  });

  $("[data-ports-form]").addEventListener("submit", async (e) => {
    e.preventDefault();
    const ports = {};
    for (const row of document.querySelectorAll("[data-ports-rows] tr")) {
      const p = {};
      for (const el of row.querySelectorAll("select, input")) p[el.name] = el.type === "checkbox" ? el.checked : el.value;
      [p.bits, p.parity, p.stop] = p.format;
      delete p.format;
      ports[row.dataset.socket] = p;
    }
    const out = $("[data-ports-status]");
    setStatus(out, "Saving…");
    const j = await (await postJson("/api/settings", { ports })).json();
    const restarted = new Intl.ListFormat("en").format(j.restarted || []);
    setStatus(out, j.ok ? (restarted ? `Saved, ${restarted} restarted.` : "Saved, nothing to restart.") : j.error, !j.ok);
    portsRendered = false;
    await loadStatus();
  });

  // ---------- Terminal ----------

  // xterm.js (static/vendor/xterm) draws the screen and turns keys into the bytes
  // a terminal sends. In "Every key" mode they go straight to the device; in
  // "Whole lines" mode the field below the screen sends one line at a time.
  const EOL = { cr: "\r", lf: "\n", crlf: "\r\n", none: "" };
  const screen = $("[data-term-screen]");
  const form = $("[data-term-form]");
  const input = $("[data-term-input]");
  const modeSelect = $("[data-term-mode]");
  const eolSelect = $("[data-term-eol]");
  const sizeSelect = $("[data-term-size]");
  const connectButton = $("[data-term-connect]");
  const encoder = new TextEncoder();
  const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(" ") + " ";
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const lineMode = () => modeSelect.value === "lines";
  const hexMode = () => $("[data-term-hex]").checked;
  const eolFor = { keys: "cr", lines: "crlf" };
  let ws = null;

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

  const term = new Terminal({
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim(),
    fontSize: 13,
    scrollback: 5000,
    minimumContrastRatio: 4.5, // keeps yellow and white readable in the light theme
    disableStdin: true,
    theme: termTheme(),
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);

  // The screen can only be measured while its page is shown, so open it then.
  function termResize() {
    if (!screen.clientWidth) return;
    if (!term.element) term.open(screen);
    const fixed = sizeSelect.value !== "fit";
    screen.classList.toggle("is-fixed", fixed);
    if (fixed) term.resize(...sizeSelect.value.split("x").map(Number));
    else fit.fit();
  }

  new ResizeObserver(termResize).observe(screen);
  sizeSelect.addEventListener("change", termResize);

  const updateTheme = () => { term.options.theme = termTheme(); };
  new MutationObserver(updateTheme).observe(document.documentElement, { attributeFilter: ["data-theme"] });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", updateTheme);

  // Keys typed here are for the device, not for the page's own shortcuts (Ctrl+K, /, Esc).
  screen.addEventListener("keydown", (e) => {
    if (!e.metaKey) e.stopPropagation();
  });

  // Ctrl+C copies when text is selected, else it goes to the device. A Mac copies with ⌘C.
  term.attachCustomKeyEventHandler((e) => {
    if (isMac || !e.ctrlKey || e.altKey || e.key.toLowerCase() !== "c" || !term.hasSelection()) return true;
    if (e.type === "keydown") setTimeout(() => term.clearSelection());
    return false;
  });

  const termSend = (bytes) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(bytes);
  };

  term.onData((data) => {
    if (!lineMode()) termSend(encoder.encode(data.replace(/\r/g, EOL[eolSelect.value])));
  });
  term.onBinary((data) => {
    if (!lineMode()) termSend(Uint8Array.from(data, (c) => c.charCodeAt(0)));
  });

  // The gateway's own messages, on a line of their own.
  function termInfo(text) {
    const newline = term.buffer.active.cursorX ? "\r\n" : "";
    term.write(`${newline}\x1b[0;2;3m[${text}]\x1b[0m\r\n`);
  }

  // Leave whatever a full-screen program turned on, but keep the text.
  function termRestore() {
    const alternate = term.buffer.active.type === "alternate" ? "\x1b[?1049l" : "";
    term.write(`${alternate}\x1b[!p\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1006l\x1b[?2004l\x1b[?25h`);
  }

  function setTermMode() {
    const lines = lineMode();
    form.hidden = !lines;
    eolSelect.querySelector("[value=none]").disabled = !lines;
    eolSelect.value = eolFor[modeSelect.value];
    // Simple devices often end a line with LF alone; full-screen programs need it as sent.
    term.options.convertEol = lines;
    term.options.disableStdin = lines || !ws;
  }

  modeSelect.addEventListener("change", () => {
    setTermMode();
    termFocus();
  });
  eolSelect.addEventListener("change", () => { eolFor[modeSelect.value] = eolSelect.value; });

  function termFocus() {
    if (!ws) return;
    if (lineMode()) input.focus();
    else term.focus();
    (lineMode() ? form : screen).scrollIntoView({ block: "nearest" });
  }

  function termState(connected) {
    input.disabled = $("[data-term-send]").disabled = !connected;
    term.options.disableStdin = !connected || lineMode();
    term.options.cursorBlink = connected;
    $("[data-term-socket]").disabled = connected;
    connectButton.querySelector(".icon").textContent = connected ? "link_off" : "link";
    connectButton.querySelector(".icon + span").textContent = connected ? "Disconnect" : "Connect";
  }

  // RTS and DTR: opening the port turns both on, so that is what a new connection
  // shows. Another client on the socket may have changed them.
  const lineButtons = [...document.querySelectorAll("[data-term-line]")];
  const bootButton = $("[data-term-bootloader]");

  function showLines(lines) {
    for (const button of lineButtons) {
      const on = lines[button.dataset.termLine];
      if (on === undefined) continue;
      button.setAttribute("aria-pressed", String(on));
      button.querySelector(".icon").textContent = on ? "toggle_on" : "toggle_off";
    }
  }

  function enableLines(connected) {
    const socket = status?.sockets[$("[data-term-socket]").value - 1];
    const usbtmc = socket?.settings.mode === "usbtmc";
    const flow = !usbtmc && socket?.settings.flow === "rtscts";
    for (const button of [...lineButtons, bootButton]) {
      button.disabled = !connected || usbtmc || (flow && button.dataset.termLine !== "dtr");
    }
    $("[data-term-lines-note]").textContent = connected && flow ? "RTS is used for flow control on this socket." : "";
  }

  const sendCommand = (command, on) => ws?.send(JSON.stringify({ command, on }));

  for (const button of lineButtons) {
    button.addEventListener("click", () =>
      sendCommand(button.dataset.termLine, button.getAttribute("aria-pressed") !== "true"));
  }
  bootButton.addEventListener("click", () => sendCommand("bootloader"));

  connectButton.addEventListener("click", () => {
    if (ws) {
      ws.close();
      return;
    }
    const n = $("[data-term-socket]").value;
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/terminal/${n}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      termState(true);
      enableLines(true);
      const p = status?.sockets[n - 1].settings;
      const usbtmc = p?.mode === "usbtmc";
      if (usbtmc && !lineMode()) {
        modeSelect.value = "lines"; // instruments take whole commands and don't echo
        setTermMode();
      }
      if (!usbtmc) showLines({ rts: true, dtr: true });
      const speed = usbtmc ? ", USBTMC" : p ? `, ${p.mode === "rfc2217" ? "starts at " : ""}${settingsText(p)}` : "";
      termInfo(`connected to socket ${n}${speed}`);
      termFocus();
    };
    ws.onmessage = (e) => {
      if (typeof e.data === "string") {
        try {
          const msg = JSON.parse(e.data);
          if (msg.lines) {
            showLines(msg.lines);
            const text = Object.entries(msg.lines).map(([line, on]) => `${line.toUpperCase()} ${on ? "on" : "off"}`);
            const what = msg.command === "bootloader" ? "Bootloader sequence sent, " : "";
            termInfo(`${what}${text.join(", ")}`);
          } else {
            termInfo(msg.error);
          }
        } catch { /* ignore */ }
        return;
      }
      const bytes = new Uint8Array(e.data);
      term.write(hexMode() ? hex(bytes) : bytes);
    };
    ws.onclose = () => {
      ws = null;
      termState(false);
      enableLines(false);
      showLines({ rts: false, dtr: false });
      termRestore();
      term.write("", () => termInfo("disconnected"));
    };
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!ws) return;
    const text = input.value + EOL[eolSelect.value];
    const bytes = encoder.encode(text);
    termSend(bytes);
    term.write(`\x1b[36m${hexMode() ? hex(bytes) : text.replace(/\r\n?|\n/g, "\r\n")}\x1b[0m`);
    input.value = "";
  });

  $("[data-term-clear]").addEventListener("click", () => {
    term.clear();
    termFocus();
  });

  // Ctrl+W deletes a word in a shell but closes the tab in a browser; ask first.
  window.addEventListener("beforeunload", (e) => {
    if (ws && !lineMode()) e.preventDefault();
  });

  setTermMode();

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
    const active = i.ser2net_state === "active";
    $("[data-ser2net-info]").innerHTML =
      row("State", `<span class="icon state-icon${active ? "" : " is-bad"}">${active ? "check_circle" : "error"}</span>${esc(i.ser2net_state)}`) +
      row("Version", esc(i.ser2net_version));
    const stateRow = (state) => {
      const icon = { active: "check_circle", inactive: "pause_circle" }[state] || "error";
      return row("State", `<span class="icon state-icon${icon === "error" ? " is-bad" : ""}">${icon}</span>${esc(state)}`);
    };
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
    if (page === "ports") {
      portsRendered = false;
      renderPorts();
    }
  }

  window.addEventListener("hashchange", onPage);
  loadStatus().then(onPage);
  setInterval(loadStatus, 3000);
})();
