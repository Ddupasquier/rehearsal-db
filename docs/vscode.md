# Rehearsal for VS Code

The free Starter extension gives your project's Rehearsal CLI a visual workbench for
reviewing migrations, running a sandbox and inspecting results.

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

Install from [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db)
or a verified GitHub VSIX. The canonical ID is **`rehearsal-db.rehearsal-db`**, published
by **`rehearsal-db`**. See the [release catalog](capabilities.md#published-release-snapshot)
for available versions. Confirm the target version appears in its official channel before installing.

## What you can do

- See project readiness and the next useful setup action.
- Review exact migrations, approval digests and supported migration insights.
- Run your application's proof or open a hands-on local sandbox.
- Review configuration changes, resource cleanup and redacted reports.

Starter 1.1 with Core 2.6+ keeps supported PostgreSQL/Supabase configuration, baseline
and migration inspection available when the engine is not ready. Sandbox actions still
require live readiness; native toolchain and platform limits remain unchanged.
SQLite projects on VS Code 1.149, which bundles SQLite 3.54.1, need Starter 1.1.1 and
Core 2.7.0 or later; see [SQLite requirements](sqlite.md#requirements).
Starter 1.3 with Core 2.10+ reviews [Knex](configuration.md#native-knex-migrations)
PostgreSQL migrations; the editor opens them as text and never runs them. Starter 1.4
names a failed migration from Core's saved result; for Supabase it needs Core 2.11+.

**Prisma Migrate 7 and Prisma 8 RC are separate supported profiles.** Prisma 8 reviews
compiled graph/hash identities without SQL source navigation, SQL Insights or impact
measurements. See [toolchain support](capabilities.md#supported-environments-and-toolchains)
for profile limits. SQLite has its own [file-based workflow](sqlite.md).

Core owns database execution and safety boundaries. The
[extension guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md)
explains individual pages, controls, settings and recovery states.

## Install and open your project

### Before you start

Use desktop VS Code, a supported project-local Node/Core installation and the local
runtime required by your target. See [Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
for exact versions and qualified native-integration hosts.
You do not need the extension source repository.

### Windows: use WSL 2

Follow the [WSL 2 Linux-workspace setup](getting-started.md#windows-use-a-wsl-2-linux-workspace).
Install the extension into the Linux extension host and keep the project on its Linux
filesystem. WSL compatibility remains a preview; native Windows inspection and foreground
actions refuse before launching a child process.

Browser-based VS Code, Codespaces, SSH and Dev Containers have no end-to-end support claim.
Consult the [platform matrix](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location)
before using another extension host.

### Install from Marketplace

1. Open your application's folder, containing `package.json` and migrations. Install
   the CLI there if needed:

   ```bash
   npm install --save-dev @rehearsal-db/core
   ```

2. Open **Extensions**, search **`@id:rehearsal-db.rehearsal-db`** and confirm publisher
   **`rehearsal-db`** before choosing **Install**. The legacy ID
   `rehearsal-db.rehearsal` is a different package; migrate it using the steps below.
3. Review Workspace Trust, then choose **Rehearsal: Open Dashboard** in the Command Palette.
4. Follow **Next best step** and review the detected project and active configuration.
   Setup, source access, migration execution and cleanup retain their own confirmations.

### Core compatibility and setup help

Core and Starter have independent version numbers. Check the
[release snapshot](capabilities.md#published-release-snapshot) and
[profile configuration](configuration.md) together: installing a new extension does not
add missing capabilities to an older Core package. For a Core 1.x project, review the
[lifecycle upgrade notes](updating.md#moving-from-core-1x-to-20) before updating.

Opening the dashboard does not start a database or run a migration. For an unprepared
project, follow [Getting started](getting-started.md). A **Project package link needs
repair** message means the editor cannot safely resolve the package inside the project;
use the [tutorial's local-copy instructions](tutorial.md#2-make-a-temporary-project)
or a reviewed published package instead of bypassing containment checks.

### Direct GitHub installation

Open the [Starter releases](https://github.com/Ddupasquier/rehearsal-vscode/releases)
and select [Starter 1.4.3](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v1.4.3).

1. Download `rehearsal-db-1.4.3.vsix` and `SHA256SUMS` from **Assets**.
2. Calculate the file's SHA-256:

   **macOS**

   ```sh
   shasum -a 256 /path/to/rehearsal-db-1.4.3.vsix
   ```

   **Linux**

   ```sh
   sha256sum /path/to/rehearsal-db-1.4.3.vsix
   ```

3. Compare it with that release's `SHA256SUMS`. **Stop if they differ.**
4. Choose **Extensions → … → Install from VSIX…** and select the verified file.
5. Save your work and reload only when ready if VS Code asks.

Keep a previous verified VSIX for rollback. Finish active commands before changing versions.

### Move from a preview through 0.1.18

Older previews use the separate identity `rehearsal-db.rehearsal`; switching requires
an explicit uninstall, not an automatic rename.

1. Finish Rehearsal commands in every project window. Stop an open sandbox session with
   **Ctrl+C** in its owning terminal, wait for the shell prompt and save your work.
2. Explicitly uninstall the legacy extension: search **`@id:rehearsal-db.rehearsal`**
   in **Extensions**, then choose its gear menu → **Uninstall**.
3. Run **Developer: Reload Window**. Remove the old installation from every profile
   where you will use the canonical extension.
4. Install **`rehearsal-db.rehearsal-db`** using the instructions above and review
   its update preferences.

The canonical extension refuses activation while VS Code reports the legacy ID.
Migration preserves project configuration, keys, baselines, databases and Storage.
Private editor view state and metadata-check consent start fresh under the new identity;
shared VS Code user settings, including automatic-update choices, retain their existing
values. Review those choices after migration. Nothing forces a reload or interrupts commands.

## Everyday editor workflow

Open the dashboard, resolve readiness items, review pending migrations and approve the
exact operation. Save migration files before reviewing their digest. Use the sandbox
app for hands-on checks, then inspect verification results and export a redacted report.
When Core is busy, wait or cancel through the owning operation before starting another.

Other database extensions may add their own links above migration files, such as
**Run on active connection**. Those run the file against that extension's connection,
which may be a real database, not Rehearsal's sandbox. Use **Rehearse This Migration**
or the dashboard to rehearse.

For page-by-page controls, configuration diffs, activity and recovery messages, use the
[workbench guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md).
For database retention and cleanup behavior, use [Runtime lifecycle](runtime-lifecycle.md).

### Stop services or shut down the VM

**Stop** retains the selected runtime's data. **Discard** removes its disposable data.
VM shutdown affects the shared container engine and may disrupt other projects; review
the workload preview before confirming. Availability depends on the
[qualified VM scope](runtime-lifecycle.md#shut-down-the-vm-explicitly).

## Optional automatic updates

The first dashboard offers two independent, initially unchecked choices: update the
extension and update the project's Core package. Both are off by default.
Manual updating stays available through [Releases and updates](updating.md).

Automatic extension updates verify the official VSIX and never force a reload.
Core updates require a compatible, verified npm installation and preserve configuration;
unsupported origins, package managers or major-version changes need manual review.
Active work defers installation. Review resulting dependency changes before committing.

Use the dashboard's update controls or the `rehearsal.automaticUpdates` setting to
change consent. CLI-guide release checks have their own preference; neither choice
enables the other. Exact settings and blocked-update recovery are documented in
[Keep the canonical installation current](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md#keep-the-canonical-installation-current).

## Privacy boundary

Starter has no telemetry. Passive inspection is read-only; process execution requires
Workspace Trust. Consented update checks contact public distribution services, not a
Rehearsal account service. Review exported reports before sharing and never post rows,
credentials, connection strings, private migrations or baseline files.

<a id="license-support-and-future-pro"></a>

## License and support

Included Starter features are free indefinitely for personal or commercial development
under the [Starter license](https://github.com/Ddupasquier/rehearsal-vscode/blob/v1.4.3/LICENSE).
No account, payment card, purchase, trial period, or license activation is required.
Core is separately [MIT-licensed](https://github.com/Ddupasquier/rehearsal-db/blob/main/LICENSE).

Support is best effort through [GitHub issues](https://github.com/Ddupasquier/rehearsal-db/issues).
Report vulnerabilities privately using [SECURITY.md](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/SECURITY.md).

## Try the free engine first

Follow [Getting started](getting-started.md) or the [safe hands-on tutorial](tutorial.md),
then open that same project in VS Code.
