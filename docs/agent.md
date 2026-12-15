# Agent

A small program on every server that should run Lavalink. It opens the connection to the manager itself, so the server needs no open ports, SSH access or exposed Docker API.

**The agent can use Docker, which means full control of the server.** Install it only where that is acceptable. What the manager can ask of it is limited: see the [security model](security-model.md).

## Requirements

- Linux with Docker Engine 25 or newer
- An AMD64 or ARM64 processor
- The manager must be reachable over HTTPS, including WebSockets. Its reverse proxy has to pass on `/agent/` as well as `/api/`.

The agent has not been tested on a real Docker Engine yet. [TODO.md](../TODO.md) shows what is verified.

## Install

1. Set `LM_PUBLIC_URL` of the manager to the address that the server will use.

2. There is no published image yet. Copy the source code to the server, and build it there in the main folder:

   ```sh
   docker build -f apps/agent/Dockerfile -t lavalink-manager-agent:local .
   ```

3. In the dashboard, open Docker hosts, Add host. It shows a command and a Compose file with a token inside. The token works once and expires after 15 minutes.

4. Run the command on the server. The dashboard says when the agent has connected. The command looks like this:

   ```sh
   docker run -d --name lavalink-manager-agent \
     --restart unless-stopped --network host \
     --read-only --cap-drop ALL --security-opt no-new-privileges \
     --memory 256m --pids-limit 100 \
     -v /var/run/docker.sock:/var/run/docker.sock \
     -v lavalink-manager-agent:/data \
     -e LM_MANAGER_URL=https://lavalink.example.com \
     -e LM_ENROL_TOKEN=... \
     lavalink-manager-agent:local
   ```

`--network host` lets the agent see the addresses and ports of the server instead of its own. Without it, both are shown as unavailable.

On systems with SELinux, such as Fedora, add `--security-opt label=disable`. Otherwise the socket cannot be opened.

## Settings

| Variable              | Default                | Meaning                                                                                                                                                |
| --------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LM_MANAGER_URL`      | required               | Address of the manager                                                                                                                                 |
| `LM_ENROL_TOKEN`      | none                   | Token from the dashboard. Used once, and ignored after that.                                                                                           |
| `LM_ENROL_TOKEN_FILE` | none                   | File with the token instead. The agent waits until it exists.                                                                                          |
| `LM_ALLOW_HTTP`       | `false`                | `true` allows an address without HTTPS, but only if it is private, such as `10.x` or Tailscale. The connection is then open to anyone on that network. |
| `LM_AGENT_DATA`       | `/data` in the image   | Folder for the key of the agent and the results of past operations. Keep it private.                                                                   |
| `LM_DOCKER_SOCKET`    | `/var/run/docker.sock` | Docker socket. Rootless Docker uses another path.                                                                                                      |
| `LM_LOG_LEVEL`        | `info`                 | How much is logged                                                                                                                                     |
| `NODE_EXTRA_CA_CERTS` | none                   | File with the certificate of your own certificate authority, if the manager uses one                                                                   |

## If it does not connect

Look at `docker logs lavalink-manager-agent`.

| Message                                        | What to do                                                                                                      |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The manager refused the enrolment token        | It expired or was used. Choose "Connect agent" in the menu of the host, and start the agent with the new token. |
| The manager does not accept this agent         | `LM_MANAGER_URL` must be the same as `LM_PUBLIC_URL`, or be listed in `LM_AGENT_URLS`. Or the host was removed. |
| An administrator shut out this agent           | Connect it again with a new token                                                                               |
| Another agent connected with the same identity | The data volume was copied to another server. Delete it there, and enrol that server as its own host.           |
| Connection problem                             | Check the address, the certificate, and that the reverse proxy passes on WebSockets below `/agent/`             |

A connected host can still say that Docker is not available. The page of the host shows the reason.

## Remove

Remove the host in the dashboard, then delete the container and its volume on the server:

```sh
docker rm -f lavalink-manager-agent
docker volume rm lavalink-manager-agent
```

Other containers and volumes are left as they are.
