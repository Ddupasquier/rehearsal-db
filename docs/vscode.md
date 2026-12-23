# Test database migrations in VS Code

The **Rehearsal** extension (`rehearsal-db.rehearsal-db`) gives you a dashboard in
VS Code to review migrations, run them against local sample data and see which change
failed.
**Starter** is the free edition of the extension. It uses **Core**, the command-line
tool in your project. You can install both from VS Code.

## On this page

- [What you can do](#what-you-can-do)
- [Install and open your project](#install-and-open-your-project)
- [Your first rehearsal in VS Code](#your-first-rehearsal-in-vs-code)
- [Everyday workflow](#everyday-editor-workflow)
- [Stop services or shut down the VM](#stop-services-or-shut-down-the-vm)
- [Versions and compatibility](#core-compatibility-and-setup-help)
- [Install from a GitHub VSIX](#direct-github-installation)
- [Move from an older preview](#move-from-a-preview-through-0118)
- [Update preferences](#optional-automatic-updates)
- [Privacy](#privacy-boundary)
- [License and support](#license-and-support)

## What you can do

- See whether your project is ready to rehearse, and the next thing to do.
- Read the exact migrations a rehearsal will apply, then approve and run them.
- Start a rehearsal from a supported migration file and see its last result in the status bar.
- See which migration failed, and where.
- Open your app against the rehearsed database and try it by hand.
- Review settings changes, clean up local resources and export a redacted report.

## Install and open your project

### Before you start

Use desktop VS Code 1.101 or later on macOS or Linux. On Windows, follow
[the WSL 2 steps](#windows-use-wsl-2) first. Check your project's Node.js version
with `node --version` in VS Code's terminal.

- **SQLite** needs no Docker. It requires a supported Node.js 24 or 26 build and the
  system tools `lsof` and `ps`. Node.js 22 can't run SQLite rehearsals. Check the
  [SQLite requirements](sqlite.md#requirements) for both VS Code's built-in Node.js
  and your terminal.
- **PostgreSQL and Supabase** use Node.js 22, 24 or 26 and a running Docker-compatible
  engine. Check that `docker info` succeeds.
  - **PostgreSQL** needs a local image. Run `docker pull postgres:17-alpine` once.
  - **Supabase** needs the Supabase CLI. It downloads its own images on first start.

You do not need the extension source repository.
[Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
lists the exact versions for each database and migration tool.

### Install from Marketplace

1. In **Extensions**, search **`@id:rehearsal-db.rehearsal-db`** or open the
   [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db).
   Check that the publisher is **rehearsal-db** and choose **Install**. If you already
   have `rehearsal-db.rehearsal`, follow [Move from an older preview](#move-from-a-preview-through-0118).
2. Open the folder with your app's `package.json` and migrations. Only enable Workspace
   Trust if you trust the folder's authors. Rehearsal runs nothing in an untrusted folder.
3. If the dashboard doesn't open automatically, choose **Rehearsal: Open Dashboard**
   from the Command Palette. Opening it only reads your project.
4. Find **Next best step** on Overview. If Core is missing, choose **Install Rehearsal**
   and review the package manager command before confirming.

If you prefer to install Core yourself, run `npm install --save-dev @rehearsal-db/core`
in your app's folder and choose **Refresh** on the dashboard.

### Windows: use WSL 2

Follow the [WSL 2 Linux-workspace setup](getting-started.md#windows-use-a-wsl-2-linux-workspace).
Install the extension into the Linux extension host and keep the project on its Linux
filesystem. WSL compatibility remains a preview. Without WSL, native Windows
inspection and foreground actions refuse before launching a child process.

Browser-based VS Code, Codespaces, SSH and Dev Containers have no end-to-end support claim.
Check the [platform matrix](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location)
before using another kind of VS Code window.

## Your first rehearsal in VS Code

1. **Open guided setup** from **Next best step**. The terminal guide helps you create
   your settings and a **baseline**, the sample data and migration history each run
   starts from. [Getting started](getting-started.md) explains each step. At
   **Stage 4 of 4**, return to the dashboard and choose **Refresh**.
2. **Check your app and tests.** Core rejects hosted database targets during ordinary
   rehearsals and filters inherited credentials. Your own commands can still load
   `.env` files, so check that they use local settings.
3. **Review and run.** Choose **Review migrations** to see all the changes after your
   baseline. Read the list, choose **Run rehearsal** and confirm. If the baseline
   includes every migration, there's nothing waiting. You may see **Create sandbox**
   instead, which prepares the local database for you to try.
4. **Read the result.** The run happens in VS Code's terminal. The dashboard and
   status bar show whether it passed. If it failed, **Activity & reports** explains
   why and suggests what to do next, naming the migration when Core knows it.
5. **Try your app.** Choose **Open sandbox** and open the local address printed in
   the terminal. Projects without an app offer **Verify database** instead.

The [extension guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md)
explains every page, control and message.

## Everyday editor workflow

Save your changes and choose **Rehearse This Migration** from a supported file's
editor title bar, or start from the dashboard. Both paths run **all pending
migrations in order**. The status bar shows the open file's last result.

Wait for the command to finish or cancel it where you started it before beginning
another. You can export a redacted report from **Activity & reports**.

Other database extensions may add their own links above migration files, such as
**Run on active connection**. Those run the file against that extension's connection,
which may be a real database, not Rehearsal's sandbox. Use **Rehearse This Migration**
or the dashboard to rehearse.

For how long sandbox data is kept and how cleanup works, see
[Runtime lifecycle](runtime-lifecycle.md).

### Stop services or shut down the VM

**Stop** keeps the sandbox's data. **Discard** deletes it. Shutting down the VM stops
the whole container engine, which can interrupt other projects too, so review the list
of affected work before confirming. It's only offered where it's
[qualified](runtime-lifecycle.md#shut-down-the-vm-explicitly).

<a id="core-compatibility-and-setup-help"></a>

## Versions and compatibility

The extension and the Rehearsal tool in your project, called Core, have
independent version numbers. A newer extension can't add features to an older Core, so
check the [release snapshot](capabilities.md#published-release-snapshot) and
[profile configuration](configuration.md) together. For a Core 1.x project, read the
[upgrade notes](updating.md#moving-from-core-1x-to-20) before updating.

A few features need particular versions:

- Starter 1.1 with Core 2.6 or later keeps PostgreSQL and Supabase settings, baselines
  and migrations visible for review while the database engine isn't ready. Sandbox
  actions still need a ready project.
- SQLite projects on VS Code 1.149, which bundles SQLite 3.54.1, need Starter 1.1.1 and
  Core 2.7.0 or later; see [SQLite requirements](sqlite.md#requirements).
- Starter 1.3 with Core 2.10 or later reviews [Knex](configuration.md#native-knex-migrations)
  PostgreSQL migrations. The editor opens them as text and never runs them.
- Starter 1.4 names a failed migration from Core's saved result; for Supabase it needs
  Core 2.11 or later.
- **Prisma Migrate 7 and Prisma 8 RC are separate supported profiles.** Prisma 8 reviews
  compiled graphs without SQL navigation, SQL Insights or impact measurements. See
  [toolchain support](capabilities.md#supported-environments-and-toolchains).

If the dashboard says **Project package link needs repair**, VS Code can't safely use
the Rehearsal package because it lives outside your project. Install a copy inside the
project, as in the [tutorial](tutorial.md#2-download-the-example-project), or a reviewed
published package. Don't bypass the check.

## Direct GitHub installation

Open the [Starter releases](https://github.com/Ddupasquier/rehearsal-vscode/releases)
and select [Starter 1.4.5](https://github.com/Ddupasquier/rehearsal-vscode/releases/tag/v1.4.5).

1. Download `rehearsal-db-1.4.5.vsix` and `SHA256SUMS` from **Assets**.
2. Calculate the file's SHA-256:

   **macOS**

   ```sh
   shasum -a 256 /path/to/rehearsal-db-1.4.5.vsix
   ```

   **Linux**

   ```sh
   sha256sum /path/to/rehearsal-db-1.4.5.vsix
   ```

3. Compare it with that release's `SHA256SUMS`. **Stop if they differ.**
4. Choose **Extensions → … → Install from VSIX…** and select the verified file.
5. Save your work and reload only when ready if VS Code asks.

Keep the previous verified VSIX in case you need to roll back. Finish any running
Rehearsal commands before changing versions.

## Move from a preview through 0.1.18

Older previews used a different ID, `rehearsal-db.rehearsal`. Switching needs an
explicit uninstall; it isn't an automatic rename.

1. Finish Rehearsal commands in every project window. Stop an open sandbox session with
   **Ctrl+C** in its terminal, wait for the shell prompt and save your work.
2. Explicitly uninstall the legacy extension: search **`@id:rehearsal-db.rehearsal`**
   in **Extensions**, then choose its gear menu → **Uninstall**.
3. Run **Developer: Reload Window**. Remove the old extension from every profile where
   you'll use the new one.
4. Install **`rehearsal-db.rehearsal-db`** as described above and review its update
   preferences.

The new extension won't start while VS Code still reports the old ID. Switching keeps
your project settings, keys, baselines, databases and Storage. The extension's private
view state and update-check consent start fresh; shared VS Code settings, including
automatic-update choices, keep their values, so review them afterward. Nothing forces a
reload or interrupts commands.

## Optional automatic updates

The first dashboard offers two independent, initially unchecked choices: update the
extension and update the project's Core package. Both are off by default.
Manual updating stays available through [Releases and updates](updating.md).

Automatic extension updates verify the official VSIX and never force a reload.
Core updates need a compatible, verified npm installation and keep your settings;
unusual package sources, package managers or major-version changes need a manual
update. Active work defers installation. Review the dependency changes before you
commit them.

Change these choices with the dashboard's update controls or the
`rehearsal.automaticUpdates` setting. The extension checks for releases with your
permission. Core's interactive commands check npm separately. Set
`REHEARSAL_UPDATE_CHECK=off` or change **Check for updates** in the terminal guide
to disable Core's check. For help, see
[Keep Rehearsal up to date](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md#keep-the-canonical-installation-current).

## Privacy boundary

Starter has no telemetry. Passive inspection is read-only. For your protection,
process execution requires Workspace Trust. Optional extension update checks contact
public download services. Review exported reports before sharing them. Never post rows, credentials,
connection strings, private migrations or baseline files.

<a id="license-support-and-future-pro"></a>

## License and support

Included Starter features are free indefinitely for personal or commercial development
under the [Starter license](https://github.com/Ddupasquier/rehearsal-vscode/blob/v1.4.5/LICENSE).
No account, payment card, purchase, trial period, or license activation is required.
Core is separately [MIT-licensed](https://github.com/Ddupasquier/rehearsal-db/blob/main/LICENSE).

Support is best effort through [GitHub issues](https://github.com/Ddupasquier/rehearsal-db/issues).
Report vulnerabilities privately using [SECURITY.md](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/SECURITY.md).

## Try the free engine first

Follow [Getting started](getting-started.md) or the [hands-on tutorial](tutorial.md),
then open that same project in VS Code.
