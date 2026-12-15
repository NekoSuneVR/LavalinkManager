# Lavalink Manager

A self-hosted dashboard for deploying, configuring, monitoring and automatically updating Lavalink servers across several Docker hosts.

**Status: early development.** The dashboard can create and manage Lavalink servers on your Docker hosts. Every change is tested on a real Docker Engine, on AMD64 and ARM64. There is no configuration editor, plugin management or updater yet, and no finished release. [TODO.md](TODO.md) shows what is done and what comes next.

## Try it

On a Linux server with Docker, follow [Deployment](docs/deployment.md#first-start). Use a server where a mistake does no harm.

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

| Document                                                | Contents                                                            |
| ------------------------------------------------------- | ------------------------------------------------------------------- |
| [AGENT.md](AGENT.md)                                    | Project rules. Read first, whether you are a person or an AI tool.  |
| [Architecture](docs/architecture.md)                    | Components, agent protocol, adapters and how updates are applied    |
| [Security model](docs/security-model.md)                | Trust boundaries, threats and secret handling                       |
| [Database](docs/database.md)                            | Tables, conventions and retention                                   |
| [Agent](docs/agent.md)                                  | Connecting a server to the manager                                  |
| [Configuration](docs/configuration.md)                  | Environment variables and changing the encryption key               |
| [Versions](docs/versions.md)                            | Builds, channels, where versions come from, and uploading JAR files |
| [Instances](docs/instances.md)                          | Creating, changing, connecting and deleting Lavalink servers        |
| [Testing](docs/testing.md)                              | Test levels and the remote Docker server                            |
| [Deployment](docs/deployment.md)                        | Installing it with Docker Compose                                   |
| [Music node](docs/music-node.md)                        | Ready-made Lavalink server with YouTube and Spotify plugins         |
| [Decisions](docs/decisions/README.md)                   | Why things are the way they are                                     |
| [Music sources](docs/research/music-sources.md)         | What each source needs and whether it provides the audio itself     |
| [Docker Engine API](docs/research/docker-engine-api.md) | Supported versions and the differences that matter                  |

## Licence

[MIT](LICENSE)
