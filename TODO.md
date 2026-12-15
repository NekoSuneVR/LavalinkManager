# TODO

Implementation checklist for Lavalink Manager. Rules and architecture are in [AGENT.md](AGENT.md); finished work is recorded in [CHANGELOG.md](CHANGELOG.md).

- `[ ]` open, `[x]` done and tested, `[~]` in progress, `[!]` blocked or unverified (say why)
- `§N` is the section of the original specification.
- Each feature includes its API, dashboard page, permission checks, audit entries and tests.

**Current phase:** 4. Phases 1 to 3 are written. Items marked `[~]` wait for a real Docker Engine, CI or real accounts, unless they say something else

## Blockers

- [!] Docker testing runs on a remote VPS, never on the development PC (owner's decision). CI also has a real Docker Engine on AMD64 and ARM64, which covers the main path. The VPS still has to show real network addresses, other services and reboots. See "Remote Docker testing" in AGENT.md.
- [!] Real YouTube linking needs an authorised, non-primary Google account to verify.
- [!] Spotify, Apple Music, Deezer, Tidal and similar sources need their own credentials to verify.
- [!] ARM64 needs a real run on a Raspberry Pi 5 or ARM64 server. Emulated builds alone do not prove it.

## Phase 0: Planning and foundations (§2, 3, 40, 42, 44)

- [x] Inspect the repository (empty)
- [x] Check current Lavalink, plugin and Discord voice status
- [x] Create TODO.md, AGENT.md and CHANGELOG.md
- [x] Make AGENT.md the shared entry point for all AI tools, with pointer files
- [x] Review LavaSrc and other source authentication methods
- [x] Review Docker Engine API versions to support
- [x] `docs/architecture.md`, including the agent protocol
- [x] Define the platform and distribution adapter interfaces (see AGENT.md), with Discord and official Lavalink as the first of each
- [x] `docs/security-model.md`, including threats and trust boundaries
- [x] `docs/database.md`
- [x] `docs/testing.md` and `docs/deployment.md`
- [x] `docs/decisions/` for significant choices
- [x] Initialise Git, `.gitignore`, licence and README
- [x] pnpm workspace, strict TypeScript, ESLint, Prettier, Vitest
- [x] Remote test scripts: check, deploy, test and clean (`pnpm remote`), tried against a fake Docker only
- [!] Run the remote scripts on the real VPS. Needs the `lavalink-test` SSH alias (see docs/testing.md)
- [x] CI for pull requests

**Done when:** an empty workspace lints, type checks, tests and builds in CI.

## Phase 1: Core platform (§2, 3, 29, 30, 32, 38, 39)

### Database

- [x] SQLite schema and migrations
- [x] PostgreSQL support. The suite passes on a real PostgreSQL 17 server in CI
- [x] Configurable retention and pruning

### API

- [x] Versioned REST API with consistent errors, validation and pagination
- [x] OpenAPI specification and Swagger UI
- [~] Authenticated WebSocket channel. Job progress works. Status, logs and metrics are added with the features that produce them (phases 2, 3 and 9)
- [x] Rate limiting and idempotency keys
- [x] Structured logging with secret redaction

### Jobs

- [x] Persistent scheduler that recovers interrupted jobs after a restart
- [x] Per-resource locks, queues, retries with exponential backoff

### Secrets

- [x] Authenticated encryption with a master key from environment or Docker secret
- [x] Key rotation, secret references, masking, replacement and revocation

### Authentication and access

- [x] One-time administrator setup
- [x] Password hashing, sessions, CSRF protection, security headers
- [x] Two-factor authentication and recovery codes
- [x] Roles: Owner, Administrator, Server Manager, Plugin Manager, Monitoring, Read-only
- [x] Host-scoped and instance-scoped permissions
- [x] Scoped API keys
- [~] OIDC and Discord sign-in. Tested against a simulated provider. Not tried with a real Zitadel or Discord application yet
- [x] SSRF, path traversal and upload protection helpers (used from Phase 2 onwards)
- [x] Audit log with search, filters, pagination and export

### Dashboard shell

- [x] Responsive layout, collapsible sidebar, dark/light/system themes
- [x] Shared tables, forms, dialogs, toasts, and loading, empty and error states
- [x] Status badges that use text and icon as well as colour

### Follow-up

- [ ] Too many wrong passwords block a username for 15 minutes, even for its owner. Consider letting known devices through

**Done when:** an administrator can set up, sign in, manage users and keys, and see audited actions. Covered by `pnpm test:e2e`.

## Phase 2: Agent and Docker hosts (§3, 20, 29, 37)

Everything below works with a fake Docker Engine and a real agent process. `[~]` items still have to pass on a real one: run `pnpm remote agent` once the VPS is connected. The `docker` and `images` jobs in CI already do this for the main path.

- [x] Agent protocol: outbound, encrypted, typed and versioned
- [x] One-time enrolment tokens and unique, revocable agent credentials
- [x] Heartbeat, reconnection and stale-state marking
- [~] Fixed operation allowlist, limited to labelled resources. Importing existing containers follows in Phase 4
- [x] Container, network, volume and image operations
- [x] Host facts: OS, architecture, CPU, memory, storage, Docker version
- [~] Discover IPv4, IPv6, private, public and Tailscale addresses. Needs a Linux host to confirm
- [~] Detect used ports, including those held by non-managed services. Needs a Linux host to confirm
- [x] Local host registration through the same agent
- [x] Remote agent install instructions and packaged image. CI builds it and starts it with deploy/compose.yml
- [x] Pages: Docker Hosts, Remote Agents, Host Details

**Done when:** local and remote hosts stay connected through restarts, and unrelated containers cannot be touched.

## Phase 3: Instances and networking (§4, 5, 6, 28, 37)

### Versions

- [x] Discover releases from GitHub and the container registry, with caching and rate-limit handling
- [x] Track release notes, channel, digest, Java and CPU architectures
- [~] Version adapters for v4 and legacy v3. API paths, Java and generation are done, and used to check running servers. Configuration differences follow in Phase 4
- [x] Stable, beta, prerelease, nightly and pinned versions
- [~] Custom images, forks and JAR files. They can be added, checked, chosen and run, tested with the fake engine only. Images that need a login are not supported
- [x] Mark obsolete versions, and those without DAVE support when the instance serves Discord
- [x] Store distribution and platforms on each instance, defaulting to official Lavalink and Discord

Lifecycle and networking work with a fake Docker Engine and a real agent process. `[~]` without a reason means: still has to pass on a real one. How it works is in [docs/instances.md](docs/instances.md).

### Lifecycle

- [~] Create, start, stop, force stop, restart, rename, clone, delete. Create and delete passed through the whole system on a real engine, start, stop and restart through the agent only
- [~] Rebuild, recreate, import and export. Import reads files that the manager exported. Adopting containers that already exist follows in Phase 4, because it must keep their `application.yml`
- [x] Maintenance mode, groups, labels and tags
- [~] CPU, memory, JVM, environment, restart policy and storage settings
- [x] Secure password generation
- [x] Warn when a request exceeds host resources
- [x] Refuse images for the wrong architecture
- [x] Beginner wizard and advanced mode
- [x] Independent operation locks

### Networking

- [~] IP binding, with private as the default
- [x] Manual and automatic port allocation, ranges and reservations
- [~] Conflict detection covering IPv4/IPv6 wildcards, host networking and other services
- [~] Bridge, host and custom networks, static container IPs, aliases and DNS
- [~] Outbound IP and proxy settings where supported
- [~] Edit mappings after deployment, with safe recreation
- [~] Separate display of host, container, public, private, outbound, advertised and NAT addresses. All but the container's: only a fixed one is shown, and not the one that Docker chose
- [~] Connectivity tests and firewall diagnostics. They test from the manager and the agent, and explain Docker's firewall rules. They do not read the rules of the host
- [x] Explicit approval step before public exposure

### Pages

- [~] Instances, Create Instance, Instance Details (all 14 tabs by the end of Phase 10). Overview, Settings, Network and Activity exist. The others come with their features
- [x] IP and Port Management, Network Management

**Done when:** several instances run side by side, and changing one leaves the others running.

## Phase 4: Configuration and audio (§11, 19)

- [ ] Adopt existing Lavalink containers that an administrator chooses, keeping their configuration
- [ ] Visual editor and Monaco YAML editor with schema support
- [ ] Version-specific validation and templates
- [ ] Keep unknown keys, comments where possible, and custom values
- [ ] Staged changes, diff, revision history and restore
- [ ] Atomic writes and automatic rollback on failed start
- [ ] Show whether a change needs a restart or recreation
- [ ] Secret masking, import, export and reset to defaults
- [ ] Audio settings with Low Resource, Raspberry Pi, Balanced, High Quality, High Capacity and Custom profiles
- [ ] Safe logging defaults: request payload logging off
- [ ] Pages: Configuration Editor, Configuration History, Audio Settings

**Done when:** an invalid config can never take down a working instance.

## Phase 5: Plugins (§12, 13)

- [ ] Catalogue from trusted GitHub repositories and Maven metadata
- [ ] YouTube source, LavaSrc, SponsorBlock, LavaSearch and LavaLyrics definitions
- [ ] Install, uninstall, enable, disable, configure, upgrade, downgrade, pin
- [ ] Plugin-specific forms and generated configuration
- [ ] Soundy (`lpaiu-cs/soundy-plugin`), which is only a JAR on GitHub
- [ ] Manage what deploy/music runs: helper containers next to an instance (yt-cipher, webpo-generator, token server), with stored passwords
- [ ] Config migration where supported
- [ ] Custom JARs, Maven repositories and sources, for authorised roles only
- [ ] Checksum verification
- [ ] Dependency and compatibility matrix with an "unverified" state
- [ ] Pages: Plugin Marketplace, Installed Plugins, Plugin Compatibility

**Done when:** plugins can be installed, removed and reverted without editing YAML.

## Phase 6: Automatic updates (§8, 9, 13)

- [ ] Update checks for Lavalink, images, plugins and Java
- [ ] Policies: automatic, download then approve, notify only, manual
- [ ] Global defaults with instance, plugin and host overrides
- [ ] Intervals, custom schedules and maintenance windows
- [ ] Staged workflow: discover, check, back up, download, verify, stage, apply, test, record
- [ ] Checks for resources, compatibility and active players
- [ ] Defer while players are active, with administrator override
- [ ] Post-update checks: REST, WebSocket, plugins and sources
- [ ] Automatic rollback of version, plugins and config
- [ ] Loop prevention and failure thresholds
- [ ] Resume or roll back updates interrupted at any step
- [ ] Group compatible Lavalink and plugin updates into one restart
- [ ] Rolling updates and parallel limits
- [ ] Keep previous digests and plugin artifacts
- [ ] Minimal pre-update backup (extended in Phase 10)
- [ ] Pages: Available Updates, Update Queue, Update History, Maintenance Schedules

**Done when:** a deliberately broken update rolls back unattended, including after a crash part way through.

## Phase 7: Discord compatibility (§10)

- [ ] Monitor Discord docs and changelog, Lavalink releases and plugin releases
- [ ] Requirement records with source link and last-checked time
- [ ] Discord adapter holding all Discord-only checks
- [ ] DAVE rule: Lavalink 4.2.0 or newer, plus a compatible bot client
- [ ] Detect voice close codes such as `4017` where observable
- [ ] Statuses: compatible, update available, warning, unsupported, breaking change, unverified, waiting for upstream
- [ ] Feed verified fixes into the update policy; notify when no fix exists
- [ ] Page: Discord Compatibility

**Done when:** each instance shows a sourced status, and nothing unverified is shown as compatible.

## Phase 8: Music sources (§14, 15, 16, 17, 18)

### YouTube

- [ ] One-step plugin setup with the built-in source disabled
- [ ] Client selection based on the installed plugin version
- [ ] Device-code linking for the TV client: show code, detect completion, store token encrypted
- [ ] Separate linking for the Android VR client
- [ ] Account-risk warning before linking
- [ ] Several labelled accounts, assigned per instance, with no automatic rotation
- [ ] Test, reconnect and unlink
- [ ] Protect the plugin's token-returning routes (see AGENT.md)
- [ ] poToken and remote cipher settings. `remotePot` waits for youtube-source pull request 229
- [ ] Separate diagnostics for search, metadata and playback
- [ ] Error classification, recovery advice, and backoff for transient errors only

### Other sources

- [ ] Built-in: SoundCloud, Bandcamp, Twitch, Vimeo, HTTP/radio, approved local files
- [ ] Through plugins: Spotify, Apple Music, Deezer, Tidal, JioSaavn and others actually supported
- [ ] Confirm whether Amazon Music has a maintained integration; mark unsupported if not
- [ ] Label each source as direct, metadata-only, needs another provider, needs paid access, or unsupported
- [ ] Setup wizards and authentication tests
- [ ] Source priority and fallback, with mismatches shown clearly
- [ ] Pages: Music Sources, Linked Accounts, YouTube Management, Source Testing

**Done when:** accounts can be linked and tested from the dashboard, and no token appears in logs or responses.

## Phase 9: Monitoring, logs and recovery (§22, 23, 24, 27)

- [ ] Lightweight host, container and Lavalink metrics
- [ ] Charts for 1 hour, 24 hours, 7 days, 30 days and custom ranges
- [ ] Configurable interval and retention; optional Prometheus
- [ ] Live logs with search, filters, pause, download and rotation
- [ ] Separate logs for plugins, sources, Docker, updates, backups, agents and security
- [ ] Redaction in the agent, before logs leave the host
- [ ] Health states and checks for container, REST, WebSocket, plugins and sources
- [ ] Automatic recovery with thresholds, cooldowns and restart limits
- [ ] Sanitised diagnostic report export
- [ ] Pages: Overview, Monitoring and Analytics, Live Logs, Diagnostics

**Done when:** a crashed instance recovers alone, and one that keeps crashing stops retrying and raises an alert.

## Phase 10: Backups and recovery (§25)

- [ ] Manual and scheduled backups of config, plugins, database, networks and metadata
- [ ] Encryption for anything containing credentials, with recovery key handling
- [ ] Verification, retention, download and import
- [ ] Restore one instance, including to another host, with conflict checks
- [ ] Migrate instances between hosts
- [ ] Full disaster recovery on a clean machine
- [ ] Local, network and S3-compatible storage
- [ ] Page: Backups and Recovery

**Done when:** a full restore on a clean host has been performed and documented.

## Phase 11: Notifications (§31)

- [ ] Dashboard, Discord webhook, email and generic webhook
- [ ] Global, per-instance and per-event preferences
- [ ] Test, retry, deduplication, cooldown and history
- [ ] Wire up every event listed in §31
- [ ] Page: Notifications

## Phase 12: Domains, multi-node and bot integration (§7, 21, 32, 33)

- [ ] Config generation for Nginx, Nginx Proxy Manager, Caddy and Traefik, with WebSocket support
- [ ] Optional Cloudflare DNS
- [ ] DNS, domain and certificate expiry checks
- [ ] Node groups, regions, priorities, capacity and health scores
- [ ] Authenticated discovery endpoint for healthy nodes
- [ ] Connection examples for maintained clients, checked for DAVE support
- [ ] Documentation of what failover, migration and session resuming need from the bot
- [ ] Page: Domains and SSL

## Phase 13: Dashboard self-update (§34)

- [ ] Updater supervisor, separate from the dashboard
- [ ] Database backup, migration check and digest verification
- [ ] Health check, then rollback where safe
- [ ] Agent updates from the dashboard
- [ ] Pages: Dashboard Updates, System Settings, About

**Done when:** the dashboard replaces itself and recovers from a bad release.

## Phase 14: Setup and deployment (§35, 36, 37, 40)

- [ ] First-time wizard covering all 18 steps
- [~] Production and development Compose files. deploy/compose.yml works. One for development is missing
- [~] Non-root production images with health checks and pinned bases. Bases are not pinned by digest, and the agent needs root
- [~] `dashboard`, `backend`, `agent` and `updater` images for AMD64 and ARM64. All but the updater
- [~] Release workflow: versioning, notes, digests, SBOM, GHCR publishing. Publishing is written and runs after merging to main. Notes and SBOM are missing
- [ ] Dependency and image scanning
- [ ] Build only the components that changed
- [ ] Pass on the address of visitors without a reverse proxy. Next.js does not, so they share one request limit
- [ ] Measure idle memory and CPU on a Raspberry Pi 5

**Done when:** `docker compose up -d` on a clean Linux host leads to a running Lavalink instance using only the dashboard.

## Phase 15: Verification and documentation (§41, 43, 45)

- [ ] Unit, integration, API and end-to-end suites using mock upstream services
- [ ] Separate opt-in tests against real external services
- [ ] Every failure scenario in §41, including reboots, full disk and failed rollback
- [ ] Security review of authentication, agent protocol, uploads and secrets
- [ ] Guides: installation, administration, upgrade, backup, recovery, troubleshooting, API
- [ ] Check every page and control works, with nothing left as a placeholder
- [ ] Go through the §43 acceptance list and record evidence for each item
- [ ] Publish a list of anything still unverified
- [ ] Release 1.0.0

## Future: Other platforms and forks

Starts after the Discord path works. The adapter boundaries are built in Phases 0, 3 and 7.

- [ ] Platform selection in the instance wizard, allowing more than one
- [ ] Administrator-defined custom platforms and distributions
- [ ] Follow a fork's own releases, with source approval and no silent switching
- [ ] Capability detection for forks
- [ ] Per-platform compatibility page, extending Discord Compatibility
- [ ] Fluxer adapter: plugin setup, proxy route, bandwidth estimate and client examples
- [ ] Review other platforms as maintained integrations appear

**Done when:** one node can serve Discord and another platform, each with its own status, and a fork updates only from its own source.
