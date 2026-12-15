# Rehearsal for VS Code

The free **Rehearsal DB** extension puts Rehearsal in a dashboard inside VS Code. It
shows whether your project is ready, lists the migrations a rehearsal would apply, runs
them on a throwaway copy of your database and lets you open your app against that copy,
with buttons instead of commands. It drives the Rehearsal command-line tool installed in
your project, so the same safety checks apply.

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
- [License and support](#license-support-and-future-pro)

## What you can do

- See whether your project is ready to rehearse, and the next thing to do.
- Read the exact migrations a rehearsal will apply, then approve and run them.
- Rehearse a migration from its own file, and see its last result in the status bar.
- See which migration failed, and where.
- Open your app against the rehearsed database and try it by hand.
- Review settings changes, clean up local resources and export a redacted report.

The extension's ID is **`rehearsal-db.rehearsal-db`**, published by **`rehearsal-db`**.
Install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db)
or from a verified GitHub VSIX.

## Install and open your project

### Before you start

You need:

- desktop VS Code on macOS or Linux, or on Windows with WSL 2;
- Rehearsal installed in your project, which step 1 below covers;
- Docker, or another Docker-compatible app, running, for PostgreSQL and Supabase.
  SQLite doesn't need it.

You do not need the extension source repository.
[Compatibility](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
lists the exact versions.

### Install from Marketplace

1. Open your application's folder, the one with `package.json` and your migrations, and
   install Rehearsal there if it isn't already:

   ```bash
   npm install --save-dev @rehearsal-db/core
   ```

2. Open **Extensions**, search **`@id:rehearsal-db.rehearsal-db`**, check that the
   publisher is **`rehearsal-db`** and choose **Install**. An older preview called
   `rehearsal-db.rehearsal` is a different package; to switch from it, see
   [Move from an older preview](#move-from-a-preview-through-0118).
3. When VS Code asks whether you trust the folder's authors, review it and trust it.
   The extension only reads your project until you do.
4. Open the Command Palette and choose **Rehearsal: Open Dashboard**.
5. Follow the **Next best step** card on the dashboard's Overview.

### Windows: use WSL 2

Follow the [WSL 2 Linux-workspace setup](getting-started.md#windows-use-a-wsl-2-linux-workspace).
Install the extension into the Linux extension host and keep the project on its Linux
filesystem. WSL compatibility remains a preview; native Windows inspection and foreground
actions refuse before launching a child process.

Browser-based VS Code, Codespaces, SSH and Dev Containers have no end-to-end support claim.
Check the [platform matrix](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#operating-systems-and-execution-location)
before using another kind of VS Code window.

## Your first rehearsal in VS Code

1. **Get your project ready.** Opening the dashboard never starts a database or runs a
   migration; it only checks your project. Until your project is set up, **Next best
   step** names what's missing. If Rehearsal isn't in your project yet, it offers
   **Install Rehearsal**. Then **Open guided setup** opens Rehearsal's guide in
   VS Code's terminal, where you create the settings file and the sample-data
   baseline; [Getting started](getting-started.md) explains each step. When the guide
   says **Stage 4 of 4**, choose **Refresh** on the dashboard.
2. **Review the migrations.** When migrations are waiting, **Next best step** offers
   **Review migrations** and **Run rehearsal**. **Migrations** lists the ones your
   baseline doesn't include yet. Read them, then choose **Run rehearsal** and confirm.
3. **Read the result.** The run happens in VS Code's terminal. When it finishes, the
   dashboard and status bar show whether it passed. If it failed, **Activity &
   reports** explains why and suggests what to do next, naming the migration when
   Core knows it.
4. **Try your app.** Choose **Open sandbox** to start your app against the rehearsed
   database, then open the local address it prints in the terminal.

The [extension guide](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md)
explains every page, control and message.

## Everyday editor workflow

Open the dashboard, fix anything it says isn't ready, review the waiting migrations and
approve the exact run. Save your migration files before you review them. Use the sandbox
app for hands-on checks, then look at the results and export a redacted report if you
need one. While Rehearsal is busy with a command, wait for it or cancel it from where it
started before beginning another.

To rehearse while you're editing a migration, choose **Rehearse This Migration** in the
editor's title bar. The status bar shows that migration's last result.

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
project, as in the [tutorial](tutorial.md#2-make-a-temporary-project), or a reviewed
published package. Don't bypass the check.

## Direct GitHub installation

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
`rehearsal.automaticUpdates` setting. The command-line guide's release check has its own
preference; neither turns the other on. Exact settings and blocked-update recovery are
in [Keep the canonical installation current](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/docs/extension-guide.md#keep-the-canonical-installation-current).

## Privacy boundary

Starter has no telemetry. Passive inspection is read-only; process execution requires
Workspace Trust. Update checks you've agreed to contact public download services, not a
Rehearsal account service. Review exported reports before sharing them, and never post
rows, credentials, connection strings, private migrations or baseline files.

<a id="license-support-and-future-pro"></a>

## License and support

Included Starter features are free indefinitely for personal or commercial development
under the [Starter license](https://github.com/Ddupasquier/rehearsal-vscode/blob/v1.4.3/LICENSE).
No account, payment card, purchase, trial period, or license activation is required.
Core is separately [MIT-licensed](https://github.com/Ddupasquier/rehearsal-db/blob/main/LICENSE).

Support is best effort through [GitHub issues](https://github.com/Ddupasquier/rehearsal-db/issues).
Report vulnerabilities privately using [SECURITY.md](https://github.com/Ddupasquier/rehearsal-vscode/blob/main/SECURITY.md).

## Try the free engine first

Follow [Getting started](getting-started.md) or the [hands-on tutorial](tutorial.md),
then open that same project in VS Code.
