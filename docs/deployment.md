# Deployment

Planned production layout, to be built in Phase 14. **Only the [agent](agent.md) has an image that you can build.**

## Containers

| Image                        | Where              | Notes                                    |
| ---------------------------- | ------------------ | ---------------------------------------- |
| `lavalink-manager-dashboard` | Manager            | Web interface                            |
| `lavalink-manager-backend`   | Manager            | API, scheduler, database                 |
| `lavalink-manager-updater`   | Manager            | Docker socket, no published ports        |
| `lavalink-manager-agent`     | Every managed host | Docker socket, outbound connections only |

All images will be built for AMD64 and ARM64. The dashboard and backend run without root. The agent and updater need the Docker socket, which is equal to root whichever user they run as.

## First start

`docker compose up -d` should be enough on a clean Linux host:

1. The backend creates its database. If no master key is supplied, it generates one in its own volume and asks the administrator to save a copy during setup.
2. The local agent enrols through a token on a volume shared only with the backend (`LM_LOCAL_AGENT_TOKEN_FILE`).
3. The dashboard listens on `127.0.0.1` by default. Reach it through an SSH tunnel, a private network or a reverse proxy with HTTPS.
4. The setup page needs a one-time code from the backend log, so a stranger cannot claim a new installation.

## Persistent data

| Volume       | Contents                                                                     |
| ------------ | ---------------------------------------------------------------------------- |
| Backend data | Database, plugin artifacts, logs, local backups                              |
| Master key   | Encryption key, kept apart from the data so one backup does not contain both |
| Agent data   | Agent private key and operation journal                                      |

## Reverse proxy

- The dashboard needs HTTPS and WebSocket support.
- Remote agents need to reach `/agent/` over HTTPS, with WebSocket support.
- Lavalink nodes need WebSocket support, plus any extra routes their platforms declare.
- Proxy configurations for nodes must block `/youtube`. See the [security model](security-model.md#youtube-tokens).

## Updates

The updater pulls new images by digest, backs up the database, replaces the containers, checks their health and restores the previous set if that fails. It keeps its progress on disk, so it continues after a restart. It is updated last, by the local agent.

Agents are updated after the backend. The backend supports the current and previous protocol version during the change.

## Resource targets

Goals to measure on a Raspberry Pi 5, not results:

| Component                      | Idle memory  |
| ------------------------------ | ------------ |
| Dashboard and backend together | Under 300 MB |
| Agent                          | Under 80 MB  |

If the agent misses its target, reconsider its runtime ([decision 2](decisions/0002-typescript-agent.md)).

## Releases

A release workflow will be the only thing that publishes images to GitHub Container Registry, with version tags, digests and an SBOM. Pull requests build but never publish.
