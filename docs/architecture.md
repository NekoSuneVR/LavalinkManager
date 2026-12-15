# Architecture

The dashboard, API, jobs, adapters and agent are built. The updater, and parts marked as planned, are the design for later phases in [TODO.md](../TODO.md).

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
3. The agent saves the key, then sends the token and public key to `POST /agent/v1/enrol`. It receives its agent ID and the manager's ID.
4. The API marks the token as used and records the public key. The same key may ask again with the same token, in case the answer got lost.

A host has one agent. A new agent takes the place of the earlier one, which is shut out.

For the manager's own server, the API leaves a token in the file named by `LM_LOCAL_AGENT_TOKEN_FILE`. It renews the token until the local agent has used it.

### Connection

1. The agent opens `wss://<manager>/agent/v1/connect`.
2. The API sends a random challenge.
3. The agent signs the challenge, its agent ID and the manager's address. Including the address stops a fake manager from relaying the signature to the real one.
4. The API verifies the signature and that the address is one of its own, and closes any older connection from that agent.
5. The API sends `welcome`, and repeats commands that still wait for an answer.

Agents refuse unencrypted connections, except to the same machine. `LM_ALLOW_HTTP` also allows them to private addresses, which is checked again for the address that DNS returns.

Reconnection uses exponential backoff with jitter, up to 60 seconds. The API sends a WebSocket ping every 15 seconds. A side that hears nothing for 45 seconds ends the connection. The API then shows the host as offline, with the time of its last report.

### Messages

Messages are JSON, validated with the schemas in [`agent.ts`](../packages/shared/src/agent.ts) on both sides. Messages that are unknown or not valid are ignored, and more than 1 MiB ends the connection.

```jsonc
{
  "v": 1, // protocol version
  "type": "command",
  "payload": {},
}
```

| Direction    | Types                                          |
| ------------ | ---------------------------------------------- |
| API to agent | `challenge`, `welcome`, `command`, `cancel`    |
| Agent to API | `authenticate`, `report`, `progress`, `result` |

`authenticate` carries the agent version and the protocol versions it knows. The API supports the current and previous protocol version, so agents can be updated after the API.

`report` describes the host: system, processor, memory, storage, Docker, addresses and ports in use. It is sent after connecting, every 30 seconds and on request.

Streams of logs and metrics are planned.

### Commands

Each command names one operation from a fixed list in [`operations.ts`](../packages/shared/src/operations.ts). There is no raw Docker passthrough.

| Group     | Operations                                                                 |
| --------- | -------------------------------------------------------------------------- |
| Host      | `host.report`, `resources.list`, `port.check`                              |
| Image     | `resolve`, `pull`, `remove`                                                |
| Container | `create`, `write`, `inspect`, `start`, `stop`, `restart`, `kill`, `remove` |
| Lavalink  | `check`                                                                    |
| Network   | `create`, `remove`                                                         |
| Volume    | `create`, `remove`                                                         |
| Planned   | Reading files and logs, adopting containers, volume export                 |

- The agent builds the Docker request itself from typed fields. Privileged mode, host paths, added capabilities, host PID and device access cannot be expressed.
- Before acting on a resource, the agent checks for the label `lavalink-manager.managed=true` and a matching manager ID. Docker cannot add labels to an existing container, so adopting one will recreate it after explicit approval.
- Containers, networks and images are named by their full ID, because a name can be reused. Images are downloaded by digest, and only images that the agent downloaded itself can be removed.
- Every command has an operation ID and a time limit. The agent saves the result before sending it, without the input. A repeated command returns that result instead of running twice.
- Everything that is created carries the operation ID as a label. If the agent stops before it could save the result, the repeated command finds what was created.
- An operation goes on while the connection is lost. Code in the API that calls `agents.run` simply gets the answer later. After a restart of the API, the job repeats its step with the same operation ID.

## Applying changes safely

Docker settings and version changes all replace the container. A working container is never edited. [`lifecycle.ts`](../apps/api/src/services/lifecycle.ts) does this as a job with steps that can go on after a crash ([decision 11](decisions/0011-saved-and-running-settings.md)). Plugins follow the same way in Phase 5.

1. Pull the image by digest and check its architecture.
2. Create a new container from the new settings, without starting it.
3. Copy `application.yml`, and the server if it is a JAR file, into it through the Docker archive API, owned by the image's own user and group.
4. Stop the old container and keep it. Both cannot hold the same port, so a short interruption is unavoidable.
5. Start the new container and ask Lavalink whether it works.
6. On success, remove the old container. On failure, or when somebody cancels, remove the new one and start the old one again.

If the agent cannot reach the network of the container, as with rootless Docker, nobody can ask Lavalink. The container then counts as working while it keeps running, and the dashboard says that this was not verified.

Because configuration lives in the container, the old container still has its own version, image and plugins. A half-written file can only affect a container that has not started.

Planned: logs are streamed to and stored by the manager, so they are not lost with the container.

**To confirm on the test server in Phase 5:** that Lavalink uses a plugin JAR placed before startup, without downloading it again, when the same plugin is declared in `application.yml`.

## Adapters

Implemented in [`packages/lavalink`](../packages/lavalink/src).

- [`PlatformAdapter`](../packages/lavalink/src/platform.ts) covers one voice service: compatibility checks, sources to watch, required plugins, extra proxy routes and close codes. `discord` is built in. `createCustomPlatform` covers services we know nothing about, and always reports "unverified".
- [`DistributionAdapter`](../packages/lavalink/src/distribution.ts) covers one server build: releases, image names, container users, Java version and the matching official Lavalink version. `officialLavalink` is built in, and `createCustomDistribution` covers forks, images and JAR files that administrators add.
- [`ServerAdapter`](../packages/lavalink/src/server.ts) covers what differs between Lavalink v4 and v3. Versions before 3.7 and after 4 have none, so the manager does not claim to know them.

How versions are found and chosen is described in [Versions](versions.md).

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
