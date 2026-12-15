# Lavalink Manager

A self-hosted dashboard for deploying, configuring, monitoring and automatically updating Lavalink servers across several Docker hosts.

**Status: early development.** The dashboard, accounts and API work, but it cannot manage Docker hosts or Lavalink servers yet, and there is nothing to install. [TODO.md](TODO.md) shows what is done and what comes next.

## Development

Needs Node.js 24.7 or newer and pnpm 10. Docker is not needed on your computer.

```sh
pnpm install
pnpm dev
```

Open <http://localhost:3000>. The setup page asks for a code, which is in the output of `pnpm dev`. Data is stored in `apps/api/data`, including the key that encrypts your secrets.

| Command         | Purpose                                                      |
| --------------- | ------------------------------------------------------------ |
| `pnpm check`    | Formatting, lint, type checks, tests and the build           |
| `pnpm test:e2e` | Tests the built dashboard in Chrome. Run `pnpm build` first. |
| `pnpm start`    | Runs the built dashboard and API                             |

Anything that needs Docker runs on a remote test server: see [docs/testing.md](docs/testing.md).

## Documentation

| Document                                                | Contents                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| [AGENT.md](AGENT.md)                                    | Project rules. Read first, whether you are a person or an AI tool. |
| [Architecture](docs/architecture.md)                    | Components, agent protocol, adapters and how updates are applied   |
| [Security model](docs/security-model.md)                | Trust boundaries, threats and secret handling                      |
| [Database](docs/database.md)                            | Tables, conventions and retention                                  |
| [Configuration](docs/configuration.md)                  | Environment variables and changing the encryption key              |
| [Testing](docs/testing.md)                              | Test levels and the remote Docker server                           |
| [Deployment](docs/deployment.md)                        | Planned production layout                                          |
| [Decisions](docs/decisions/README.md)                   | Why things are the way they are                                    |
| [Music sources](docs/research/music-sources.md)         | What each source needs and whether it provides the audio itself    |
| [Docker Engine API](docs/research/docker-engine-api.md) | Supported versions and the differences that matter                 |

## Licence

[MIT](LICENSE)
