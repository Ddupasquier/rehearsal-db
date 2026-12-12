# Rehearsal security policy

Rehearsal handles sensitive database topology and may process sanitized derivatives of
production data. Do not include credentials, connection strings, raw data, or a real
baseline in a public report.

Report suspected vulnerabilities through the
[private security form](https://github.com/Ddupasquier/rehearsal-db/security/advisories/new)
in this repository. A GitHub account is required. Do not open a
public issue containing an exploit, secret, hosted target, or source record.

Security updates target the latest stable release. Update to the latest stable
release to receive fixes; older release candidates are not a maintained security line.
Reports concerning current `main` and prereleases are also welcome. A security fix may
tighten validation or refuse an unsafe workflow; it must not silently reinterpret
existing data or claim that a refused operation succeeded.

The threat boundary and remaining responsibilities live in
[docs/security-model.md](docs/security-model.md). Every
release candidate must pass secret-pattern checks, dependency and package-content
audits, installed-consumer fixtures and private-reporting verification. The
[release runbook](https://github.com/Ddupasquier/rehearsal-db/blob/main/docs/releasing.md) owns exact-artifact gates;
[compatibility](COMPATIBILITY.md) defines supported scope. Historical platform runs
do not qualify a different artifact or integration.
