# Changelog

All notable changes to Lavalink Manager are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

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
