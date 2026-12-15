# AGENT.md

The single source of truth for everyone working on Lavalink Manager: Claude, Codex, Gemini, Copilot, Cursor, any other AI tool, and human developers.

## Start here (all AI agents)

At the start of every session, before planning, editing or running anything:

1. Read this whole file.
2. Read [TODO.md](TODO.md) for the current phase, blockers and next open item.
3. Read `Unreleased` in [CHANGELOG.md](CHANGELOG.md) for recent work.
4. Check the actual code and Git state. If they disagree with these files, trust the code and fix the files.

The user's direct instructions take priority over this file.

Each tool looks for its own filename, so these small files only point here:

| File                              | Read by                                                 |
| --------------------------------- | ------------------------------------------------------- |
| `AGENTS.md`                       | Codex and other tools that use the AGENTS.md convention |
| `CLAUDE.md`                       | Claude Code                                             |
| `GEMINI.md`                       | Gemini CLI                                              |
| `.github/copilot-instructions.md` | GitHub Copilot                                          |

Never put project rules in the pointer files. Change them here so every tool sees the same version. To support another tool, add a pointer in the location it expects. If a tool loads no file automatically, tell it: "Read AGENT.md first."

### Handing over between agents

A different AI may continue the work, with no access to your conversation or private memory. Before stopping:

- Update TODO.md, marking partly finished items `[~]` with a note on what remains.
- Record lasting decisions in `docs/decisions/` and lasting rules here.
- State which checks ran, which failed and which could not be run.
- Do not undo another agent's work or decisions without a recorded reason.
- Do not rely on features that only one AI tool has. Use normal scripts and commands that anyone can run.

## What this is

A self-hosted web dashboard that deploys, configures, monitors and automatically updates multiple Lavalink servers across multiple Docker hosts. Its main purpose is to keep Lavalink and its plugins working when Discord changes its voice infrastructure, without anyone editing Compose files, replacing JARs or using SSH.

