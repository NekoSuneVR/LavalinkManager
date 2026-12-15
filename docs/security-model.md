# Security model

Controls for accounts, secrets, the API and agents are built. Those for Lavalink, plugins and updates are the design for later phases. Update this whenever a trust boundary changes.

## What we protect

1. **The Docker hosts.** Access to the Docker socket is equal to root on that host.
2. **Linked account tokens**, above all YouTube refresh tokens.
3. Lavalink passwords, API keys, backup keys and notification credentials.
4. Availability of running nodes.

## Trust boundaries

| Boundary                   | Not trusted                           | Control                                                       |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------- |
| Browser to API             | Every request                         | Session or API key, permission check, validation, CSRF checks |
| API to agent               | Each side, until proven               | TLS, signed challenge, schemas, operation allowlist           |
| Agent to Docker            | Anything built from user input        | Typed fields only, label check, no passthrough                |
| Manager to internet        | All responses, release notes and JARs | Schema validation, size limits, checksums, HTML sanitising    |
| Lavalink container to host | Plugins, which are third-party code   | Resource limits, no privileges, no socket, own network        |

## Main threats

| Threat                                                | Response                                                                                                                                                                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stolen dashboard session                              | Short-lived sessions in `HttpOnly`, `Secure`, `SameSite` cookies; revocation; two-factor; fresh sign-in for dangerous actions                                                                                                           |
| **API fully compromised**                             | The attacker can run allowlisted operations on managed instances, including code inside Lavalink containers through plugins. They cannot request privileged containers or touch unmanaged ones. This is the reason for the agent split. |
| Stolen agent key                                      | It identifies one host only, and gives no access to the API. Revoking it disconnects the agent. It gives no access to other hosts.                                                                                                      |
| Fake manager                                          | Agents verify TLS, and the manager's address is part of the signed challenge                                                                                                                                                            |
| User limited to one instance                          | The API checks host and instance scope on every route, and returns 404 for resources the user may not know about                                                                                                                        |
| Malicious plugin or fork                              | Source must be approved by somebody with `distributions.manage`, checksum recorded, upload limited by role, clear warning that it runs code                                                                                             |
| SSRF through webhooks, custom repositories or proxies | Resolve the name, block private and link-local addresses, connect to the checked address, recheck redirects. Administrators can allow specific private targets.                                                                         |
| Path traversal in JAR names, backups or imports       | Generated file names, archive entries checked before extraction, no links followed                                                                                                                                                      |
| Tampered update                                       | Images pinned by digest, release files checked against published checksums where available                                                                                                                                              |
| Leaks through logs                                    | Redaction in the agent before sending, and again in the API before storing                                                                                                                                                              |

## Secrets

- Each secret is encrypted with AES-256-GCM under its own random data key. The master key encrypts the data keys, so rotating it does not re-encrypt every secret.
- The secret's ID and purpose are authenticated with the ciphertext. A value copied to another row will not decrypt.
- The master key comes from an environment variable or a Docker secret file, never the database. Losing it makes stored secrets unrecoverable, so the log says to back it up when it is created.
- API responses contain only whether a secret is set, when it changed and a masked hint.
- Passwords use Argon2id. API keys and enrolment tokens are random, and only their hashes are stored.
- An agent stores its private key and no other secret. The environment of a container passes through it to Docker, and is not logged or saved.

**Unavoidable exposure:** Lavalink and its plugins read credentials from `application.yml` in plain text. Anyone with Docker access on that host can read them. The dashboard will say so.

## YouTube tokens

The YouTube plugin creates risks that encryption on our side cannot remove:

- `GET /youtube` and `GET /youtube/vr` return the refresh token to anyone with the Lavalink password. Sharing a node's password therefore shares the linked account.
- `GET /youtube/oauth/{refreshToken}` puts a token in the URL, where logs can capture it.
- Lavalink's example config logs request payloads, which could include tokens sent to `POST /youtube`.

Controls:

1. Show the risk when linking an account, and more strongly for public or shared nodes.
2. Block `/youtube` and everything below it in generated reverse proxy configurations.
3. Turn off payload and query string logging in our templates.
4. Never call the token-in-URL route.
5. Redact known token formats and all stored secret values from logs.

Proxy rules do not protect a node whose Lavalink port is directly reachable. The dashboard must warn about that combination.

## Network defaults

- Instances bind to `127.0.0.1` unless the administrator chooses another address.
- Choosing a public or wildcard address needs explicit confirmation and is audited.
- Docker changes firewall rules itself when it publishes a port, which can bypass tools such as UFW. Diagnostics must not assume that a UFW rule protects a published port.

## Roles

Permissions are individual actions, such as `instances.operate` or `plugins.upload`. Roles are sets of them, optionally limited to certain hosts or instances.

| Role           | Scope of actions                                                             |
| -------------- | ---------------------------------------------------------------------------- |
| Owner          | Everything, including owners, encryption keys and dashboard updates          |
| Administrator  | Everything except managing owners and encryption keys                        |
| Server Manager | Instances, networking, configuration, updates and backups                    |
| Plugin Manager | Plugins and source settings. Uploading custom JARs is a separate permission. |
| Monitoring     | Status, metrics and redacted logs                                            |
| Read-only      | Status and settings without secrets                                          |

## Signing in

- Sessions last until they expire or are ended. Only a hash of the token is stored. Changing a password or disabling an account ends them, including open live connections.
- Dangerous actions need a sign-in from the last 10 minutes, so a stolen session alone is not enough.
- API keys cannot manage users, roles, keys, secrets or encryption, whatever their owner may do.
- Nobody can give a permission they do not have, and the last active owner cannot be removed.
- Accounts from a provider are never matched by name or email. Linking is done by the signed-in person.
- Wrong passwords are limited per address and per username. A stranger can therefore block a username for 15 minutes.
- Limits per address rely on the reverse proxy. If the dashboard is reachable without one, visitors can pretend to have another address.

## Agents

- Enrolment tokens work once, expire after 15 minutes, and are shown only when they are made. Making one, shutting out an agent and removing a host need a recent sign-in and are audited.
- The agent and the dashboard show the same fingerprint of the agent's key, so an administrator can check that the right server connected.
- Every container that the manager creates has no added privileges, all capabilities dropped, `no-new-privileges`, and limits for memory, processor, processes and log size. The agent sets these itself, and no request can turn them off.
- People with `hosts.read` see the names of all containers, networks and volumes on that host, including those that the manager does not manage. Give the permission for single hosts if that matters.
- The token file for the local agent can be read by every user who can open its folder, because the API and the agent may run as different users. Put it on a volume that only those two containers use.

## Audit

Every state change and every failed sign-in is recorded with actor, action, target, result and time. Entries are never edited through the API, and never contain secret values.
