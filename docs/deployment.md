# Deployment

The manager runs as three containers. CI builds them on AMD64 and ARM64, and uses them to run a real Lavalink server before anything is published. The updater and the setup wizard are still planned.

## Containers

| Image                        | Where              | Notes                                    |
| ---------------------------- | ------------------ | ---------------------------------------- |
| `lavalink-manager-dashboard` | Manager            | Web interface                            |
| `lavalink-manager-backend`   | Manager            | API, scheduler, database                 |
| `lavalink-manager-agent`     | Every managed host | Docker socket, outbound connections only |
| `lavalink-manager-updater`   | Manager            | Planned                                  |

They are at `ghcr.io/nekosunevr/`. The dashboard and backend run without root. The agent needs the Docker socket, which is equal to root whichever user it runs as.

| Tag      | Contents                                                    |
| -------- | ----------------------------------------------------------- |
| `edge`   | Newest build of the main branch. For trying it out.         |
| `sha-…`  | One exact build                                             |
| `1.2.3`  | A release. There is none yet.                               |
| `latest` | Newest release that is not a prerelease. There is none yet. |

## First start

Needs Linux with Docker Engine 25 or newer and the Compose plugin.

```sh
git clone https://github.com/NekoSuneVR/LavalinkManager.git
cd LavalinkManager/deploy
cp .env.example .env
docker compose up -d
docker compose logs backend
```

1. The last command shows a **setup code**, so that a stranger cannot claim a new installation.
2. The dashboard listens on `127.0.0.1:3000`. From your own computer, open a tunnel and leave it running:

   ```sh
   ssh -L 3000:127.0.0.1:3000 your-server
   ```

3. Open <http://localhost:3000/setup> and enter the code.
4. The server appears under Docker hosts by itself. Create an instance there.
5. **Back up the encryption key.** Stored passwords cannot be recovered without it:

   ```sh
   docker compose cp backend:/keys/master.key ./master.key
   ```

   Keep the copy somewhere safe, and delete it from the server.

If port 3000 or 4000 is taken, change `LM_PORT` or `LM_API_PORT` in `.env`. With another `LM_PORT`, change `LM_PUBLIC_URL` to match, and use that port in the tunnel as well.

Update by hand with `docker compose pull` and `docker compose up -d`. Lavalink servers keep running. `docker compose down -v` **deletes the database and the encryption key**.

For a ready-made server with YouTube and Spotify plugins, see [Music node](music-node.md).

## Persistent data

| Volume       | Contents                                                                     |
| ------------ | ---------------------------------------------------------------------------- |
| Backend data | Database, plugin artifacts, logs, local backups                              |
| Master key   | Encryption key, kept apart from the data so one backup does not contain both |
| Agent data   | Agent private key and operation journal                                      |

## Reverse proxy

- The dashboard needs HTTPS and WebSocket support. Set `LM_PUBLIC_URL` to the HTTPS address.
- It must set `X-Forwarded-For` to the address of the visitor, and not pass on one that the visitor sent. Without a reverse proxy, all visitors seem to have the address of the dashboard container, so they share one request limit and the audit log cannot tell them apart.
- Remote agents need to reach `/agent/` over HTTPS, with WebSocket support.
- Lavalink nodes need WebSocket support, plus any extra routes their platforms declare.
- Proxy configurations for nodes must block `/youtube`. See the [security model](security-model.md#youtube-tokens).

## Updates

The updater pulls new images by digest, backs up the database, replaces the containers, checks their health and restores the previous set if that fails. It keeps its progress on disk, so it continues after a restart. It is updated last, by the local agent.

Agents are updated after the backend. The backend supports the current and previous protocol version during the change.

## Resource targets

Goals to measure on a Raspberry Pi 5, not results. Shortly after the start test on an ARM64 server of GitHub, the dashboard used 52 MB, the backend 49 MB and the agent 28 MB.

| Component                      | Idle memory  |
| ------------------------------ | ------------ |
| Dashboard and backend together | Under 300 MB |
| Agent                          | Under 80 MB  |

If the agent misses its target, reconsider its runtime ([decision 2](decisions/0002-typescript-agent.md)).

## Releases

The CI workflow is the only thing that publishes images. Pushes to `main` and version tags do, after every check passed. Pull requests build and test but never publish. An SBOM is still planned.
