# macOS

Requires macOS and an existing supported Node.js installation. Open Terminal in this
folder. Check your existing application without installing anything:

```sh
sh setup.command "/Users/you/Projects/my app"
```

After saving work, explicitly request installation with
`sh setup.command "/Users/you/Projects/my app" --install`, or use just
`--install-cli` / `--install-extension`. A release ZIP also marks the `.command`
file executable; invoking it from Terminal keeps results visible. This helper does
not bypass Gatekeeper, install a container engine or change OS security settings.

Review the [shared requirements, target version and upgrade boundaries](../README.md)
before installation. Existing 1.x projects require a deliberate manual upgrade.
