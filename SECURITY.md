# Security policy

## Scope

`dsh-workbench-context` is a read-only context tool. It never writes files, never runs shell commands, never opens
network connections and never modifies provider configuration. Its verification "plan" is text; it is not executed
by the plugin.

## What the tool reads

Only files inside the session workspace, resolved through the host `fs` service. The indexer skips
dependency and build directories (`node_modules`, `vendor`, `dist`, `build`, `out`, caches), never reads
secret files (`.env*`, `.npmrc`, `id_rsa`, `*.pem`, ...) or denied directories (`.ssh`, `.gnupg`, `.aws`, `.secrets`),
never follows symlinked directories, and enforces file-count, directory-count, depth, size, byte and time limits.

If you believe a path or pattern should be excluded and is not, please open an issue with the path shape only
(no secrets).

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting on this
repository, or contact the maintainer directly. You can expect an initial response within 7 days.

## Supply chain

The package declares no lifecycle scripts (no preinstall/install/postinstall/prepare) and ships only the files
listed in `package.json` `files`. The tarball SHA-256 of each release is recorded in the release notes.
