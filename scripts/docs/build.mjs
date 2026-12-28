import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked, TextRenderer } from "marked";
import { checkSiteLinks } from "./links.mjs";
import {
  groupForPage,
  groups,
  pageBySlug,
  pages,
  site as defaultSite,
} from "./site.mjs";

const defaultRepositoryRoot = fileURLToPath(new URL("../..", import.meta.url));

// A custom preview output is created exclusively; it can never erase an existing
// directory or checkout.
export const buildDocs = async (options = {}) => {
  const repositoryRoot = options.repositoryRoot ?? defaultRepositoryRoot;
  const docsRoot = options.docsRoot ?? join(repositoryRoot, "docs");
  const outputRoot = options.outputRoot ?? join(repositoryRoot, ".docs-site");
  const site = { ...defaultSite, ...options.site };
  const requestedBase =
    options.base ?? process.env.REHEARSAL_DOCS_BASE ?? "/rehearsal-db/";
  if (!/^\/(?:[A-Za-z0-9_-]+\/)*$/u.test(requestedBase)) {
    throw new Error(
      "Documentation base must be a root-relative directory path.",
    );
  }
  const baseSegments = requestedBase.split("/").filter(Boolean);
  const base = baseSegments.length === 0 ? "/" : `/${baseSegments.join("/")}/`;

  const escapeHtml = (value) =>
    String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");

  const stripHtml = (value) =>
    String(value)
      .replaceAll(/<[^>]*>/gu, " ")
      .replaceAll(/\s+/gu, " ")
      .trim();

  const slugify = (value) =>
    stripHtml(value)
      .toLowerCase()
      .replaceAll(/[^a-z0-9\s-]/gu, "")
      .trim()
      .replaceAll(/\s+/gu, "-")
      .replaceAll(/-+/gu, "-");

  const hrefFor = (slug) => `${base}${slug ? `${slug}/` : ""}`;
  const canonicalFor = (slug) => new URL(slug ? `${slug}/` : "", site.url).href;

  const sourceToPage = new Map(pages.map((page) => [page.source, page]));

  const rewriteHref = (href) => {
    if (!href || /^(?:[a-z]+:|#|\/)/iu.test(href)) return href;
    const [path, hash] = href.split("#", 2);
    if (!path.endsWith(".md")) return href;
    const page =
      path === "README.md" ? pageBySlug.get("") : sourceToPage.get(path);
    if (!page) return href;
    return `${hrefFor(page.slug)}${hash ? `#${hash}` : ""}`;
  };

  const renderMarkdown = (source) => {
    const headings = [];
    const usedIds = new Map();
    const marked = new Marked({ gfm: true });
    marked.use({
      renderer: {
        heading({ tokens, depth }) {
          const content = this.parser.parseInline(tokens);
          // Derive labels before HTML escaping; preserve the existing anchor IDs.
          const text = stripHtml(
            this.parser.parseInline(tokens, new TextRenderer()),
          );
          const baseId = slugify(content) || "section";
          const occurrence = usedIds.get(baseId) ?? 0;
          usedIds.set(baseId, occurrence + 1);
          const id = occurrence === 0 ? baseId : `${baseId}-${occurrence + 1}`;
          if (depth >= 2 && depth <= 3) {
            headings.push({ id, depth, text });
          }
          return `<h${depth} id="${id}">${content}<a class="heading-anchor" href="#${id}" aria-label="Link to ${escapeHtml(text)}">#</a></h${depth}>`;
        },
        link({ href, title, tokens }) {
          const destination = rewriteHref(href);
          const content = this.parser.parseInline(tokens);
          const external = /^https?:/iu.test(destination);
          return `<a href="${escapeHtml(destination)}"${title ? ` title="${escapeHtml(title)}"` : ""}${external ? ' target="_blank" rel="noreferrer"' : ""}>${content}${external ? '<span class="external-mark" aria-hidden="true">↗</span>' : ""}</a>`;
        },
        // A bullet list whose every item is "**[Label](page.md)** — what it
        // is" renders as clickable choice cards. GitHub shows the same source
        // as an ordinary list. Any other list keeps the default rendering.
        list(token) {
          if (token.ordered || token.items.length === 0) return false;
          const cards = token.items.map((item) => {
            const [block, ...extra] = item.tokens;
            if (item.task || extra.length > 0 || !block?.tokens) return null;
            if (block.type !== "text" && block.type !== "paragraph")
              return null;
            const [strong, first, ...rest] = block.tokens;
            const link = strong?.tokens?.[0];
            if (
              strong?.type !== "strong" ||
              strong.tokens.length !== 1 ||
              link?.type !== "link" ||
              first?.type !== "text" ||
              !/^\s+—(?:\s|$)/u.test(first.text) ||
              rest.some((token) => token.type === "link")
            )
              return null;
            const destination = rewriteHref(link.href);
            const external = /^https?:/iu.test(destination);
            // The description may start with code, as in " — `.sql` files".
            const text = first.text.replace(/^\s+—\s*/u, "");
            const description = this.parser
              .parseInline([
                { ...first, raw: text, text, tokens: undefined },
                ...rest,
              ])
              .trim();
            if (!description) return null;
            return `<li><a class="choice-card" href="${escapeHtml(destination)}"${external ? ' target="_blank" rel="noreferrer"' : ""}><strong>${this.parser.parseInline(link.tokens)}</strong><span>${description}</span></a></li>`;
          });
          if (cards.some((card) => card === null)) return false;
          return `<ul class="choice-cards">${cards.join("")}</ul>\n`;
        },
        code({ text, lang }) {
          const language = String(lang ?? "text").split(/\s/u)[0];
          return `<div class="code-frame"><div class="code-label">${escapeHtml(language)}</div><button class="copy-code" type="button">Copy</button><pre><code class="language-${escapeHtml(language)}">${escapeHtml(text)}</code></pre></div>`;
        },
      },
    });
    return { html: marked.parse(source), headings };
  };

  const icon = (name) => {
    const paths = {
      menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
      search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.2 4.2"/>',
      sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.65 17.65l1.42 1.42M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.65 6.35l1.42-1.42"/>',
      github:
        '<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3.3-.4 6.8-1.6 6.8-7A5.4 5.4 0 0 0 19.4 4 5 5 0 0 0 19.3.5S18.2.1 15 2a13.4 13.4 0 0 0-7 0C4.8.1 3.7.5 3.7.5A5 5 0 0 0 3.6 4a5.4 5.4 0 0 0-1.4 3.7c0 5.4 3.5 6.6 6.8 7A4.8 4.8 0 0 0 8 18v4"/><path d="M8 19c-3 .9-3-1.5-4-2"/>',
      arrow: '<path d="M5 12h14M14 7l5 5-5 5"/>',
      close: '<path d="m6 6 12 12M18 6 6 18"/>',
    };
    return `<svg class="icon icon-${name}" viewBox="0 0 24 24" aria-hidden="true">${paths[name]}</svg>`;
  };

  // Each group is a native disclosure, so it works with a keyboard and without
  // script. The group holding the current page starts open.
  const renderSidebar = (activeSlug) =>
    groups
      .map(
        (
          group,
        ) => `<details class="sidebar-group" data-group="${escapeHtml(group.label)}"${group.pages.includes(activeSlug) ? " open" : ""}>
        <summary>${escapeHtml(group.label)}</summary>
        <div class="sidebar-links">
        ${group.pages
          .map((slug) => {
            const page = pageBySlug.get(slug);
            return `<a href="${hrefFor(slug)}"${slug === activeSlug ? ' class="active" aria-current="page"' : ""}>${escapeHtml(page.shortTitle ?? page.title)}</a>`;
          })
          .join("")}
        </div>
      </details>`,
      )
      .join("");

  const renderOutline = (headings) => {
    if (headings.length === 0) return "";
    return `<aside class="page-outline" aria-label="On this page">
    <p>On this page</p>
    ${headings
      .filter((heading) => heading.depth === 2)
      .map(
        (heading) => `<a href="#${heading.id}">${escapeHtml(heading.text)}</a>`,
      )
      .join("")}
  </aside>`;
  };

  const renderHeader = () => `<header class="site-header">
  <div class="header-inner">
    <button class="icon-button menu-button" type="button" aria-label="Open navigation" aria-expanded="false">${icon("menu")}</button>
    <a class="brand" href="${base}">
      <img class="brand-mark-light" src="${base}assets/logo-mark.svg" width="38" height="38" alt="" />
      <img class="brand-mark-dark" src="${base}assets/rehearsal-mark-on-dark.svg" width="38" height="38" alt="" />
      <span>rehearsal</span><small>${site.version}</small>
    </a>
    <nav class="top-nav" aria-label="Primary navigation">
      <a href="${hrefFor("getting-started")}">Start</a>
      <a href="${hrefFor("capabilities")}">Capabilities</a>
      <a href="${hrefFor("baselines")}">Safety</a>
      <a href="${hrefFor("commands")}">Reference</a>
      <a href="${hrefFor("roadmap")}">Roadmap</a>
    </nav>
    <div class="header-actions">
      <button class="search-button" type="button" aria-label="Search documentation" aria-haspopup="dialog">${icon("search")}<span>Search</span><kbd>/</kbd></button>
      <button class="icon-button theme-button" type="button" aria-label="Switch color theme">${icon("sun")}</button>
      <a class="icon-button github-button" href="${site.repository}" aria-label="Rehearsal on GitHub">${icon("github")}</a>
    </div>
  </div>
</header>`;

  const renderHero = () => `<section class="hero">
  <div class="hero-copy">
    <p class="eyebrow"><span></span> Rehearsal: test database migrations before you deploy</p>
    <h1>Your migration passed.<br/><em>Production still might not.</em></h1>
    <p class="hero-lede">Testing a migration on an empty database misses the rows that break it. Rehearsal loads sample rows you review into a throwaway local database, applies your migrations in order and runs your tests, all on your own computer.</p>
    <a class="download-count" href="${site.package}" target="_blank" rel="noreferrer">
      <img src="${site.downloadsBadge}" alt="Monthly downloads of @rehearsal-db/core from npm" />
    </a>
    <div class="hero-proof" aria-label="Rehearsal workflow">
      <span>✓ Safe sample data</span><span>✓ Migrations you approve</span><span>✓ Your own tests</span>
    </div>
  </div>
  <div class="hero-art" aria-hidden="true">
    <img src="${base}assets/hero-stage.svg" alt="" />
  </div>
</section>
<section class="start-choices" aria-labelledby="start-choices-title">
  <h2 id="start-choices-title">Choose how to start</h2>
  <ul>
    <li class="start-choice start-sample">
      <h3>Try a sample</h3>
      <p>Run the bundled SQLite example. You don't need a project or Docker.</p>
      <div class="start-command"><code>npx @rehearsal-db/core try</code><button type="button" class="copy-sample" aria-label="Copy the sample command">Copy</button></div>
      <p class="start-note">Needs a <a href="${hrefFor("sqlite")}#requirements">supported Node.js 24 or 26 build</a> with <code>lsof</code> and <code>ps</code>, on macOS, Linux or Windows inside WSL 2.</p>
      <a class="start-link" href="${hrefFor("commands")}#try-a-sample-rehearsal">What the sample does ${icon("arrow")}</a>
    </li>
    <li class="start-choice">
      <h3>Set up my project</h3>
      <p>Install Core in your project, then follow the terminal guide to your first result.</p>
      <a class="button primary" href="${hrefFor("getting-started")}">Set up my project ${icon("arrow")}</a>
    </li>
    <li class="start-choice">
      <h3>Use VS Code</h3>
      <p>Install the free Starter extension and follow <strong>Next best step</strong> on its dashboard.</p>
      <a class="button secondary" href="${hrefFor("vscode")}">Use VS Code ${icon("arrow")}</a>
    </li>
  </ul>
</section>
<section class="migration-story" aria-labelledby="migration-story-title">
  <p class="eyebrow">One migration. Two very different outcomes.</p>
  <h2 id="migration-story-title">An empty table passes. Your existing rows don't.</h2>
  <p class="story-intro">You make an email column required. Your local database has no rows, so the migration passes. But older accounts still have missing emails.</p>
  <pre aria-label="Example PostgreSQL migration"><code>ALTER TABLE accounts ALTER COLUMN email SET NOT NULL;</code></pre>
  <ol class="story-steps">
    <li>
      <span class="story-label">01 · The surprise</span>
      <h3>Find out during deployment</h3>
      <p>On a database containing those older accounts, PostgreSQL rejects the change: the column still contains null values. Now you're fixing a migration during a release.</p>
    </li>
    <li>
      <span class="story-label">02 · The rehearsal path</span>
      <h3>Catch it in a disposable database</h3>
      <p>Include an account with a missing email in your sample data. Rehearsal loads it into a throwaway local database and applies the migration there. The same failure happens, before deployment.</p>
    </li>
    <li>
      <span class="story-label">03 · Fix, reset, repeat</span>
      <h3>Test the change and your app</h3>
      <p>Decide how your app should handle older accounts, update the migration and rehearse again from the same starting data. Run your tests and try the app yourself before releasing.</p>
    </li>
  </ol>
  <p class="story-limit">An illustrative PostgreSQL example. A rehearsal can only catch cases your sample data and tests include, so choose rows that exercise the change: duplicate values before a unique constraint, a row whose parent is missing before a foreign key. Passing is evidence, not a guarantee.</p>
  <a class="button secondary" href="${hrefFor("tutorial")}">Try the hands-on tutorial ${icon("arrow")}</a>
</section>`;

  const renderPager = (page) => {
    const index = pages.findIndex(({ slug }) => slug === page.slug);
    const previous = index > 0 ? pages[index - 1] : null;
    const next = index < pages.length - 1 ? pages[index + 1] : null;
    return `<nav class="page-pager" aria-label="Documentation pages">
    ${previous ? `<a class="pager previous" href="${hrefFor(previous.slug)}"><span>← Previous</span><strong>${escapeHtml(previous.shortTitle ?? previous.title)}</strong></a>` : "<span></span>"}
    ${next ? `<a class="pager next" href="${hrefFor(next.slug)}"><span>Next →</span><strong>${escapeHtml(next.shortTitle ?? next.title)}</strong></a>` : ""}
  </nav>`;
  };

  const renderSearch = () => `<dialog class="search-dialog">
  <form method="dialog" class="search-shell">
    <div class="search-field">${icon("search")}<input type="search" autocomplete="off" placeholder="Search the docs…" aria-label="Search documentation"/><button value="close" aria-label="Close search">Esc</button></div>
    <div class="search-results" role="listbox"><p class="search-hint">Type a command, concept, or error message.</p></div>
  </form>
</dialog>`;

  const renderPage = ({ page, content, headings }) => {
    const group = groupForPage(page.slug);
    const home = page.slug === "";
    const pageTitle = home ? site.homeTitle : `${page.title} · ${site.name}`;
    const canonicalUrl = canonicalFor(page.slug);
    const articleContent = home
      ? content.replace(/^<h1[^>]*>[\s\S]*?<\/h1>/u, "")
      : content;
    return `<!doctype html>
<html lang="en" data-base="${base}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="${escapeHtml(page.description)}" />
  <meta name="theme-color" content="#1c2a34" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="${escapeHtml(site.name)}" />
  <meta property="og:title" content="${escapeHtml(pageTitle)}" />
  <meta property="og:description" content="${escapeHtml(page.description)}" />
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />
  <meta property="og:image" content="${escapeHtml(new URL("assets/rehearsal-link-preview-1200x630.png", site.url).href)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="The Rehearsal logo with its tagline, Safer changes. Brighter deploys." />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />
  <link rel="sitemap" type="application/xml" href="${escapeHtml(new URL("sitemap.xml", site.url).href)}" />
  <title>${escapeHtml(pageTitle)}</title>
  <link rel="icon" href="${base}assets/favicon.svg" type="image/svg+xml" />
  <link rel="apple-touch-icon" href="${base}assets/apple-touch-icon-180.png" sizes="180x180" />
  <link rel="stylesheet" href="${base}assets/site.css" />
  <script>document.documentElement.dataset.theme = localStorage.getItem("rehearsal-docs-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");</script>
</head>
<body class="${home ? "home" : "doc-page"}">
  <a class="skip-link" href="#content">Skip to content</a>
  ${renderHeader()}
  <div class="mobile-backdrop"></div>
  <aside class="sidebar" aria-label="Documentation navigation">
    <button class="sidebar-close icon-button" type="button" aria-label="Close navigation">${icon("close")}</button>
    <div class="sidebar-intro"><span>Documentation</span><strong>Find your next step</strong></div>
    ${renderSidebar(page.slug)}
    <a class="sidebar-support" href="${site.supportUrl ?? `${site.repository}/issues`}">Need help? <span>Open an issue ↗</span></a>
  </aside>
  <main id="content" class="page-shell">
    ${home ? renderHero() : `<div class="breadcrumb"><a href="${base}">Docs</a><span>/</span><span>${escapeHtml(group?.label ?? "Reference")}</span></div>`}
    <div class="content-grid">
      <article class="prose${home ? " home-prose" : ""}">${articleContent}${renderPager(page)}</article>
      ${home ? "" : renderOutline(headings)}
    </div>
    <footer class="site-footer"><p>Built for careful changes and calm launches.</p><div>${site.documentationSource === false ? "" : `<a href="${site.repository}/edit/main/docs/${page.source}">Edit this page ↗</a>`}${site.securityUrl ? `<a href="${site.securityUrl}">Report a security concern ↗</a>` : ""}<a href="${base}sitemap.xml">Sitemap</a><a href="${site.repository}">GitHub ↗</a></div></footer>
  </main>
  ${renderSearch()}
  <script type="module" src="${base}assets/site.js"></script>
</body>
</html>`;
  };

  const ensureParent = async (path) =>
    mkdir(dirname(path), { recursive: true });

  const copyAsset = async (source, destination) => {
    await ensureParent(destination);
    await copyFile(source, destination);
  };

  if (options.outputRoot !== undefined) {
    await mkdir(outputRoot);
  } else {
    await rm(outputRoot, { recursive: true, force: true });
    await mkdir(outputRoot, { recursive: true });
  }
  const searchIndex = [];
  for (const page of pages) {
    const source = await readFile(join(docsRoot, page.source), "utf8");
    const { html, headings } = renderMarkdown(source);
    const destination = join(
      outputRoot,
      page.slug ? join(page.slug, "index.html") : "index.html",
    );
    await ensureParent(destination);
    await writeFile(
      destination,
      renderPage({ page, content: html, headings }),
      "utf8",
    );
    searchIndex.push({
      title: page.title,
      description: page.description,
      href: hrefFor(page.slug),
      headings: headings.map(({ text }) => text),
      content: stripHtml(html),
    });
  }

  const assets = join(outputRoot, "assets");
  await mkdir(join(assets, "fonts"), { recursive: true });
  for (const filename of [
    "site.css",
    "site.js",
    "logo.svg",
    "logo-mark.svg",
    "rehearsal-mark-on-dark.svg",
    "favicon.svg",
    "apple-touch-icon-180.png",
    "rehearsal-link-preview-1200x630.png",
    "hero-stage.svg",
  ]) {
    await copyAsset(join(docsRoot, "site", filename), join(assets, filename));
  }
  const fonts = [
    [
      "@fontsource-variable/fraunces/files/fraunces-latin-wonk-normal.woff2",
      "fraunces-wonk.woff2",
    ],
    [
      "@fontsource-variable/fraunces/files/fraunces-latin-wght-italic.woff2",
      "fraunces-italic.woff2",
    ],
    [
      "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2",
      "dm-sans.woff2",
    ],
    [
      "@fontsource-variable/dm-sans/files/dm-sans-latin-wght-italic.woff2",
      "dm-sans-italic.woff2",
    ],
  ];
  for (const [source, destination] of fonts) {
    await copyAsset(
      join(repositoryRoot, "node_modules", source),
      join(assets, "fonts", destination),
    );
  }
  for (const family of ["fraunces", "dm-sans"]) {
    await copyAsset(
      join(
        repositoryRoot,
        "node_modules",
        "@fontsource-variable",
        family,
        "LICENSE",
      ),
      join(assets, "fonts", `${family}-LICENSE.txt`),
    );
  }
  await writeFile(
    join(assets, "search-index.json"),
    `${JSON.stringify(searchIndex)}\n`,
  );
  await writeFile(
    join(outputRoot, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(({ slug }) => `  <url><loc>${escapeHtml(canonicalFor(slug))}</loc></url>`).join("\n")}\n</urlset>\n`,
    "utf8",
  );
  await writeFile(join(outputRoot, ".nojekyll"), "", "utf8");
  return { outputRoot, pages: pages.length, base };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await buildDocs();
  // Publication uploads this output only when the build succeeds, so a broken
  // link stops the deployment instead of reaching readers.
  const problems = await checkSiteLinks({
    outputRoot: result.outputRoot,
    base: result.base,
    repositoryRoot: defaultRepositoryRoot,
    repository: defaultSite.repository,
  });
  if (problems.length > 0) {
    console.error(
      `Found ${problems.length} broken documentation link(s):\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
    process.exitCode = 1;
  } else {
    console.log(
      `Built ${result.pages} documentation pages in ${result.outputRoot} (base ${result.base}); every link resolves.`,
    );
  }
}
