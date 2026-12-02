# OS-specific setup helpers

Choose the Windows / WSL 2, macOS or Linux folder and read its README. A source
checkout contains all three folders; each release ZIP contains only its named OS.
These are readable setup scripts, not native application installers or a bundled
database engine. One shared Node helper owns setup behavior.

By default they check an existing application's `package.json` and whether npm,
the current host's `code` command and the Docker CLI are available. They do not
start Docker, a database, a container or Rehearsal; install Node/WSL/OS packages;
change security settings; create a project; or overwrite Rehearsal configuration.

Use Node.js **22, 24 or 26** (24 LTS recommended). The setup target is exactly
`@rehearsal-db/core@2.4.0`; the canonical extension is
`rehearsal-db.rehearsal-db` (**Rehearsal DB**). A checked-in helper or generated
bundle does not mean that npm version or a release asset is already published.
An unavailable version stops the explicit install rather than selecting another.

Core 2 changes omitted lifecycle settings to stop project services after a run or
application exit, preserving their data. This is a breaking major version. Existing
1.x projects require deliberate manual review; these helpers never adopt 1.x into
2.x, even with `--install-cli` or a `latest` declaration. Review the
[upgrade guidance](https://ddupasquier.github.io/rehearsal-db/updating/) and choose
explicit `keep-until-stop` where your workflow needs services to remain running.
Core 2.4.0 is [published on npm](https://www.npmjs.com/package/@rehearsal-db/core/v/2.4.0).
Download the separate OS setup ZIPs and `SHA256SUMS` from the
[matching GitHub release](https://github.com/Ddupasquier/rehearsal-db/releases/tag/v2.4.0),
then verify the checksums before use. The standard npm installation guide remains
available; setup ZIPs are an optional convenience.

If Node is installed but unavailable to the launcher, select the project's supported
version through its existing version manager first. macOS/Linux helpers also accept
`REHEARSAL_NODE_PATH=/absolute/path/to/node`; the Windows helper accepts `-NodePath`
with an absolute **Linux** executable path in the chosen WSL distribution. Paths with
spaces are supported when quoted. The selected binary is checked against the same
supported versions before tool or installation checks. No shell startup file is sourced,
runtime is downloaded, project selector is changed, or system runtime is replaced.
For a new installation, use [Node's official download/setup page](https://nodejs.org/en/download).

Explicit `--install-cli` uses npm with scripts disabled and an exact version,
preserving a single existing dependency group or using devDependencies for a new
declaration. npm can modify `package.json`, `package-lock.json` and `node_modules`;
save your work and review that diff. Compatible installed versions at or above the
target are kept. Other package managers, local sources, ambiguous declarations and
breaking/newer requested versions require manual review; no downgrade is attempted.
No global npm installation is performed. Setup does not run the install hook or
generate config: use the normal guided setup separately when ready.

`--install-extension` explicitly installs the current Marketplace release through
the current host's `code` command, without `--force`, then checks its canonical ID.
It refuses a legacy `rehearsal-db.rehearsal` installation instead of silently removing
or migrating it. WSL refuses `--install-extension` and `--install` **before any
installation** because an unqualified `code` command cannot prove the editor host;
use `--install-cli`, then that Remote - WSL window's Extensions view. Outside WSL,
`--install` requests both steps. A failed later step does not roll back an earlier successful
install; inspect the diagnostic and dependency diff before retrying.

Maintainers, from a source checkout, can generate deterministic, separate OS ZIPs
without building product code: `node installers/build-bundles.mjs`. Each contains only its platform wrapper,
shared setup logic, these instructions and the MIT license. The generated output
is local until attached to a reviewed release. Compare `SHA256SUMS` before use.

The [getting-started guide](https://ddupasquier.github.io/rehearsal-db/getting-started/)
owns subsequent project setup and baseline/runtime safety. These helpers never
grant database access or certify every OS, architecture or WSL editor workflow.

Prisma projects can use either [Prisma Migrate 7.10.1](../docs/configuration.md#native-prisma-migrations)
or the separate [Prisma 8 RC profile](../docs/configuration.md#native-prisma-8-migrations).
The setup helper installs Rehearsal; the application owns its pinned migration SDK.
On Windows, database execution uses a WSL 2 Linux workspace as described above.
