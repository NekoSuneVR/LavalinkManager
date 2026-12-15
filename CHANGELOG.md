# Changelog

All notable changes to Lavalink Manager are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Container images for AMD64 and ARM64, and a Compose file that starts the manager with an agent for its own server.
- Ready-made Lavalink server with YouTube, SoundCloud, Spotify and Apple Music plugins. The manager does not control it yet.
- Instances: create Lavalink servers in three short steps or with every setting, and start, stop, restart, rename, clone, export, import and delete them.
- Changes to an instance wait until you apply them. If the new container does not work, the old one comes back.
- Memory, processor, Java, environment, restart, storage and proxy settings for each instance, with warnings when the host has too little.
- Random passwords for new instances, which can be shown again and changed.
- Groups, tags and maintenance mode.
- Addresses and ports page: automatic ports from a range, reservations, and conflicts with other programs.
- Networks page for your own Docker networks, with fixed addresses, other names and outgoing addresses.
- New instances are private. Opening one to the internet needs a confirmation.
- Connection test that explains what may be in the way.
- Roles that count for one instance only.
- Versions page: every Lavalink release and nightly build, with images, processors, Java, release notes, and whether voice works on Discord. Checked every six hours.
- Preview of what a new instance would run for a channel, image variant and voice platforms.
- Own server builds: forks on GitHub, container images and uploaded JAR files, each kept apart from official Lavalink. Adding one needs the new permission `distributions.manage`.
- Own voice platforms next to Discord.
- Docker hosts: add a server, get a command or Compose file for its agent, and see its system, addresses, used ports, containers, networks and volumes.
- Agent that connects to the manager by itself, with its own key that can be shut out at any time. It returns after interruptions and shows hosts as offline when they are gone.
- Roles that count for one host only.
- Live updates for hosts, and an overview of hosts that need attention.
- Project planning documents: `TODO.md`, `AGENT.md` and this changelog.
- Shared instructions for all AI tools in `AGENT.md`, with pointer files for Codex, Claude Code, Gemini CLI and GitHub Copilot.
- Long-term plan for Lavalink forks and voice platforms other than Discord.
- Design documents for architecture, security, database, testing and deployment, with research notes and decision records.
- Adapters for Discord, custom platforms and official Lavalink, including the check that Discord needs Lavalink 4.2.0 or newer.
- Project workspace with formatting, lint, type checks, tests, build and a CI workflow.
- `pnpm remote` commands for testing on a remote Docker server.
- MIT licence.
- Dashboard with light and dark themes that works on phones: overview, jobs, audit log, users, roles, API keys, secrets, settings, account and about.
- First setup with a one-time code from the server log.
- Sign-in with a password, optional two-factor authentication and recovery codes, or through OpenID Connect and Discord.
- Six built-in roles, custom roles and API keys that can never do more than their owner.
- Encrypted storage for passwords and tokens, with a replaceable encryption key.
- Audit log with search, filters, and CSV and JSON export.
- Background jobs that continue after a restart, with live progress.
- REST API with an OpenAPI description at `/api/docs`.
- SQLite by default, with PostgreSQL as an option.
