const root = document.documentElement;
const base = root.dataset.base;
const sidebar = document.querySelector(".sidebar");
const backdrop = document.querySelector(".mobile-backdrop");
const menuButton = document.querySelector(".menu-button");
const closeMenuButton = document.querySelector(".sidebar-close");
const themeButton = document.querySelector(".theme-button");
const dialog = document.querySelector(".search-dialog");
const searchButton = document.querySelector(".search-button");
const searchInput = dialog?.querySelector("input");
const results = dialog?.querySelector(".search-results");
let searchIndex;

const closeMenu = () => {
  document.body.classList.remove("nav-open");
  menuButton?.setAttribute("aria-expanded", "false");
  syncSidebarAccess();
};

const mobileNavigation = matchMedia("(max-width: 860px)");
const syncSidebarAccess = () => {
  sidebar?.toggleAttribute(
    "inert",
    mobileNavigation.matches && !document.body.classList.contains("nav-open"),
  );
};

menuButton?.addEventListener("click", () => {
  const open = document.body.classList.toggle("nav-open");
  menuButton.setAttribute("aria-expanded", String(open));
  syncSidebarAccess();
});
backdrop?.addEventListener("click", closeMenu);
closeMenuButton?.addEventListener("click", closeMenu);
mobileNavigation.addEventListener("change", syncSidebarAccess);
syncSidebarAccess();
sidebar
  ?.querySelectorAll("a")
  .forEach((link) => link.addEventListener("click", closeMenu));

// Groups the reader opened stay open on the next page for this browser tab.
const openGroupsKey = "rehearsal-docs-open-groups";
const openGroups = (() => {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(openGroupsKey) ?? "[]"));
  } catch {
    return new Set();
  }
})();
sidebar?.querySelectorAll("details.sidebar-group").forEach((group) => {
  if (openGroups.has(group.dataset.group)) group.open = true;
  group.addEventListener("toggle", () => {
    if (group.open) openGroups.add(group.dataset.group);
    else openGroups.delete(group.dataset.group);
    try {
      sessionStorage.setItem(openGroupsKey, JSON.stringify([...openGroups]));
    } catch {
      // Storage can be unavailable; the groups still open and close.
    }
  });
});

themeButton?.addEventListener("click", () => {
  root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem("rehearsal-docs-theme", root.dataset.theme);
});

const escapeHtml = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

dialog?.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
});

const scorePage = (page, terms) => {
  const title = page.title.toLowerCase();
  const headings = page.headings.join(" ").toLowerCase();
  const content = page.content.toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (title.includes(term)) score += 12;
    if (headings.includes(term)) score += 5;
    if (content.includes(term)) score += 1;
  }
  return score;
};

// Typing can start before the index arrives; results render once it does.
const renderResults = () => {
  const terms = searchInput.value
    .toLowerCase()
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (terms.length === 0) {
    results.innerHTML =
      '<p class="search-hint">Type a command, concept, or error message.</p>';
    return;
  }
  if (!searchIndex) {
    results.innerHTML = '<p class="search-hint">Loading search…</p>';
    return;
  }
  const matches = searchIndex
    .map((page) => ({ page, score: scorePage(page, terms) }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 8);
  results.innerHTML = matches.length
    ? matches
        .map(
          ({ page }) =>
            `<a href="${page.href}" role="option"><strong>${escapeHtml(page.title)}</strong><span>${escapeHtml(page.description)}</span></a>`,
        )
        .join("")
    : '<p class="search-hint">No match yet. Try a shorter or more general phrase.</p>';
};

const openSearch = async () => {
  dialog?.showModal();
  searchInput?.focus();
  if (!searchIndex) {
    try {
      const response = await fetch(`${base}assets/search-index.json`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      searchIndex = await response.json();
    } catch {
      results.innerHTML =
        '<p class="search-hint">Search could not load. Use the menu to find a page.</p>';
      return;
    }
  }
  renderResults();
};

searchInput?.addEventListener("input", renderResults);
searchButton?.addEventListener("click", openSearch);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeMenu();
  const typing = ["INPUT", "TEXTAREA"].includes(
    document.activeElement?.tagName,
  );
  if (event.key === "/" && !typing) {
    event.preventDefault();
    openSearch();
  }
});

const copyText = async (button, value) => {
  await navigator.clipboard.writeText(value);
  const original = button.textContent;
  button.textContent = "Copied";
  setTimeout(() => {
    button.textContent = original;
  }, 1200);
};

document.querySelectorAll(".copy-code").forEach((button) => {
  button.addEventListener("click", () =>
    copyText(
      button,
      button.closest(".code-frame").querySelector("code").textContent,
    ),
  );
});

document.querySelector(".copy-sample")?.addEventListener("click", (event) => {
  copyText(
    event.currentTarget,
    event.currentTarget.closest(".start-command").querySelector("code")
      .textContent,
  );
});

const headings = [...document.querySelectorAll(".prose h2[id]")];
const outlineLinks = new Map(
  [...document.querySelectorAll(".page-outline a")].map((link) => [
    link.getAttribute("href").slice(1),
    link,
  ]),
);
if (headings.length > 0 && outlineLinks.size > 0) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        outlineLinks.forEach((link) => link.classList.remove("active"));
        outlineLinks.get(entry.target.id)?.classList.add("active");
      }
    },
    { rootMargin: "-18% 0px -72%" },
  );
  headings.forEach((heading) => observer.observe(heading));
}
