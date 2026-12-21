// Search in the top bar. The template searches its own pages: titles first, then page text.
// A real app can replace search() with a call to its backend and keep the rest.
//
// Keys: Ctrl/⌘ K or "/" focuses the field, arrow keys move through results,
// Enter opens the selected one, Escape closes.
// On phones the field is hidden behind a search icon and covers the top bar when opened.

(function () {
  const root = document.querySelector("[data-search]");
  if (!root) return;

  const topbar = root.closest(".topbar");
  const input = root.querySelector("[data-search-input]");
  const results = root.querySelector("[data-search-results]");
  const shortcut = root.querySelector("[data-search-shortcut]");
  const openButton = document.querySelector("[data-search-open]");
  const closeButton = root.querySelector("[data-search-close]");
  const MAX_RESULTS = 8;

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  if (shortcut) shortcut.textContent = isMac ? "⌘ K" : "Ctrl K";

  // Index every page once: its title, menu group (breadcrumb), icon and text.
  const index = [...document.querySelectorAll(".page[data-page]")].map((page) => {
    const name = page.dataset.page;
    const link = document.querySelector(`.nav-link[href="#${name}"]`);
    const group = page.querySelector(".breadcrumb")?.textContent.trim() || "";
    const groupIcon = link?.closest("[data-nav-group]")?.querySelector(".nav-group-toggle .icon")?.textContent;
    return {
      name,
      title: page.querySelector("h1")?.textContent.trim() || name,
      group,
      icon:
        link?.querySelector(".icon")?.textContent ||
        groupIcon ||
        document.querySelector(`.dropdown-item[href="#${name}"] .icon`)?.textContent ||
        "article",
      text: page.textContent.replace(/\s+/g, " ").toLowerCase(),
    };
  });

  let items = [];
  let selected = -1;

  function search(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const inTitle = index.filter((p) => p.title.toLowerCase().includes(q) || p.group.toLowerCase().includes(q));
    const inText = index.filter((p) => !inTitle.includes(p) && p.text.includes(q));
    return [...inTitle, ...inText].slice(0, MAX_RESULTS);
  }

  function render() {
    const query = input.value;
    items = search(query);
    selected = items.length ? 0 : -1;
    results.replaceChildren();

    if (!query.trim()) {
      setOpen(false);
      return;
    }

    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "search-empty";
      empty.textContent = `No results for “${query.trim()}”`;
      results.append(empty);
    }

    items.forEach((item, i) => {
      const li = document.createElement("li");
      li.className = "search-result";
      li.id = `search-result-${i}`;
      li.setAttribute("role", "option");
      li.innerHTML = '<span class="icon"></span><span><span></span><small></small></span>';
      li.querySelector(".icon").textContent = item.icon;
      li.querySelector("span:last-child > span").textContent = item.title;
      li.querySelector("small").textContent = item.group || "Page";
      li.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the field
      li.addEventListener("click", () => go(item));
      results.append(li);
    });

    setOpen(true);
    highlight();
  }

  function highlight() {
    [...results.querySelectorAll(".search-result")].forEach((li, i) => {
      li.setAttribute("aria-selected", String(i === selected));
      if (i === selected) li.scrollIntoView({ block: "nearest" });
    });
    if (selected >= 0) input.setAttribute("aria-activedescendant", `search-result-${selected}`);
    else input.removeAttribute("aria-activedescendant");
  }

  function setOpen(open) {
    results.hidden = !open;
    input.setAttribute("aria-expanded", String(open));
  }

  function go(item) {
    location.hash = item.name;
    close();
  }

  function close() {
    input.value = "";
    setOpen(false);
    topbar.classList.remove("search-active");
    input.blur();
  }

  input.addEventListener("input", render);
  input.addEventListener("focus", () => input.value && render());
  input.addEventListener("blur", () => setOpen(false));

  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!items.length) return;
      e.preventDefault();
      selected = (selected + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      highlight();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (items[selected]) go(items[selected]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });

  function openSearch() {
    topbar.classList.add("search-active");
    input.focus();
    input.select();
  }

  openButton?.addEventListener("click", openSearch);
  closeButton?.addEventListener("click", close);

  // Ctrl/⌘ K anywhere, or "/" when not typing in another field
  document.addEventListener("keydown", (e) => {
    const typing = e.target.closest?.("input, textarea, select, [contenteditable]");
    if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
      if (document.documentElement.dataset.auth === "out") return;
      e.preventDefault();
      openSearch();
    }
  });
})();
