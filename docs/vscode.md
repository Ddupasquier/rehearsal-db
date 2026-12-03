# Rehearsal for VS Code

The Rehearsal extension turns the local CLI into a project-aware database-change
workbench. It is for developers who want the safety of exact migration plans and disposable
local runtimes without memorizing every command.

## On this page

- [What you can do](#what-you-can-do)
- [Requirements and installation](#install-and-open-your-project)
- [Install from a GitHub VSIX](#direct-github-installation)
- [Move from an older preview](#move-from-a-preview-through-0118)
- [Everyday workflow](#everyday-editor-workflow)
- [Stop services or shut down the VM](#stop-services-or-shut-down-the-vm)
- [Update preferences](#optional-automatic-updates)
- [Privacy](#privacy-boundary)
- [License and support](#license-support-and-future-pro)
- [Try the CLI first](#try-the-free-engine-first)

**Free Starter 0.1.31 is available from
[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db)
and the [official GitHub release](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v0.1.31).**
For direct GitHub installation, download its verified GitHub VSIX and `SHA256SUMS`
using the instructions below. GitHub and Marketplace publish independently.
The canonical extension ID is **`rehearsal-db.rehearsal-db`**,
published by **`rehearsal-db`**. The workbench and commands retain the **Rehearsal** brand.
All included features are free indefinitely for personal or commercial development.
No account, payment card, purchase, trial period, or license activation is required.
The CLI is separately available on [npm](https://www.npmjs.com/package/@rehearsal-db/core)
under the MIT license. There is no paid CLI tier.
Confirm the target version appears in its official channel before installing. A guide
or checked-in version does not mean that publication has completed.

Already using the GitHub preview through 0.1.18? Follow the
[one-time migration steps](#move-from-a-preview-through-0118) before installing the new
identity. This is not an automatic rename or uninstall.

## What you can do

See the [complete released-capability catalog](capabilities.md) for the current Core and
Starter snapshot, or the [public roadmap](roadmap.md) for intended and paused work.

- See what Rehearsal detected, what it suggests, and what still needs your decision.
- Review, filter, sort, and check off the exact pending migration set.
- Review supported SQL, Prisma Migrate 7.10.1 and Drizzle PostgreSQL histories and open
  exact native SQL inputs. Prisma 8 ORM 8.0.0-rc.25 has separate compiled/hash review
  without SQL source navigation; see the [supported toolchains](capabilities.md#supported-environments-and-toolchains).
- Read optional static Migration Insights with core 1.2.0 and open unchanged source
  at a lexical finding. Unsupported analysis stays unknown; no warning is a safety
  verdict or proof of valid SQL. This SQL analysis is unavailable for Prisma 8 compiled graphs.
  No database is started or contacted for this analysis.
- Inspect targets, runtime state, retained baseline generations, local ports, and app URLs.
- Review safe configuration changes as an exact diff before writing them.
- Launch the same public CLI operations with their exact command and confirmation intact.
- Export a privacy-safe verification report and review bounded local activity.
- Keep the sidebar and open workbench current when another terminal changes the project's
  Rehearsal package, lockfile, manifest, or known configuration.
- Browse resource inventories in independent pages of 5, 10 or 25 cards, rather than
  one unbounded list.
- Read a configuration diff before choosing **Apply changes** or **Cancel**, then
  return to the project from the saved result.
- Choose independent, initially off automatic-update options for the extension and CLI.

Starter 0.1.29 adds capability-scoped [SQLite review](sqlite.md): file enabled/paused
state, native history and exact Core operations, without PostgreSQL, Auth/Storage
or VM actions. SQLite uses its own qualified executable tuple; general desktop
support does not qualify that binding.

The extension does not become a second database engine. Rehearsal core still owns data
boundaries, baselines, migration digests, runtime isolation, locks, rollback, and cleanup.

## Install and open your project

### Before you start

| Requirement      | What you need                                                      |
| ---------------- | ------------------------------------------------------------------ |
| Editor           | Desktop VS Code 1.101 or newer                                     |
| Operating system | macOS or Linux; Windows uses the WSL 2 preview below               |
| Project runtime  | Node.js 22, 24 or 26 in your project terminal                      |
| Database runtime | A supported local container engine for container-backed rehearsals |

You do not need the extension source repository or Test Lab.

### Windows: use WSL 2

For a Windows desktop, use the [WSL 2 Linux-workspace setup](getting-started.md#windows-use-a-wsl-2-linux-workspace).
Since editor 0.1.21, native Windows inspection and foreground actions refuse before launching a child
process and direct you to Remote-WSL. Install the extension into the Linux extension
host and keep the project on its Linux filesystem. WSL compatibility remains a preview;
real WSL core fixtures do not certify a native Remote-WSL editor walkthrough.

### Install from Marketplace

1. Open your application's folder in VS Code—the one containing `package.json` and
   your migrations. Install Rehearsal there if it is missing:

   ```bash
   npm install --save-dev @rehearsal-db/core
   ```

2. Open **Extensions** and search **`@id:rehearsal-db.rehearsal-db`**, or open the
   [official Rehearsal DB listing](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db).
   Confirm publisher **`rehearsal-db`** and the full extension ID, then choose **Install**.
   The similar-looking legacy ID `rehearsal-db.rehearsal` is not the canonical package.
   If you prefer a direct download, use the verified GitHub VSIX instructions below.
3. Review Workspace Trust, then open the Command Palette and choose
   **Rehearsal: Open Dashboard**. The Rehearsal sidebar also has a dashboard button.
4. Follow **Next best step**. Review the detected project and active configuration;
   setup, source access, migration execution and cleanup keep their own confirmations.

### Core compatibility and setup help

Core and the extension have independent version numbers. This guide targets core
**2.4.0** and Starter **0.1.31** for the new Prisma 8 compiled-graph workflow.
Core 2.4.0 is published on npm and [GitHub](https://github.com/Ddupasquier/rehearsal-db/releases/tag/v2.4.0);
Starter 0.1.31 is published on Marketplace and GitHub.
The qualified Prisma 8 native scope is PostgreSQL 17 / Ubuntu 24.04 x64 / Node 24 /
VS Code 1.143.0; other hosts remain unqualified. Prisma 8 requires Core 2.4.0 and its
exact **8.0.0-rc.25** SDK profile; installing the new VSIX alone does not add that
CLI capability to Core 2.3.1. See the
[release snapshot](capabilities.md#published-release-snapshot) and [Updates](updating.md)
when moving an existing installation forward.
**Upgrading from Core 1.x?** Core 2.0 stops database targets after a run or app exit
when lifecycle settings are omitted, preserving their data volumes. Review the
[upgrade guide](updating.md) before selecting this major version; automatic updates
do not cross major versions.

The extension's minimum core is `0.1.0-rc.4`. A project that is not ready should show
setup guidance, not require you to build the extension. Opening the dashboard does not
start a database or run a migration. Use
[Getting started](getting-started.md) for the CLI and safe baseline inputs.

For the database-only [tutorial](tutorial.md), open that same tutorial folder in VS Code.
A local npm link outside the project can work in the CLI but fail the editor's package
containment check. **Project package link needs repair** explains the verified link
case: install a reviewed published package/tarball, or copy the reviewed local folder
with `npm install --ignore-scripts --no-save --install-links /path/to/rehearsal-db`,
then refresh. This does not reset your baseline or database. A copied package does not
track subsequent edits to the original checkout; do not bypass the containment check.

Native Windows inspection refusal is not database-runtime support. Browser-based
VS Code, Codespaces, SSH and Dev Containers have no end-to-end support claim.
Native Windows means the Windows Node/extension host, not a Windows desktop
connected to WSL. iOS/iPadOS, Android, BSD and unlisted systems are not
supported by this desktop/local-runtime release. Consult the
[platform matrix](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location) for the
distinction between desktop OS, extension host, architecture and actual database proof.

### Direct GitHub installation

A verified GitHub VSIX is an alternative to Marketplace. Open the
[Starter 0.1.31 release](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v0.1.31).

1. Under **Assets**, download `rehearsal-db-0.1.31.vsix` and `SHA256SUMS`.
2. Calculate the downloaded VSIX's SHA-256:

   **macOS**

   ```sh
   shasum -a 256 /path/to/rehearsal-db-0.1.31.vsix
   ```

   **Linux**

   ```sh
   sha256sum /path/to/rehearsal-db-0.1.31.vsix
   ```

3. Compare the result with that release's `SHA256SUMS`. **Stop if they differ.**
   Do not substitute a local rebuild.
4. Choose **Extensions → … → Install from VSIX…** and select the verified file.
5. Save your work and reload only if VS Code asks.

Keep the previous reviewed [Starter 0.1.29 VSIX](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v0.1.29)
for rollback. Save work and finish active commands before changing versions, and
reload only when you are ready.

[Back to navigation](#on-this-page)

### Move from a preview through 0.1.18

Earlier GitHub previews use `rehearsal-db.rehearsal`, a separate VS Code identity.
Their released 0.1.18 bytes, tag and checksum remain available and unchanged. Its updater
looks for `rehearsal-<version>.vsix`, so it ignores the canonical
`rehearsal-db-<version>.vsix` family instead of silently switching identities.

1. Finish Rehearsal commands in all open project windows. If a sandbox app is open,
   press **Ctrl+C** once in its owning terminal and wait for its normal shell prompt
   and configured lifecycle result. Save your work.
2. Explicitly uninstall the legacy extension: in **Extensions**, search
   **`@id:rehearsal-db.rehearsal`**, then use its gear menu → **Uninstall**.
3. Save remaining files and run **Developer: Reload Window**. Ensure the old extension
   is no longer installed in each profile where you will use the canonical version.
4. Install **Rehearsal DB**, ID **`rehearsal-db.rehearsal-db`**, using Marketplace or the
   verified canonical VSIX above. Reload if asked, reopen the dashboard and review your
   update preferences.

The canonical extension refuses activation whenever VS Code still reports the legacy ID.
Not currently active is not proof that an installed extension is disabled; uninstalling
and reloading is the supported route. The extension does not automatically uninstall,
disable or rename your existing installation, interrupt a command or force a reload.

This identity change does not reset or modify databases, Storage, project configuration,
keys or baselines. Private per-extension view state, activity history and metadata-check
consent are not copied to the new identity; re-select views and review consent there.
Shared VS Code user settings, including `rehearsal.automaticUpdates`, retain your existing
values. Review or disable those flags before migration if desired. Do not run database
cleanup or **Reset Saved Editor State** as a migration step.

## Everyday editor workflow

Use **Overview** for the next safe step, **Migrations** to review the complete ordered
candidate set, and **Environments** for local resource inventory. Filters and sorting
apply to the full inventory before pagination. Each list has its own **Previous/Next**
controls and **5/10/25** page size. Paging preserves drafts and selections; bulk image
selection selects safe candidates on the current page only. Off-page selections remain
counted and can be cleared before the exact cleanup review. Display filters never narrow
database cleanup ownership or the required migration set.

For configuration, change only the values you intend to change, then choose
**Review exact configuration diff** or **Review name & protection**. The review tab
keeps the full diff readable. **Cancel** makes no changes; **Apply changes** saves the
reviewed change. Wait for **Saved**, then choose **Return to project**. Concurrent edits
refuse safely instead of overwriting someone else's work; a saved confirmation is tied
to the exact bytes read back from disk, not merely a completed write request.

Invalid structured fields show supported values or numeric limits before review.
For example, retained environment count must be a whole number from 1 to 1000.
If a review becomes stale, close it, refresh Rehearsal, and review the current source;
saved and unsaved edits are not reverted. A refusal does not retry or reset a database.

Commands reuse the same Rehearsal terminal for a project only after its previous command
has a confirmed exit and its directory still matches. A running sandbox or manually
entered foreground command is never interrupted to make room for another action. If
shell integration or completion evidence is unavailable, finish the command and close
that terminal before retrying. An idle database lock is not proof that a terminal is free.

**Open sandbox** is a persistent hands-on session, not a task that should finish while
you browse. Overview distinguishes **Opening sandbox**, **Sandbox running** and
**Closing sandbox** from core phase evidence. Missing evidence says **Sandbox session
open**, not ready. Project inspection waits for that session; the app itself is not
paused. Use the local address shown by the owning terminal. **Open application** opens
that address without running another CLI command. Press **Ctrl+C** once in the owning
terminal when done, then wait for its shell prompt and the configured lifecycle result.

An active command, a recorded completed/failed rehearsal and a database left running
are separate states. **Database sandbox running** does not mean a rehearsal command
is still executing. A database-only project can review migrations and **Verify** without
configuring browser launch. A configured proof is not a passed proof: recorded success
requires a completed primary application-proof stage and is historical, not a fresh
verification of later edits. Missing, stale, failed or ambiguous evidence stays explicit.

With core 1.0.2, **Activity & reports** retains bounded, safe explanations for recognized
migration failures and their next steps after refresh. Unsupported provider evidence stays
unknown. When exact PostgreSQL input provenance is available, the source action opens
only the unchanged approved local migration; changed files or dirty buffers are refused.
That link identifies submitted input, not a proven failing SQL origin or line/column.
Supabase batch attribution may remain unknown. Follow the tutorial's reviewed correction
and new candidate digest; the editor never rewrites or retries SQL automatically.

### Stop services or shut down the VM

Use **Stop project services** for this project's services. **Shut down VM…**, visible
below the dashboard header, stops the shared VM and interrupts its other workloads.
Review those workloads and confirm first; data volumes, baselines and recovery files
are preserved. **Back to Rehearsal** returns to your dashboard after the review.

VM shutdown requires compatible Core 2.0.0 and initially supports macOS Apple Silicon,
Colima 0.10.3, VZ and the default profile. Unsupported engines show guidance. An
unreachable engine is not proof of a stopped VM. See [runtime lifecycle](runtime-lifecycle.md).

## Optional automatic updates

Open **Rehearsal: Check for Updates** from the Command Palette, or use the dashboard's
**Check for updates** action. The prompt has two independent, initially unchecked choices:

- **Automatically keep the Rehearsal extension up to date**
- **Automatically keep Rehearsal CLI dependencies up to date**

Check the options you want, then choose **Save preferences**. Checking a box alone does
not save consent: **Later**, **Skip versions**, or closing the tab do not opt you in.
These choices are stored only in machine-scoped VS Code user settings, not your
repository or Settings Sync. A project cannot authorize automatic installation. You can
also edit the user setting directly:

```json
"rehearsal.automaticUpdates": { "extension": true, "cli": false }
```

Extension updates download only the official GitHub release, verify the checksum,
package identity and engine compatibility, and hand the local VSIX to VS Code's
installer. Rehearsal never forces a window reload; VS Code may ask you to reload when
you are ready to activate installed code. Keep the previous reviewed VSIX for rollback.
Canonical automatic updates require `rehearsal-db-<version>.vsix` and embedded identity
`rehearsal-db.rehearsal-db`; they do not automatically import or replace a legacy package.

In Starter 0.1.28, blocked extension updates offer **Open Extensions** and
**Update Settings**. Finish or review the installation, restart when convenient,
then choose **Check for Updates**. Live, changed or unverified reservations remain
preserved; age or a missing process alone does not authorize removal.

CLI updates require the separate CLI opt-in. They update compatible registry-backed npm
dependencies in trusted, idle projects, preserve the dependency group, pin the exact
checked version and update the lockfile with install scripts disabled. Busy or
unknown-completion terminals, dirty dependency files, another window's update, offline
services and unverifiable artifacts defer the update rather than guessing. Breaking
upgrades, unsupported package managers and local/candidate provenance remain manual.
No migration, database lifecycle action or forced editor reload is requested.

Enabled automatic options check at project opening and daily while the editor stays
open; there is no separate background daemon. npm/GitHub receive ordinary connection
information and requested public releases, not project files, database data, credentials
or installed-version reports. Metadata-only advisory checks keep their separate consent.

Turn either option off to revoke its future automatic work. **Rehearsal: Configure
Update Checks → Disable updates** turns both automatic options off on this computer and
stops this project's release checks. Existing installations are not rolled back. An
interrupted package-manager update with unknown completion requires the support recovery
route; do not delete its coordination lock while a package manager may still be running.

Manual updating stays available: download and verify the next reviewed VSIX, then repeat
**Install from VSIX…**. See the release's
[installation guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/v0.1.31/README.md#get-started).
An ordinary core-package update is detected from its manifest, lockfile and installed
metadata without reloading VS Code. The header shows loaded extension and core versions
separately; installed → newest appears only after a successful release check. Unknown or
offline availability is not proof that you are up to date.

## Privacy boundary

Passive inspection stays local. The extension includes no telemetry, advertising, hosted
database access, or account. It does not read environment files, credentials, private rows
or baseline contents. With the optional Insights capability, core also reads bounded
project-local migration files and returns fixed findings, not SQL bodies or row values.
No SQL is executed or uploaded and no database is contacted for static analysis. An explicit migration
source action reads only the selected local input to check its approved bytes before
opening it in the editor; it does not upload SQL. User-approved package operations and
external links may use their own services.

## License, support and future Pro

Starter 0.1.31 carries the same
[free Starter license](https://github.com/Ddupasquier/rehearsal-vscode/blob/v0.1.31/LICENSE).
Its current review, configuration, comparison and reporting tools are included; they
are not a timed evaluation or a paid feature gate. Free use does not mean the extension
is MIT-licensed: its bundled terms govern copying and redistribution. Core remains MIT.

Future optional Pro editor workflows must be separately identified. They cannot
retroactively remove Starter rights already granted for a received version. Pro pricing,
billing and entitlements are not implemented; no payment is needed to use Starter.
Database and safety capabilities stay in the free CLI. The
[edition guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/v0.1.31/docs/commercial-readiness.md)
owns the detailed boundary.

Preview describes stability, not a trial countdown. Support is best effort, with no
service-level agreement, database hosting, backups or production support. Before use,
read the release's [privacy statement](https://github.com/Ddupasquier/rehearsal-vscode/blob/v0.1.31/PRIVACY.md)
and [support policy](https://github.com/Ddupasquier/rehearsal-vscode/blob/v0.1.31/SUPPORT.md).
Report editor problems in the
[Rehearsal issue tracker](https://github.com/Ddupasquier/rehearsal-db/issues), as
described in the support policy.
Use its [private security process](https://github.com/Ddupasquier/rehearsal-vscode/blob/v0.1.31/SECURITY.md)
for vulnerabilities; never post credentials, private rows or baseline files publicly.

Historical VSIX files retain their bundled terms. Choose a reviewed release carrying
the Starter license; a development candidate is not released merely because its version
number matches. The [release list](https://github.com/Ddupasquier/rehearsal-vscode/releases)
is the authority for downloadable artifacts and their checksums.

## Try the free engine first

Start with [Getting started](getting-started.md). A successful CLI rehearsal proves the
project and local runtime are compatible before you use the visual workflow.
