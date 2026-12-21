// App shell behaviour: hash-based page switching and the mobile navigation drawer.
//
// A page is a <section class="page" data-page="name"> inside <main>.
// A menu entry is <a class="nav-link" href="#name"> in the sidebar.
// The first page is shown when the hash is empty or unknown.
//
// Loaded as a classic deferred script (not a module) so it also works when index.html
// is opened straight from disk (file://), where browsers block module scripts.

(function () {
  const app = document.querySelector(".app");
  const pages = [...document.querySelectorAll(".page[data-page]")];
  const links = [...document.querySelectorAll(".nav-link[href^='#']")];
  const menuToggle = document.querySelector("[data-menu-toggle]");
  const scrim = document.querySelector(".scrim");
  const navGroups = [...document.querySelectorAll("[data-nav-group]")];
  const baseTitle = document.title;

  function showPage() {
    const name = location.hash.slice(1);
    const page = pages.find((p) => p.dataset.page === name) ?? pages[0];
    if (!page) return;

    for (const p of pages) p.hidden = p !== page;
    for (const link of links) {
      if (link.getAttribute("href") === `#${page.dataset.page}`) {
        link.setAttribute("aria-current", "page");
      } else {
        link.removeAttribute("aria-current");
      }
    }

    // Menu groups: highlight the group of the current page and make sure it is open.
    for (const group of navGroups) {
      const hasActive = Boolean(group.querySelector("[aria-current='page']"));
      group.classList.toggle("has-active", hasActive);
      if (hasActive) setGroupOpen(group, true);
    }

    const heading = page.querySelector("h1");
    document.title = heading ? `${heading.textContent} · ${baseTitle}` : baseTitle;
    document.querySelector(".main").scrollTop = 0;
    setNavOpen(false);
  }

  // ---------- Menu groups ----------
  // <li data-nav-group><button class="nav-group-toggle" aria-expanded aria-controls="id">…</button><ul id="id" hidden>…</ul></li>

  function setGroupOpen(group, open) {
    const toggle = group.querySelector(".nav-group-toggle");
    document.getElementById(toggle.getAttribute("aria-controls")).hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }

  for (const group of navGroups) {
    group.querySelector(".nav-group-toggle").addEventListener("click", (e) => {
      setGroupOpen(group, e.currentTarget.getAttribute("aria-expanded") !== "true");
    });
  }

  function setNavOpen(open) {
    app.classList.toggle("nav-open", open);
    menuToggle?.setAttribute("aria-expanded", String(open));
  }

  menuToggle?.addEventListener("click", () => setNavOpen(!app.classList.contains("nav-open")));
  scrim?.addEventListener("click", () => setNavOpen(false));

  // ---------- Dropdown menus ----------
  // Markup: <div data-dropdown><button data-dropdown-toggle>…</button><div class="dropdown-menu" hidden>…</div></div>

  function closeDropdowns(except) {
    for (const dropdown of document.querySelectorAll("[data-dropdown]")) {
      if (dropdown === except) continue;
      dropdown.querySelector(".dropdown-menu").hidden = true;
      dropdown.querySelector("[data-dropdown-toggle]").setAttribute("aria-expanded", "false");
    }
  }

  function menuItems(dropdown) {
    return [...dropdown.querySelectorAll("[role='menuitem']")];
  }

  document.addEventListener("click", (e) => {
    const toggle = e.target.closest("[data-dropdown-toggle]");
    if (toggle) {
      const dropdown = toggle.closest("[data-dropdown]");
      const menu = dropdown.querySelector(".dropdown-menu");
      const open = menu.hidden;
      closeDropdowns(dropdown);
      menu.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open && e.detail === 0) menuItems(dropdown)[0]?.focus(); // opened from the keyboard
      return;
    }
    // Clicking outside, or on an item, closes the menu.
    closeDropdowns(e.target.closest(".dropdown-menu") && !e.target.closest("[role='menuitem']")
      ? e.target.closest("[data-dropdown]")
      : null);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const open = document.querySelector("[data-dropdown] .dropdown-menu:not([hidden])");
      if (open) {
        closeDropdowns();
        open.closest("[data-dropdown]").querySelector("[data-dropdown-toggle]").focus();
      } else {
        setNavOpen(false);
      }
      return;
    }

    // Arrow keys move between items in an open menu.
    const dropdown = e.target.closest?.("[data-dropdown]");
    if (!dropdown || dropdown.querySelector(".dropdown-menu").hidden) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = menuItems(dropdown);
    const step = e.key === "ArrowDown" ? 1 : -1;
    const index = items.indexOf(document.activeElement);
    items[(index + step + items.length) % items.length]?.focus();
  });

  // ---------- Start ----------

  window.addEventListener("hashchange", showPage);
  document.addEventListener("auth-change", () => {
    closeDropdowns();
    showPage();
  });
  showPage();
})();
