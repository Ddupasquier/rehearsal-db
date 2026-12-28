import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CORE_VERSION as setupHelperCoreVersion } from "../../installers/shared/setup.mjs";
import { buildDocs as buildPublicDocs } from "../../scripts/docs/build.mjs";
import { checkSiteLinks } from "../../scripts/docs/links.mjs";
import { groups, pageBySlug, pages, site } from "../../scripts/docs/site.mjs";

const repositoryRoot = process.cwd();
// The Markdown files npm ships, from package.json's allowlist.
const shippedMarkdown = async () => {
  const { files } = JSON.parse(
    await readFile(join(repositoryRoot, "package.json"), "utf8"),
  );
  const excluded = new Set(
    files
      .filter((entry) => entry.startsWith("!"))
      .map((entry) => entry.slice(1)),
  );
  const guides = (await readdir(join(repositoryRoot, "docs")))
    .filter((file) => file.endsWith(".md"))
    .map((file) => `docs/${file}`);
  return [
    ...files.filter((entry) => entry.endsWith(".md") && !/[!*]/u.test(entry)),
    ...(files.includes("docs/*.md") ? guides : []),
  ].filter((file) => !excluded.has(file));
};
const versionParts = (version) =>
  version.split(/[.-]/u).slice(0, 3).map(Number);
const atMost = (version, limit) => {
  const [a, b] = [versionParts(version), versionParts(limit)];
  const index = a.findIndex((part, position) => part !== b[position]);
  return index === -1 || a[index] < b[index];
};
let ownedOutput;
let builds = 0;
beforeAll(async () => {
  ownedOutput = await mkdtemp(join(tmpdir(), "documentation-site-"));
});
afterAll(async () => {
  if (ownedOutput) await rm(ownedOutput, { recursive: true, force: true });
});
// Unit builds must not create/change a shared checkout output while another
// worker is checking exact project ancestry. Production defaults are unchanged.
const buildDocs = (options = {}) =>
  buildPublicDocs({
    outputRoot: join(ownedOutput, `site-${++builds}`),
    ...options,
  });

