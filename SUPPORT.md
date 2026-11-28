# Support

Use GitHub Issues for reproducible defects and setup problems that include a synthetic
reproduction. Include operating system, architecture, Node version, Supabase CLI version,
Docker engine, the failing command, safe diagnostics, and the smallest reproduction.
Search existing reports before opening a new issue.

Run `npx rehearsal support` or choose **Get help** in the guide to collect the environment
and readiness portion without assembling it by hand. The report intentionally excludes
project paths, row values, credentials, migration SQL, and baseline identifiers. Review
the report before pasting it into an issue.

Do not include credentials, connection strings, source rows, baseline artifacts, private
URLs, or proprietary migrations. Report security problems through private vulnerability
reporting as described in [SECURITY.md](SECURITY.md).

The supported matrix and major-version compatibility policy are defined in
[COMPATIBILITY.md](COMPATIBILITY.md); unsupported environments are welcome as clearly
labelled experiments but cannot be treated as verified behavior.

Support is community-based; no response-time guarantee or production SLA is offered.
