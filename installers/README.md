# OS-specific setup helpers

Choose the Windows / WSL 2, macOS or Linux folder and read its README. These readable
scripts use your existing tools; they do not bundle Node, Docker or a database.
Each release ZIP contains its platform wrapper, shared helper, instructions and license.

By default, the helper checks an existing application's `package.json` and the available
npm, `code` and Docker commands. It does not install anything, start services, create a
project, overwrite Rehearsal configuration or change OS security settings.

Use Node.js **22, 24 or 26**, preferably 24 LTS. This helper targets exactly
`@rehearsal-db/core@2.4.1` and the canonical extension **`rehearsal-db.rehearsal-db`**.
Get bundles from the [matching GitHub release](https://github.com/Ddupasquier/rehearsal-db/releases)
and verify `SHA256SUMS` before use. Check [published availability](https://ddupasquier.github.io/rehearsal-db/capabilities/)
if using source helpers; an unavailable target stops installation.

If Node is absent from the launcher's PATH, first select the project's supported
runtime. macOS/Linux accept `REHEARSAL_NODE_PATH=/absolute/path/to/node`; Windows
accepts `-NodePath` with an absolute **Linux** executable path in the selected WSL
distribution. Quote paths containing spaces. The helper validates the selected binary;
it does not source shell profiles, download Node or replace your runtime.
For a new Node installation, use [Node's official setup page](https://nodejs.org/en/download).

Explicit install options:

- `--install-cli` uses npm with scripts disabled and an exact version. It preserves
  one existing dependency group, or adds a new devDependency. Compatible installed
  versions at or above the target stay installed. Existing 1.x projects, ambiguous
  declarations, other package managers and local sources require manual review;
  see [major-version upgrade guidance](https://ddupasquier.github.io/rehearsal-db/updating/).
- `--install-extension` uses the current host's `code` command for the Marketplace
  package without forcing installation. A legacy `rehearsal-db.rehearsal` installation
  must be migrated explicitly.
- `--install` requests both steps outside WSL. **WSL refuses extension and combined
  installation before installing anything**; use `--install-cli`, then the Remote - WSL
  window's Extensions view.

Save work and review changes to `package.json`, the lockfile and `node_modules`.
A later failure does not roll back an earlier successful install. No global package is
installed. Because scripts are disabled, continue with the
[guided project setup](https://ddupasquier.github.io/rehearsal-db/getting-started/)
to create configuration and prepare safe baseline inputs.

The application owns its migration SDK. The separate
[Prisma 7](https://ddupasquier.github.io/rehearsal-db/configuration/#native-prisma-migrations)
and [Prisma 8 RC](https://ddupasquier.github.io/rehearsal-db/configuration/#native-prisma-8-migrations)
profiles retain their own SDK and qualified-host limits; installing a helper does not
qualify another database, platform or editor host.
