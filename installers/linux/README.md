# Linux

Requires Linux and an existing supported Node.js installation. Check an existing
application without installing anything:

```sh
sh setup.sh "/home/you/projects/my app"
```

After saving work, explicitly request installation with
`sh setup.sh "/home/you/projects/my app" --install`, or use just
`--install-cli` / `--install-extension`. No sudo, system packages, Docker startup,
containers or database operation is requested. Docker CLI presence does not prove
the engine is running or that your account has access.

For WSL use WSL 2 and a project inside its Linux home filesystem. Windows-mounted
projects such as `/mnt/c/...`, Windows-backed bind mounts and unknown filesystems
are refused. In WSL request only `--install-cli`, then install the editor component
from the Extensions view of a VS Code window connected to WSL; `--install` and
`--install-extension` refuse before installing anything.

Review the [shared requirements, target version and upgrade boundaries](../README.md)
before installation. Existing 1.x projects require a deliberate manual upgrade.
