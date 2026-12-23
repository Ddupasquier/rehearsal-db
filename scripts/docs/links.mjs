import { access, readFile, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const decodeAttribute = (value) =>
  value
    .replaceAll("&quot;", '"')
    .replaceAll("&#039;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );

// GitHub's heading anchors: lower case, punctuation removed except hyphens and
// underscores, every space a hyphen, and repeats numbered -1, -2 and so on.
export const githubAnchors = (markdown) => {
  const anchors = new Set();
  const used = new Map();
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const [, id] of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/gu))
      anchors.add(id);
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line);
    if (!heading) continue;
    const slug = heading[1]
      .replaceAll(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .replaceAll(/<[^>]+>/gu, "")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
      .replaceAll(" ", "-");
    const count = used.get(slug) ?? 0;
    used.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
};

const listPages = async (outputRoot) => {
  const pages = new Map();
  const walk = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.name === "index.html") {
        const route = relative(outputRoot, directory).split(sep).join("/");
        pages.set(route ? `${route}/` : "", await readFile(path, "utf8"));
      }
    }
  };
  await walk(outputRoot);
  return pages;
};

/**
 * Checks every href and src in a built site. Page links must reach a built
 * page and one of its anchors, assets must exist, and links into this
 * repository's main branch must reach a file and, for Markdown, a heading.
 * A relative link is refused: on the site it resolves against the page's
 * folder, so a Markdown link to a file that is not a page would break.
 */
export const checkSiteLinks = async ({
  outputRoot,
  base,
  repositoryRoot,
  repository,
}) => {
  const pages = await listPages(outputRoot);
  const idsFor = new Map(
    [...pages].map(([route, html]) => [
      route,
      new Set([...html.matchAll(/\sid="([^"]+)"/gu)].map(([, id]) => id)),
    ]),
  );
  const repositoryPrefixes = [
    `${repository}/blob/main/`,
    `${repository}/tree/main/`,
  ];
  const anchorsFor = new Map();
  const problems = [];

  for (const [route, html] of pages) {
    const where = `${base}${route}`;
    for (const [, raw] of html.matchAll(/\s(?:href|src)="([^"]*)"/gu)) {
      const link = decodeAttribute(raw);
      const [path, fragment = ""] = link.split("#", 2);
      const missingAnchor = (ids) =>
        fragment && !ids.has(decodeURIComponent(fragment));

      if (link.startsWith("#")) {
        if (missingAnchor(idsFor.get(route)))
          problems.push(`${where}: ${link} has no matching anchor`);
        continue;
      }
      if (link.startsWith(base)) {
        const target = path.slice(base.length);
        if (target.startsWith("assets/") || target === "sitemap.xml") {
          if (!(await exists(join(outputRoot, target))))
            problems.push(`${where}: ${link} is not a built file`);
        } else if (!pages.has(target)) {
          problems.push(`${where}: ${link} is not a built page`);
        } else if (missingAnchor(idsFor.get(target))) {
          problems.push(`${where}: ${link} has no matching anchor`);
        }
        continue;
      }
      const prefix = repositoryPrefixes.find((value) => link.startsWith(value));
      if (prefix) {
        const file = path.slice(prefix.length);
        const source = join(repositoryRoot, ...file.split("/"));
        if (!(await exists(source))) {
          problems.push(`${where}: ${link} is not a file in the repository`);
        } else if (fragment && file.endsWith(".md")) {
          if (!anchorsFor.has(file))
            anchorsFor.set(file, githubAnchors(await readFile(source, "utf8")));
          if (!anchorsFor.get(file).has(fragment))
            problems.push(`${where}: ${link} has no matching heading`);
        }
        continue;
      }
      if (/^[a-z][a-z\d+.-]*:/iu.test(link)) continue;
      problems.push(
        link.startsWith("/")
          ? `${where}: ${link} is outside the site's base ${base}`
          : `${where}: ${link} is relative, so it breaks on the site; link a page or a repository URL`,
      );
    }
  }
  return problems;
};
