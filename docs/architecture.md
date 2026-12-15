# Architecture

The dashboard, API, jobs and adapters are built. The agent, its protocol and the updater are the design for later phases in [TODO.md](../TODO.md).

## Components

```text
Browser ──HTTPS──> web ──> api ──> database
                            ▲
                            │ WebSocket opened by the agent
                            │
                          agent ──socket──> Docker Engine ──> Lavalink containers
                         (one per host)

updater ──socket──> Docker Engine ──> web, api and local agent containers
```

| Component | Responsibility                                         | Docker socket |
| --------- | ------------------------------------------------------ | ------------- |
| `web`     | Dashboard. Holds no secrets and no business rules.     | No            |
| `api`     | REST, WebSockets, permissions, scheduler, all services | No            |
| `agent`   | Runs allowlisted operations on one host                | Yes           |
| `updater` | Replaces the manager's own containers                  | Yes           |

The scheduler, update, plugin, source, backup and notification services are modules inside `api`, not separate containers. That keeps memory use low on a Raspberry Pi. They communicate through the database-backed job queue, so one can be split out later.

The local Docker host uses the same agent as remote hosts.

## Agent protocol

Agents connect out to the API, so managed hosts need no inbound ports.

### Enrolment

1. An administrator registers a host. The API creates a single-use token that expires after 15 minutes, and stores only its hash.
2. The agent generates an Ed25519 key pair. The private key never leaves the host.
3. The agent sends the token and public key to `POST /agent/v1/enrol` and receives its agent ID.
4. The API marks the token as used and records the public key.

### Connection

1. The agent opens `wss://<manager>/agent/v1/connect`.
2. The API sends a random challenge.
3. The agent signs the challenge, its agent ID and the manager's address. Including the address stops a fake manager from relaying the signature to the real one.
4. The API verifies the signature, and closes any older connection from that agent.

Remote agents refuse unencrypted connections. Only the local agent may use `ws://`, and only over the private Compose network.

Reconnection uses exponential backoff with jitter, up to 60 seconds. Both sides send a heartbeat every 15 seconds. After 45 seconds without one, the API marks the host offline and its last known state as stale.

### Messages

Messages are JSON, validated with shared Zod schemas on both sides. Unknown types and oversized messages are rejected.

```jsonc
{
  "v": 1, // protocol version
  "id": "0193c7…", // unique message ID
  "type": "command",
  "replyTo": null,
  "payload": {},
}
```

| Direction    | Types                                                                                 |
| ------------ | ------------------------------------------------------------------------------------- |
| API to agent | `challenge`, `welcome`, `command`, `cancel`, `subscribe`, `unsubscribe`               |
| Agent to API | `authenticate`, `hello`, `accepted`, `progress`, `result`, `event`, `logs`, `metrics` |
| Both         | `ping`, `pong`                                                                        |

`hello` carries the agent version, supported protocol versions and host facts. The API supports the current and previous protocol version, so agents can be updated after the API.

### Commands

Each command names one operation from a fixed list. There is no raw Docker passthrough.

| Group    | Operations                                                                   |
| -------- | ---------------------------------------------------------------------------- |
| Instance | `create`, `start`, `stop`, `kill`, `restart`, `replace`, `remove`, `inspect` |
| Image    | `pull`, `inspect`, `remove`                                                  |
| Network  | `create`, `remove`, `list`                                                   |
| Volume   | `create`, `remove`, `export`, `import`                                       |
| Files    | `readConfig`, `stagePlugin`                                                  |
| Host     | `facts`, `addresses`, `ports`, `probe`                                       |
| Adoption | `listUnmanaged`, `adopt`                                                     |

- The agent builds the Docker request itself from typed fields. Privileged mode, host paths outside its data folder, added capabilities, host PID and device access cannot be expressed.
- Before acting on a resource, the agent checks for the label `lavalink-manager.managed=true` and a matching manager ID. Docker cannot add labels to an existing container, so `adopt` recreates it after explicit approval.
- Every command has an operation ID and a deadline. The agent writes the ID to a local journal before acting, so a repeated command returns the earlier result instead of running twice.
- After reconnecting, the agent reports unfinished journal entries, and the API decides whether to continue or roll back.

## Applying changes safely

Docker settings, configuration and version changes all use one operation, `replace`. It never edits a working container.

1. Pull the image by digest and check its architecture.
2. Create a new container from the new settings, without starting it.
3. Copy `application.yml` and the plugin JARs into it through the Docker archive API, owned by the image's own user and group.
4. Stop the old container and keep it. Both cannot hold the same port, so a short interruption is unavoidable.
5. Start the new container and run health checks.
6. On success, remove the old container once the rollback period ends. On failure, remove the new one and start the old one again.

Because configuration lives in the container, the old container still has its own version, image and plugins. A half-written file can only affect a container that has not started.

Logs are streamed to and stored by the manager, so they are not lost with the container.

**To confirm on the test server in Phase 3:** that Lavalink uses a JAR placed before startup, without downloading it again, when the same plugin is declared in `application.yml`.

## Adapters

Implemented in [`packages/lavalink`](../packages/lavalink/src).

- [`PlatformAdapter`](../packages/lavalink/src/platform.ts) covers one voice service: compatibility checks, sources to watch, required plugins, extra proxy routes and close codes. `discord` is built in. `createCustomPlatform` covers services we know nothing about, and always reports "unverified".
- [`DistributionAdapter`](../packages/lavalink/src/distribution.ts) covers one server build: releases, image names, container users, Java version and the matching official Lavalink version. `officialLavalink` is built in.

An instance stores one distribution ID and one or more platform IDs. The API calls `checkCompatibility` for each platform and shows the results separately.

"Compatible" means upstream documents the required support in that version. It does not mean live playback was tested. Health checks and source diagnostics report that separately.

Configuration templates and client examples will be added to these interfaces in the phases that use them.

## Jobs

Jobs are database rows with a type, payload, state, attempt count and next run time.

- A worker claims a job in a transaction and holds a lease that it renews. If the API crashes, the lease expires and the job is picked up again.
- Multi-step jobs save each finished step. Each step is either safe to repeat or uses an agent operation ID.
- A job names the resource it changes, such as an instance. A unique index lets only one job per resource run, which stops conflicting operations. Work on different instances runs in parallel, up to a limit per host.
- Retries use exponential backoff. Permanent errors are not retried.

The API runs as a single process. Running several copies is not a goal for version 1.

## API conventions

- Routes start with `/api/v1`. Request and response types come from shared Zod schemas, which also generate the OpenAPI document.
- Errors have one shape: `{ "error": { "code", "message", "details", "requestId" } }`.
- Lists use cursor pagination.
- Long operations return `202` with the job. Progress is sent over the WebSocket.
- Creating resources and starting jobs accept an `Idempotency-Key` header.