Discord is the first and default platform. The design must also allow other voice platforms, through Lavalink plugins or forks, depending on how each administrator sets things up. See [Platforms and forks](#platforms-and-forks).

Priorities, in order: reliability, security, low resource usage, automation, ease of management.

**Status:** the core platform works: database, API, jobs, secrets, accounts and dashboard. The agent connects Docker hosts, Lavalink versions are found on GitHub and in registries, and instances can be created, changed, networked and deleted. CI runs the agent and the images on real Docker Engines, on AMD64 and ARM64. The VPS has not been used yet. There is no configuration editor, plugin management or updater yet.

`§N` in TODO.md refers to section N of the original project specification.

## Architecture

`apps/updater` is still planned. Details are in [docs/architecture.md](docs/architecture.md), [docs/security-model.md](docs/security-model.md) and [docs/database.md](docs/database.md). Record any change in `docs/decisions/` and update this section.

| Path                | Role                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`          | Next.js dashboard. Talks only to the API and has no Docker access.                                                       |
| `apps/api`          | Backend API, WebSockets, job scheduler, update/plugin/source/backup/notification services. No Docker socket.             |
| `apps/agent`        | Runs on each managed host. The only component that performs Lavalink container operations. Connects outbound to the API. |
| `apps/updater`      | Small supervisor that replaces the dashboard's own containers, so updates survive the dashboard going down.              |
| `packages/shared`   | Zod schemas and types for the API and agent protocol.                                                                    |
| `packages/db`       | Schema, migrations and queries for SQLite (default) and PostgreSQL (optional).                                           |
| `packages/lavalink` | Version-specific adapters, config templates and the Lavalink REST/WS client.                                             |
| `packages/crypto`   | Secret encryption, key rotation and log redaction.                                                                       |

Stack: pnpm workspace, TypeScript (strict), Next.js, React, Tailwind CSS, shadcn/ui, Lucide, Monaco, Fastify, Kysely, Zod, Vitest, Playwright.

Data flow: browser → web → API → (agent's outbound connection) → agent → Docker Engine.

The local host uses the same agent as remote hosts. There is no separate local code path.

## Platforms and forks

Long-term goal: manage Lavalink nodes for platforms other than Discord without rewriting the core. Build the Discord path first, but keep these boundaries from the start.

Three separate choices describe an instance:

| Choice           | Meaning                                     | Examples                                         |
| ---------------- | ------------------------------------------- | ------------------------------------------------ |
| **Distribution** | Which server build runs                     | Official Lavalink, a fork, a custom image or JAR |
| **Platforms**    | Which voice services it serves, one or more | Discord, Fluxer, custom                          |
| **Plugins**      | What is added to it                         | YouTube source, LavaSrc, a platform plugin       |

Keep them independent. A fork may still target Discord, and one node may serve several platforms.

### Design rules

- Put platform behaviour in a platform adapter: voice requirements, compatibility checks, upstream sources to monitor, required plugins, client examples and diagnostics.
- Put build behaviour in a distribution adapter: release source, images, Java version, config template, API differences and health checks.
- Keep Discord-specific logic, including DAVE, close codes and gateway versions, inside the Discord adapter. Never apply it to an instance that does not serve Discord.
- Where an instance serves several platforms, report compatibility for each one separately.
- Use neutral names in shared code and the database, such as `platform` and `voice`. Store platform IDs as strings, since formats differ. Lavalink's own API fields keep their real names, such as `guildId`.
- Detect capabilities instead of assuming a fork matches official Lavalink. Anything unknown is "unverified".
- Never replace a fork with official Lavalink during an update, or the reverse, unless an administrator chooses to. Follow that distribution's own releases.
- Forks and third-party plugins are untrusted code until an administrator approves the source.
- Let administrators define a custom platform or distribution. Core management (lifecycle, config, logs, backups) must still work, with unsupported checks shown as unavailable.
- Add a built-in adapter only for a real, maintained integration that has been checked.

### Known example: Fluxer

Checked on 2026-12-15 from its README; not tested here.

- `SylveonDeko/lavalink-fluxer-plugin` v0.1.1 (2026-10-28) is a **plugin, not a fork**, and needs Lavalink 4.2.2 or newer. It is early-stage.
- Fluxer voice uses LiveKit, which Lavalink cannot join. The bot holds the voice connection, and the plugin streams PCM audio to it over a WebSocket at `/v4/fluxer/audio`.
- Discord bots can use the same node.
- Reverse proxies must also pass that extra WebSocket route. It carries uncompressed audio, about 1.5 Mbit/s per playing stereo player, so bandwidth matters.

A quick GitHub search found no Lavalink integration for Stoat (formerly Revolt). Search again before adding or ruling out any platform.

## Rules that must not be broken

### Security

- Only `apps/agent` and `apps/updater` may mount the Docker socket. A read-only socket mount is **not** a security boundary.
- The agent accepts a fixed list of typed, validated operations. Never add a generic Docker API passthrough.
- Only touch containers, networks and volumes carrying our management label or explicitly imported by an administrator.
- Encrypt secrets at rest with authenticated encryption. Never return them in ordinary API responses, or write them to logs, errors, audit records, notifications or diagnostics.
- Check permissions in the API for every route, including host and instance scope. Hiding a button is not access control.
- New instances bind to a private address. Public exposure needs explicit administrator confirmation.
- Plugin JARs are executable code. Verify checksums where published, and restrict custom uploads to authorised roles.
- Validate outbound URLs that users supply (SSRF) and every file path (traversal).

### Behaviour

- Never make destructive changes to an existing production deployment without explicit approval. Never silently delete volumes, databases or backups.
- Back up before every update. Roll back on failure, and stop after the configured number of attempts.
- Take the per-instance lock before any lifecycle operation. Changing one instance must not restart another.
- Preserve unknown YAML keys. Write config files atomically, and never replace a working config with an invalid one.
- Jobs must be persistent and safe to resume after a crash.

### Honesty

- Do not invent config keys, endpoints, versions or compatibility claims. Check upstream documentation first.
- Show "unverified" or "unavailable" when data is missing. Never show made-up statistics or assume a higher version is compatible.
- Metadata lookup is not playback. Label sources accordingly.
- No placeholder buttons, mock production integrations or unexplained TODO comments.
- Never report a test as passing unless it ran. List anything that could not be verified.

### Out of scope

- Account rotation, or IP rotation intended to evade platform enforcement. If an imported config contains Lavalink's `ratelimit.ipBlocks`, preserve it but do not generate or recommend it.
- Bypassing access controls, or collecting Google passwords.
- Making Redis or Kubernetes mandatory.

## Verified upstream facts

Checked on **2026-12-15**. These go stale, so recheck before relying on them. Versions here are for orientation only: the application must discover releases at runtime, never hardcode them.

### Discord voice

- Since **1 March 2026** Discord supports only end-to-end encrypted (DAVE) calls in DMs, group DMs, voice channels and Go Live streams. Voice close code `4017` means DAVE is required.
- Voice gateway v8 is recommended. Versions below 4 are rejected.

### Lavalink

- Latest release: **4.3.0** (2026-12-12). Previous: 4.2.2 (2026-03-06).
- DAVE support first shipped in **4.2.0**. Treat earlier v4 releases and all of v3 as unable to join channels that require DAVE. Keep v3 as a clearly marked legacy option.
- DAVE also needs an updated bot client library: the voice state gained a required `channelId` field. Updating the server alone is not enough, and the UI must say so.
- Requires Java 17 or newer. In 4.3.0 the Alpine and Distroless images use Java 25, and the Ubuntu image uses Java 17.
- 3.7.13 is the last v3 release. v3 needs Java 11 and has its API under `/v3` since 3.7.0.
- Each branch is built as an image tag. New work lands on `dev`, so that is the nightly build. `master` follows at a release.
- The GitHub API gives 60 requests an hour without an account. An unchanged answer to an ETag is free.
- Images are at `ghcr.io/lavalink-devs/lavalink`. 4.3.0 publishes amd64, arm64 and arm; its `-alpine` and `-distroless` variants publish amd64 and arm64 only.
- Upstream officially supports Linux AMD64 only. ARM64 is listed as working, on a best-effort basis.

### Plugins

| Plugin         | Repository                     | Latest release      |
| -------------- | ------------------------------ | ------------------- |
| YouTube source | `lavalink-devs/youtube-source` | 1.18.2 (2026-07-27) |
| LavaSrc        | `topi314/LavaSrc`              | 4.8.3 (2026-05-22)  |
| LavaSearch     | `topi314/LavaSearch`           | 1.0.0 (2023-12-03)  |
| LavaLyrics     | `topi314/LavaLyrics`           | 1.1.0 (2025-08-07)  |
| SponsorBlock   | `topi314/Sponsorblock-Plugin`  | 3.0.1 (2024-07-22)  |

Compatibility of these with Lavalink 4.3.0 has **not** been tested here.

### YouTube plugin

- Maven coordinates: `dev.lavalink.youtube:youtube-plugin`, from `https://maven.lavalink.dev/releases`.
- The built-in source must be off (`lavalink.server.sources.youtube: false`).
- OAuth is supported by the `TV` and `ANDROID_VR` clients, each with its **own** refresh token (`oauth.tv`, `oauth.vr`).
- The plugin runs the device-code flow itself and prints the code to its log. Tokens can be read and set at `/youtube` and `/youtube/vr`.
- Upstream warns that OAuth can get the account terminated and advises against using a primary account. Show this before linking.

**Token leak risks to design around:**

1. `GET /youtube` returns the refresh token, so anyone with the Lavalink password can read it. Warn when linking an account to a shared or public node, and block the path in generated proxy configs.
2. `GET /youtube/oauth/{refreshToken}` puts the token in the URL. Do not use it from the manager.
3. The example config enables request logging with payloads and query strings, which could record a token sent to `POST /youtube`. Turn payload logging off in our templates and redact logs in the agent before they leave the host.

### Sources

- <https://lavalink.dev> and <https://github.com/lavalink-devs/Lavalink>
- <https://github.com/lavalink-devs/youtube-source>
- <https://github.com/topi314/LavaSrc>
- <https://docs.discord.com/developers/topics/voice-connections>
- <https://daveprotocol.com>
- <https://docs.docker.com/reference/api/engine/>

## Development environment

Found on the current Windows 10 machine on 2026-12-15:

| Tool                | State                                     |
| ------------------- | ----------------------------------------- |
| Node.js             | 24.14.0                                   |
| pnpm                | 10.28.2                                   |
| Git                 | 2.51.0                                    |
| Java                | 11, too old to run Lavalink directly      |
| Docker, WSL, Podman | Not installed, **and must stay that way** |

The owner has decided not to install Docker on this PC. Do not install it, suggest it or write scripts that need it locally. Code, lint, type checks, unit tests and non-Docker builds run on the PC. Everything that needs Docker runs on the VPS.

### Commands

| Command                                           | Purpose                                                                              |
| ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pnpm install`                                    | Install dependencies                                                                 |
| `pnpm dev`                                        | Run the API (port 4000) and dashboard (port 3000) while you work                     |
| `pnpm build` and `pnpm start`                     | Run the production build                                                             |
| `pnpm test:e2e`                                   | Browser tests against the production build. Run after changing the dashboard or API. |
| `pnpm check`                                      | Format check, lint, type check, tests and build. Must pass before an item is done.   |
| `pnpm format`                                     | Fix formatting                                                                       |
| `pnpm test`                                       | Tests only                                                                           |
| `pnpm remote <check\|deploy\|test\|agent\|clean>` | Remote Docker server, see [docs/testing.md](docs/testing.md)                         |

Keep TypeScript at 6.0 until typescript-eslint supports 7 ([decision 7](docs/decisions/0007-typescript-6.md)).

### Code conventions

- New API route: set `permission` (routes are closed by default), add `fresh` for dangerous actions, record an audit entry in the same transaction, and add its text to `apps/web/src/components/parts/audit-text.ts`.
- Request and response types come from `packages/shared`. The dashboard checks forms with the same schemas.
- Inside a database transaction use `trx`, never `db`. SQLite has one connection, so `db` would wait forever.
- Never edit a migration that has been released. Add a new one.
- Call an agent with `agents.run(hostId, operation, input, { operationId })`. In a job, build `operationId` from the job ID and step, so that a repeated step is not done twice.
- New agent operation: add it to `packages/shared/src/operations.ts` with strict schemas, check ownership before any change in `apps/agent/src/operations.ts`, and add it to `apps/agent/live/scenario.ts`. Compare new requests with the official Docker API definition, then teach the fake engine.
- Versions come from `context.versions`, and builds and platforms from `context.catalogue`. Use `versions.resolve(software)` to choose what to run, and the image by digest. Never compare version text yourself: use the helpers in `packages/lavalink/src/versions.ts`.
- Everything read from the internet goes through `fetchOutbound`, and is checked with a schema.
- Routes for one host use `scope: 'host'`, and lists use `scope: 'any'` and leave out what the person may not see.
- Operations on a host or instance are jobs with a `resource`, which also acts as their lock.
- Routes for one instance use `scope: 'instance'`. Changes to a container belong in `apps/api/src/services/lifecycle.ts`, where each step must be safe to repeat and to undo. Saved and running settings are kept apart ([decision 11](docs/decisions/0011-saved-and-running-settings.md)).
- Response schemas must work in both directions, so use `.overwrite()` instead of `.transform()` in anything that the API also returns.
- In queries with a join, write the table before each column. The same name in two tables fails only when the query runs.
- `scripts/smoke.mjs` uses a new installation on real Docker. Extend it when a feature changes what containers do.
- Declare every dependency in the package that imports it. Files left in `node_modules` can hide a missing one until CI runs.
- Next.js 16 differs from older versions. Read its guides in `apps/web/node_modules/next/dist/docs` before using a feature.

### Remote Docker testing

Status: scripts are ready, but **the VPS is not connected yet**. It needs an SSH alias named `lavalink-test`.

- Connect with a key through an SSH alias in the user's own SSH config. Never put the VPS address, username, keys or passwords in this repository, and never ask for a password in chat.
- Treat the VPS as a live server. Before the first test, look at what is running and confirm with the owner that it is the right machine.
- Use a dedicated folder and the Compose project name `lavalink-manager-test`. Label every test container, network and volume with `lavalink-manager.test=true`.
- Only stop or delete resources carrying that label. Never run `docker system prune` or similar host-wide clean-up.
- Set CPU and memory limits on test containers, check ports are free first, and bind to `127.0.0.1`. Reach the dashboard through an SSH tunnel.
- Never expose the Docker API over TCP.
- Do not restart Docker, reboot the VPS, or change its firewall or packages without the owner's approval. Reboot and Docker-failure tests need a disposable server.
- Clean up test resources afterwards and say if anything was left behind.

Do not mark Docker-dependent items done until they have passed against a real Docker Engine. A VPS covers only its own CPU architecture, so ARM64 still needs a separate check.

## Working practice

1. Take the next open item in TODO.md, working through phases in order.
2. Check current upstream documentation for anything external.
3. Build the API, UI, permission checks and tests together, so each feature is finished when it lands.
4. Run lint, type check, tests and build. Fix what breaks.
5. Tick the item in TODO.md and add user-visible changes to [CHANGELOG.md](CHANGELOG.md) under `Unreleased`.

Use sensible defaults for ordinary decisions instead of asking. Ask before destructive or outward-facing actions, such as publishing images or pushing to a remote.

An item is done when it works through the dashboard, enforces permissions, handles failure, has passing tests and is documented.