describe("documentation site", () => {
  it("keeps visible reciprocal GitHub and npm links in the shared package README", async () => {
    const [readme, manifest] = await Promise.all([
      readFile(join(repositoryRoot, "README.md"), "utf8"),
      readFile(join(repositoryRoot, "package.json"), "utf8"),
    ]);
    const metadata = JSON.parse(manifest);
    const introduction = readme.split(/^## /mu)[0];
    const textLinks = [
      ...introduction.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/gu),
    ].map(([, href, label]) => ({ href, label }));

    expect(textLinks).toContainEqual({
      href: site.repository,
      label: "Source on GitHub",
    });
    expect(textLinks).toContainEqual({
      href: site.package,
      label: "View on npm",
    });
    expect(textLinks).toContainEqual({
      href: new URL("vscode/", site.url).href,
      label: "Free VS Code Starter",
    });
    expect(site.package).toBe(`https://www.npmjs.com/package/${metadata.name}`);
    expect(metadata.repository.type).toBe("git");
    expect(metadata.repository.url).toBe(`git+${site.repository}.git`);
    expect(metadata.bugs.url).toBe(`${site.repository}/issues`);
    expect(metadata.homepage).toBe(site.url);
    expect(metadata.files).toContain("README.md");
  });

  it("opens the package README with the animated banner from main, which npm shows too", async () => {
    const readme = await readFile(join(repositoryRoot, "README.md"), "utf8");
    const introduction = readme.split(/^## /mu)[0];

    expect(introduction).toMatch(
      /<img src="https:\/\/raw\.githubusercontent\.com\/Ddupasquier\/rehearsal-db\/main\/docs\/assets\/github-banner\.gif" width="600" alt="[^"]+" \/>/u,
    );
    expect(introduction).toContain('<h1 align="center">Rehearsal</h1>');
    expect(introduction).toContain('alt="npm version"');
    await access(join(repositoryRoot, "docs/assets/github-banner.gif"));
  });

  it("places every page in exactly one task-based navigation group", () => {
    const navigationSlugs = groups.flatMap((group) => group.pages);
    expect(navigationSlugs).toHaveLength(pages.length);
    expect(new Set(navigationSlugs).size).toBe(pages.length);
    expect(new Set(navigationSlugs)).toEqual(
      new Set(pages.map((page) => page.slug)),
    );
    for (const slug of navigationSlugs) expect(pageBySlug.has(slug)).toBe(true);
  });

  it("keeps maintainer instructions out of the user site", async () => {
    expect(groups.map((group) => group.label)).toEqual([
      "Getting started",
      "Walkthroughs",
      "Everyday use",
      "Data and safety",
      "Reference",
    ]);
    const published = groups.flatMap((group) => group.pages);
    expect(published).toContain("updating");
    // The compatibility promise serves API consumers; it stays published.
    expect(published).toContain("stability");
    for (const slug of ["architecture", "releasing"])
      expect(pageBySlug.has(slug)).toBe(false);
    const [updating, publishing] = await Promise.all([
      readFile(join(repositoryRoot, "docs/updating.md"), "utf8"),
      readFile(join(repositoryRoot, "docs/releasing.md"), "utf8"),
    ]);
    expect(updating).toContain(
      "npm install --save-dev --save-exact @rehearsal-db/core@",
    );
    expect(updating).not.toContain("npm publish");
    for (const question of [
      "What changed?",
      "Is my environment supported?",
      "How do I update?",
      "Breaking changes or known limitations?",
      "Where can I verify the package's origin?",
    ]) {
      expect(updating).toContain(`## ${question}`);
    }
    expect(updating).toContain("Do not delete keys, baselines or sandbox data");
    expect(updating).toContain("does not authorize\nproduction access");
    expect(updating).not.toContain("bypass_actors");
    expect(updating).not.toContain("owner attestation");
    expect(publishing).toContain("# Maintainers: publishing Rehearsal");
    expect(publishing).toContain(
      "Audience: Rehearsal maintainers publishing a release.",
    );
    expect(publishing).toContain("updating.md");
  });

  it("builds every declared Markdown page and searchable route", async () => {
    const result = await buildDocs();
    expect(result.pages).toBe(pages.length);
    const updatesHtml = await readFile(
      join(result.outputRoot, "updating/index.html"),
      "utf8",
    );
    expect(updatesHtml).toContain(
      'href="#where-can-i-verify-the-package39s-origin">Where can I verify the package&#039;s origin?</a>',
    );
    expect(updatesHtml).toContain(
      'aria-label="Link to Where can I verify the package&#039;s origin?"',
    );
    expect(updatesHtml).not.toContain("package&amp;#39;s");
    for (const page of pages) {
      await expect(
        access(join(repositoryRoot, "docs", page.source)),
      ).resolves.toBeUndefined();
      const output = join(
        result.outputRoot,
        page.slug ? join(page.slug, "index.html") : "index.html",
      );
      const html = await readFile(output, "utf8");
      expect(html).toContain(`<title>`);
      expect(html).toContain(`aria-label="Documentation navigation"`);
      expect(html).toContain(`aria-label="Search documentation"`);
      expect(html).not.toMatch(/href="\/rehearsal-db\/[^"#]*\.md(?:#|")/u);
      const localReferences = [
        ...html.matchAll(/(?:href|src)="(\/rehearsal-db\/[^"#?]*)/gu),
      ].map((match) => match[1]);
      for (const reference of localReferences) {
        const relative = reference.slice("/rehearsal-db/".length);
        const target =
          relative.startsWith("assets/") || relative === "sitemap.xml"
            ? join(result.outputRoot, relative)
            : join(result.outputRoot, relative, "index.html");
        await expect(access(target)).resolves.toBeUndefined();
      }
    }
    const searchIndex = JSON.parse(
      await readFile(
        join(result.outputRoot, "assets/search-index.json"),
        "utf8",
      ),
    );
    expect(searchIndex).toHaveLength(pages.length);
    expect(searchIndex.map(({ href }) => href)).toEqual(
      pages.map(({ slug }) =>
        slug ? `/rehearsal-db/${slug}/` : "/rehearsal-db/",
      ),
    );
    const sitemap = await readFile(
      join(result.outputRoot, "sitemap.xml"),
      "utf8",
    );
    expect(sitemap).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(sitemap).toContain(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    );
    const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map(
      ([, url]) => url,
    );
    expect(locations).toEqual(
      pages.map(({ slug }) => new URL(slug ? `${slug}/` : "", site.url).href),
    );
    expect(new Set(locations).size).toBe(pages.length);
    for (const [index, page] of pages.entries()) {
      const output = join(result.outputRoot, page.slug, "index.html");
      const html = await readFile(output, "utf8");
      expect(html).toContain(
        `<link rel="canonical" href="${locations[index]}" />`,
      );
      expect(html).toContain(
        `<link rel="sitemap" type="application/xml" href="${new URL("sitemap.xml", site.url).href}" />`,
      );
    }
  });

  it("renders each navigation group as a dropdown that opens on its own pages", async () => {
    const result = await buildDocs();
    const prisma = await readFile(
      join(result.outputRoot, "prisma-7/index.html"),
      "utf8",
    );
    const groupsHtml = [
      ...prisma.matchAll(/<details class="sidebar-group"[^>]*>/gu),
    ].map(([tag]) => tag);
    expect(groupsHtml).toHaveLength(groups.length);
    expect(groupsHtml).toContain(
      '<details class="sidebar-group" data-group="Walkthroughs" open>',
    );
    expect(groupsHtml.filter((tag) => tag.endsWith(" open>"))).toHaveLength(1);
    expect(prisma).toContain("<summary>Walkthroughs</summary>");
    expect(prisma).toContain(
      'href="/rehearsal-db/prisma-7/" class="active" aria-current="page"',
    );
    // The breadcrumb names the page's group.
    expect(prisma).toContain("<span>/</span><span>Walkthroughs</span>");
  });

  it("starts capabilities with the full picture and a path to every walkthrough", async () => {
    const source = await readFile(
      join(repositoryRoot, "docs/capabilities.md"),
      "utf8",
    );
    const headings = [...source.matchAll(/^## (.+)$/gmu)].map(([, h]) => h);
    expect(headings.slice(0, 5)).toEqual([
      "At a glance",
      "1. How do you write your migrations?",
      "2. Plain SQL: which database?",
      "3. Where do you want to work?",
      "4. What do you need next?",
    ]);
    expect(headings).toContain("Published release snapshot");
    const walkthroughs = groups.find(
      (group) => group.label === "Walkthroughs",
    ).pages;
    const result = await buildDocs();
    const capabilities = await readFile(
      join(result.outputRoot, "capabilities/index.html"),
      "utf8",
    );
    expect(capabilities).toContain('id="published-release-snapshot"');
    expect(capabilities).toContain(
      '<a class="choice-card" href="#2-plain-sql-which-database">',
    );
    for (const slug of walkthroughs) {
      expect(capabilities).toContain(
        `<a class="choice-card" href="/rehearsal-db/${slug}/">`,
      );
      const page = await readFile(
        join(repositoryRoot, "docs", pageBySlug.get(slug).source),
        "utf8",
      );
      expect(page).toContain("## Official documentation");
      expect(page).toMatch(/## Where to next\?\n\n- \*\*\[/u);
      const html = await readFile(
        join(result.outputRoot, slug, "index.html"),
        "utf8",
      );
      expect(html).toContain('<ul class="choice-cards">');
    }
  });

  it("keeps ordinary bullet lists as lists", async () => {
    const result = await buildDocs();
    const capabilities = await readFile(
      join(result.outputRoot, "capabilities/index.html"),
      "utf8",
    );
    // The supported-scope bullets on Prisma 8 mix prose and links.
    const prisma8 = await readFile(
      join(result.outputRoot, "prisma-8/index.html"),
      "utf8",
    );
    expect(prisma8).toMatch(/<ul>\s*<li>One connected, straight-line/u);
    expect(capabilities).not.toContain('<ul class="choice-cards"></ul>');
  });

  it("leads with the problem and publishes complete sharing metadata", async () => {
    const result = await buildDocs();
    const home = await readFile(join(result.outputRoot, "index.html"), "utf8");

    expect(home).toContain("Production still might not.");
    expect(home).toContain(
      "<title>Rehearsal: test database migrations before you deploy</title>",
    );
    expect(home).toContain('property="og:description"');
    expect(home).toContain(
      '<link rel="canonical" href="https://ddupasquier.github.io/rehearsal-db/" />',
    );
    expect(home).not.toContain("@rehearsal-db/core@beta");
  });

  it("uses the brand kit's favicon, home screen icon, link preview and dark header logo", async () => {
    const result = await buildDocs();
    const page = await readFile(
      join(result.outputRoot, "getting-started/index.html"),
      "utf8",
    );

    for (const tag of [
      '<link rel="icon" href="/rehearsal-db/assets/favicon.svg" type="image/svg+xml" />',
      '<link rel="apple-touch-icon" href="/rehearsal-db/assets/apple-touch-icon-180.png" sizes="180x180" />',
      '<meta property="og:image" content="https://ddupasquier.github.io/rehearsal-db/assets/rehearsal-link-preview-1200x630.png" />',
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta name="twitter:card" content="summary_large_image" />',
      '<img class="brand-mark-light" src="/rehearsal-db/assets/logo-mark.svg"',
      '<img class="brand-mark-dark" src="/rehearsal-db/assets/rehearsal-mark-on-dark.svg"',
    ])
      expect(page).toContain(tag);
    expect(page).toMatch(/<meta property="og:image:alt" content="[^"]+" \/>/u);
    expect(page).not.toContain(
      'rel="icon" href="/rehearsal-db/assets/logo-mark.svg"',
    );
    expect(page).not.toContain('content="summary"');

    for (const filename of [
      "favicon.svg",
      "apple-touch-icon-180.png",
      "rehearsal-link-preview-1200x630.png",
      "rehearsal-mark-on-dark.svg",
      "logo-mark.svg",
    ])
      expect(
        await readFile(join(result.outputRoot, "assets", filename)),
      ).toEqual(await readFile(join(repositoryRoot, "docs/site", filename)));
  });

  it("offers one set of three ways to start, with the sample's command and requirements", async () => {
    const result = await buildDocs();
    const home = await readFile(join(result.outputRoot, "index.html"), "utf8");
    const choices = home.slice(
      home.indexOf('<section class="start-choices"'),
      home.indexOf(
        "</section>",
        home.indexOf('<section class="start-choices"'),
      ),
    );
    expect(choices).toContain("Choose how to start");
    expect(
      [...choices.matchAll(/<h3>([^<]+)<\/h3>/gu)].map(([, title]) => title),
    ).toEqual(["Try a sample", "Set up my project", "Use VS Code"]);
    for (const destination of [
      'href="/rehearsal-db/commands/#try-a-sample-rehearsal"',
      'href="/rehearsal-db/sqlite/#requirements"',
      'href="/rehearsal-db/getting-started/"',
      'href="/rehearsal-db/vscode/"',
    ])
      expect(choices).toContain(destination);
    expect(choices).toContain("<code>npx @rehearsal-db/core try</code>");
    expect(choices).toContain('class="copy-sample"');
    // One set of choices: no install strip, no second list from docs/index.md,
    // and the hosted CI path stays in its guide.
    expect(home).not.toContain("install-strip");
    expect(home).not.toContain("Start here");
    expect(home.split("npx @rehearsal-db/core try")).toHaveLength(2);
    expect(home).not.toContain("GitHub-hosted runner");
    const setup = await readFile(
      join(result.outputRoot, "getting-started/index.html"),
      "utf8",
    );
    expect(setup).toContain("npm install --save-dev @rehearsal-db/core");
    const commands = await readFile(
      join(result.outputRoot, "commands/index.html"),
      "utf8",
    );
    expect(commands).toContain('id="try-a-sample-rehearsal"');
    const sqlite = await readFile(
      join(result.outputRoot, "sqlite/index.html"),
      "utf8",
    );
    expect(sqlite).toContain('id="requirements"');
  });

  it("links Starter's detailed contracts while retaining essential user boundaries", async () => {
    const source = await readFile(
      join(repositoryRoot, "docs/vscode.md"),
      "utf8",
    );
    const normalized = source.replace(/\s+/gu, " ");
    for (const destination of [
      "rehearsal-vscode/releases/tag/v1.4.5",
      "rehearsal-vscode/blob/v1.4.5/LICENSE",
      "marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db",
      "rehearsal-vscode/blob/main/docs/extension-guide.md",
      "capabilities.md#published-release-snapshot",
      "configuration.md",
    ])
      expect(source).toContain(destination);
    expect(normalized).toContain("free indefinitely");
    expect(normalized).toContain(
      "No account, payment card, purchase, trial period, or license activation",
    );
    expect(normalized).toContain("initially unchecked choices");
    expect(normalized).toContain("Both are off by default");
    expect(normalized).toContain("Manual updating stays available");
    expect(normalized).toContain("never force a reload");
    expect(normalized).toContain("Active work defers installation");
    expect(normalized).toContain("Starter has no telemetry");
    expect(normalized).toContain("Passive inspection is read-only");
    expect(normalized).toContain("process execution requires Workspace Trust");
    expect(source).not.toContain(
      "GitHub VSIX installations do not auto-update",
    );
    expect(source).not.toContain("bundled 14-day");
    expect(source).not.toContain(
      "Starter/Pro license terms and Marketplace distribution still need approval",
    );
  });

  it("uses reviewed source and public links without replacing an existing output", async () => {
    const temporary = await mkdtemp(
      join(tmpdir(), "rehearsal-docs-export-test-"),
    );
    const outputRoot = join(temporary, "public-site");
    try {
      const result = await buildDocs({
        docsRoot: join(repositoryRoot, "docs"),
        outputRoot,
        base: "/preview/",
        site: {
          url: "https://example.com/preview/?channel=free&source=docs",
          repository: "https://github.com/example/documentation",
          version: "reviewed-release",
          documentationSource: false,
        },
      });
      const home = await readFile(join(outputRoot, "index.html"), "utf8");
      expect(result.base).toBe("/preview/");
      expect(home).toContain(
        'href="https://github.com/example/documentation/issues"',
      );
      expect(home).toContain(
        'href="https://example.com/preview/?channel=free&amp;source=docs"',
      );
      const sitemap = await readFile(join(outputRoot, "sitemap.xml"), "utf8");
      expect(sitemap).toContain(
        "<loc>https://example.com/preview/?channel=free&amp;source=docs</loc>",
      );
      expect(sitemap).not.toContain("channel=free&source=docs");
      expect(sitemap).not.toContain(site.url);
      for (const page of pages) {
        const canonical = new URL(
          page.slug ? `${page.slug}/` : "",
          "https://example.com/preview/?channel=free&source=docs",
        ).href.replaceAll("&", "&amp;");
        const html = await readFile(
          join(outputRoot, page.slug, "index.html"),
          "utf8",
        );
        expect(html).toContain(`<link rel="canonical" href="${canonical}" />`);
        expect(sitemap).toContain(`<loc>${canonical}</loc>`);
        expect(html).toContain('href="/preview/sitemap.xml">Sitemap</a>');
      }
      expect(home).toContain("reviewed-release");
      expect(home).not.toContain("Edit this page");
      await expect(
        access(join(outputRoot, "assets/fonts/fraunces-LICENSE.txt")),
      ).resolves.toBeUndefined();
      await expect(
        access(join(outputRoot, "assets/fonts/dm-sans-LICENSE.txt")),
      ).resolves.toBeUndefined();
      await expect(buildDocs({ outputRoot })).rejects.toThrow();
      expect(await readFile(join(outputRoot, "index.html"), "utf8")).toBe(home);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("refuses an unsafe public base before writing an output", async () => {
    await expect(buildDocs({ base: '/unsafe/"onload=bad/' })).rejects.toThrow(
      "Documentation base must be a root-relative directory path",
    );
  });

  it("resolves every built link, anchor and repository file", async () => {
    const result = await buildDocs();
    expect(
      await checkSiteLinks({
        outputRoot: result.outputRoot,
        base: result.base,
        repositoryRoot,
        repository: site.repository,
      }),
    ).toEqual([]);
    // Files outside the site are linked by repository URL, and the check
    // reads them for their headings.
    const html = (
      await Promise.all(
        pages.map((page) =>
          readFile(join(result.outputRoot, page.slug, "index.html"), "utf8"),
        ),
      )
    ).join("\n");
    expect(html).toContain(
      `href="${site.repository}/blob/main/COMPATIBILITY.md#`,
    );
    expect(html).toContain(`href="${site.repository}/blob/main/CHANGELOG.md"`);
  });

  it("reports each kind of broken link in a failing fixture", async () => {
    const fixture = join(ownedOutput, "broken-links");
    const { repository } = site;
    await mkdir(join(fixture, "guide"), { recursive: true });
    await mkdir(join(fixture, "assets"));
    await writeFile(join(fixture, "assets/site.css"), "");
    await writeFile(
      join(fixture, "guide/index.html"),
      '<h2 id="steps">Steps</h2>',
    );
    const links = [
      "#content",
      "#gone",
      "/docs/guide/#steps",
      "/docs/guide/#nowhere",
      "/docs/missing/",
      "/docs/assets/site.css",
      "/docs/assets/missing.js",
      "releasing.md",
      "/elsewhere/",
      `${repository}/blob/main/COMPATIBILITY.md#public-contracts`,
      `${repository}/blob/main/CHANGELOG.md`,
      `${repository}/blob/main/COMPATIBILITY.md#no-such-heading`,
      `${repository}/blob/main/docs/missing.md`,
      "https://example.com/",
    ];
    await writeFile(
      join(fixture, "index.html"),
      `<main id="content">${links.map((href) => `<a href="${href}">link</a>`).join("")}</main>`,
    );

    expect(
      await checkSiteLinks({
        outputRoot: fixture,
        base: "/docs/",
        repositoryRoot,
        repository,
      }),
    ).toEqual([
      "/docs/: #gone has no matching anchor",
      "/docs/: /docs/guide/#nowhere has no matching anchor",
      "/docs/: /docs/missing/ is not a built page",
      "/docs/: /docs/assets/missing.js is not a built file",
      "/docs/: releasing.md is relative, so it breaks on the site; link a page or a repository URL",
      "/docs/: /elsewhere/ is outside the site's base /docs/",
      `/docs/: ${repository}/blob/main/COMPATIBILITY.md#no-such-heading has no matching heading`,
      `/docs/: ${repository}/blob/main/docs/missing.md is not a file in the repository`,
    ]);
  });

  it("keeps release checklists and private planning out of the site, search and package", async () => {
    const shipped = await shippedMarkdown();
    expect(shipped).toEqual(
      expect.arrayContaining([
        "README.md",
        "docs/index.md",
        "docs/updating.md",
      ]),
    );
    expect(shipped).not.toContain("docs/releasing.md");
    expect(shipped).not.toContain("docs/architecture.md");
    const internal = [
      /^#+ Maintainers/mu,
      /^#+ Every release candidate/mu,
      /release checklist/iu,
      /owner attestation/iu,
      /bypass_actors/u,
      /\b(?:TODO|FIXME)\b/u,
      /\bBlendCalc\b/iu,
      /\bProject 6\b/u,
      /\bPVTI_/u,
      /\/Users\//u,
      /Hobby2TB/u,
      /\bdev-task\b/u,
      /(?:^|[\s(`])notes\//mu,
      /chat approval/iu,
      /test diar(?:y|ies)/iu,
      /business[- ]planning/iu,
      /internal tracker/iu,
    ];
    const expectPublic = (name, text) => {
      for (const pattern of internal)
        expect(pattern.test(text), `${name} matches ${pattern}`).toBe(false);
    };
    for (const file of shipped)
      expectPublic(file, await readFile(join(repositoryRoot, file), "utf8"));

    const result = await buildDocs();
    for (const page of pages) {
      const html = await readFile(
        join(result.outputRoot, page.slug, "index.html"),
        "utf8",
      );
      expectPublic(`/${page.slug}`, html);
      expect(html, `/${page.slug}`).not.toContain("npm publish");
    }
    const searchIndex = JSON.parse(
      await readFile(
        join(result.outputRoot, "assets/search-index.json"),
        "utf8",
      ),
    );
    for (const entry of searchIndex) {
      expect(entry.href).not.toMatch(/\/(?:releasing|architecture)\//u);
      expectPublic(`search ${entry.href}`, JSON.stringify(entry));
    }
  });

  it("keeps the release snapshot, setup helpers, hosted CI and cited versions in step", async () => {
    const read = (path) => readFile(join(repositoryRoot, path), "utf8");
    const [capabilities, ci, helpers, manifest] = await Promise.all([
      read("docs/capabilities.md"),
      read("docs/ci.md"),
      read("installers/README.md"),
      read("package.json").then(JSON.parse),
    ]);
    const core = /^\| Core CLI +\| \*\*(\d+\.\d+\.\d+)\*\* +\|/mu.exec(
      capabilities,
    )?.[1];
    const starter =
      /^\| Free VS Code Starter \| \*\*(\d+\.\d+\.\d+)\*\* +\|/mu.exec(
        capabilities,
      )?.[1];
    expect(core).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(starter).toMatch(/^\d+\.\d+\.\d+$/u);
    // The snapshot names what npm serves. A release change may raise
    // package.json first; the snapshot follows once npm has the release.
    expect(atMost(core, manifest.version)).toBe(true);
    expect(capabilities).toContain(`@rehearsal-db/core/v/${core})`);
    expect(capabilities).toContain(`rehearsal-db/releases/tag/v${core})`);
    expect(capabilities).toContain(
      `rehearsal-vscode/releases/tag/v${starter})`,
    );

    // The guided setup helpers install exactly the published Core.
    expect(setupHelperCoreVersion).toBe(core);
    expect(helpers).toContain(`\`@rehearsal-db/core@${core}\``);

    // Hosted CI examples pin the action and Core at the published release.
    const pins = [
      ...ci.matchAll(/github-action@[0-9a-f]{40} # v(\S+)/gu),
      ...ci.matchAll(/core-version: (\S+)/gu),
    ].map(([, version]) => version);
    expect(pins.length).toBeGreaterThanOrEqual(2);
    for (const version of pins) expect(version).toBe(core);

    // No published page offers a Core newer than this release, or a Starter
    // newer than the Marketplace release.
    for (const file of await shippedMarkdown()) {
      const text = await read(file);
      for (const [, version] of text.matchAll(/\bCore (\d+\.\d+\.\d+)/gu))
        expect(
          atMost(version, manifest.version),
          `${file}: Core ${version}`,
        ).toBe(true);
      for (const [, version] of text.matchAll(/\bStarter (\d+\.\d+\.\d+)/gu))
        expect(atMost(version, starter), `${file}: Starter ${version}`).toBe(
          true,
        );
      for (const [, version] of text.matchAll(
        /rehearsal-vscode\/(?:releases\/tag|blob|tree)\/v(\d+\.\d+\.\d+)/gu,
      ))
        expect(version, file).toBe(starter);
    }
  });

  it("states the sample's requirements the same way wherever it is offered", async () => {
    const result = await buildDocs();
    const home = await readFile(join(result.outputRoot, "index.html"), "utf8");
    const note = /<p class="start-note">([\s\S]*?)<\/p>/u
      .exec(home)?.[1]
      .replaceAll(/<[^>]+>/gu, "");
    const commands = await readFile(
      join(repositoryRoot, "docs/commands.md"),
      "utf8",
    );
    const start = commands.indexOf("## Try a sample rehearsal");
    const sample = commands
      .slice(start, commands.indexOf("```bash", start))
      .replaceAll(/\s+/gu, " ");
    for (const text of [note, sample])
      for (const requirement of [
        "Node.js 24 or 26",
        "lsof",
        "ps",
        "macOS",
        "Linux",
        "WSL 2",
      ])
        expect(text).toContain(requirement);
    expect(sample).toContain("(sqlite.md#requirements)");
    expect(home).toContain('href="/rehearsal-db/sqlite/#requirements"');

    // The qualified Node.js releases are all 24 or 26.
    const sqlite = await readFile(
      join(repositoryRoot, "docs/sqlite.md"),
      "utf8",
    );
    const from = sqlite.indexOf("## Requirements");
    const requirements = sqlite.slice(from, sqlite.indexOf("\n## ", from));
    const majors = [
      ...requirements.matchAll(/^\s*\|[^|]+\|[^|]+\|([^|]+)\|\s*$/gmu),
    ].flatMap(([, cell]) =>
      [...cell.matchAll(/\b(\d+)\.\d+\.\d+\b/gu)].map(([, major]) => major),
    );
    expect(majors.length).toBeGreaterThan(0);
    expect(new Set(majors)).toEqual(new Set(["24", "26"]));
  });
});
