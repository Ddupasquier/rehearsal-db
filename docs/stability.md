# Core compatibility and upgrades

Use [npm](https://www.npmjs.com/package/@rehearsal-db/core) for Core and the
[VS Code Marketplace](vscode.md#install-from-marketplace) for Starter. They have
independent version numbers. Check the [current releases](capabilities.md#published-release-snapshot)
before you update.

## What becomes a compatibility promise

Within a stable major version, you can rely on the documented CLI commands, JSON
results, config and policy formats, package exports, types and supported environments.
This includes how Core checks resource ownership, credentials and database targets.
See the [public contracts](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md#public-contracts)
for the full list.

Patch releases can fix bugs and improve messages. Minor releases can add compatible
features. Breaking changes require a new major version and migration guidance.
For scripts, use documented JSON fields. Terminal formatting, message text,
temporary filenames and internal source paths can change.

## npm channels

A normal install uses `latest`, the stable Core release. The `beta` tag tracks
prerelease versions, including release candidates. Check the
[compatibility matrix](https://github.com/Ddupasquier/rehearsal-db/blob/main/COMPATIBILITY.md)
before choosing a version.

## Upgrading from Core 1.x

Core 2.0 changes how long the app and database run when you omit lifecycle settings.
Explicit `keep-until-stop` settings keep the previous behavior. Read the
[2.0 upgrade guide](updating.md#moving-from-core-1x-to-20) before changing major
versions. Compatible automatic updates stay within your major version.

Your config stays on schema version 1. You can update without resetting your data,
replacing your baseline or deleting recovery files.

## Upgrading from a 0.1 release candidate

Review the [changelog](https://github.com/Ddupasquier/rehearsal-db/blob/main/CHANGELOG.md)
and [lifecycle changes](updating.md#moving-from-core-1x-to-20). Follow the
[update instructions](updating.md#how-do-i-update) for your existing project.
Keep your data, keys and baseline. Review the lockfile changes and run
`npx --no-install @rehearsal-db/core doctor` before your next rehearsal.
