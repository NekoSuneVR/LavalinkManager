# Testing

## Levels

| Level       | Where it runs   | Covers                                                                |
| ----------- | --------------- | --------------------------------------------------------------------- |
| Unit        | PC and CI       | Logic, adapters, validation                                           |
| Integration | PC and CI       | API with a real database and fake agent, agent with a fake Docker API |
| End-to-end  | PC and CI       | Dashboard in a browser against a fake agent                           |
| Docker      | Remote server   | Agent, images and real Lavalink containers                            |
| External    | By hand, opt-in | Real YouTube, Spotify and similar accounts                            |

The fake Docker Engine in [`fake-docker.ts`](../apps/agent/test/fake-docker.ts) follows the API 1.44 reference. On 2026-12-15 every request of the agent was also compared with the official definitions of API 1.44 and the newest version. That does not prove that it works on a real engine, so never tick a Docker item because of it.

GitHub, Maven, Discord and other upstream services are replaced by recorded responses, so tests do not break when a website does.

```sh
pnpm check       # everything CI runs, except shellcheck
pnpm test        # unit and integration tests only
pnpm test:e2e    # the built dashboard in Chrome, run pnpm build first
```

- Database tests run on SQLite and PostgreSQL. Without a server they use PGlite, which is PostgreSQL inside the test process. Set `LM_TEST_POSTGRES_URL` to use a real server, as CI does. It creates databases named `lm_test_…` and does not remove them.
- Browser tests use an installed Chrome and ports 3100 and 4000. Set `LM_E2E_BROWSER=msedge` for Edge, and `LM_E2E_PICTURES` to a folder to get screenshots.

Report external tests separately, with the date and version tested. Never count them as passed because a mocked test passed.

## Remote Docker server

Docker is not used on the development PC. Read "Remote Docker testing" in [AGENT.md](../AGENT.md) for the safety rules first.

### Requirements

- Linux with Docker Engine 25 or newer, and the Compose plugin
- `curl` and `ss` (from the iproute2 package)
- At least 1 GB of free memory and a few GB of free disk space
- An SSH user that can run `docker`. **This is equal to root access**, so use a server where that is acceptable.

### Set up SSH

1. Create a key on the PC:

   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/lavalink-test
   ```

2. Add the contents of `lavalink-test.pub` to `~/.ssh/authorized_keys` on the server.

3. Add this to `~/.ssh/config` on the PC, with your own address and user:

   ```text
   Host lavalink-test
     HostName your-server-address
     User your-user
     IdentityFile ~/.ssh/lavalink-test
     IdentitiesOnly yes
   ```

4. Connect once by hand with `ssh lavalink-test` and check the host key fingerprint.

If the key has a passphrase, load it into `ssh-agent` first, because the scripts cannot ask for it. To use another alias, set the `LM_TEST_SSH` environment variable.

### Commands

| Command              | Effect                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm remote check`  | Read-only. Shows the system, Docker version and existing containers.                                                                                                        |
| `pnpm remote deploy` | Starts one Lavalink node on `127.0.0.1:23330`, limited to 1 CPU and 1 GB                                                                                                    |
| `pnpm remote test`   | Waits until it is ready, then checks the API and password                                                                                                                   |
| `pnpm remote agent`  | Runs every operation of the agent on the real engine, with a container of its own, then removes it all. Needs port 23331 and 1.5 GB of free memory. Run `pnpm build` first. |
| `pnpm remote clean`  | Removes only resources labelled `lavalink-manager.test=true`                                                                                                                |

Run `check` first, and confirm it is the right server before `deploy`. Add `--print` to any command to see the script without connecting.

`agent` downloads the Lavalink image if it is missing and removes it again, so an image from `deploy` stays. It also downloads `node:24-alpine`, which stays.

The same test runs in CI on the Docker Engine of the GitHub runner. CI also builds all images and uses them with `scripts/smoke.mjs`, on AMD64 and ARM64. Run that script only on an empty, disposable installation.

### Agent and manager together

To try a real agent with the manager on the PC, forward a port through SSH and leave the connection open:

```sh
ssh -R 127.0.0.1:4000:127.0.0.1:4000 lavalink-test
```

The agent on the server can then use `LM_MANAGER_URL=http://127.0.0.1:4000`. Add `--label lavalink-manager.test=true` to its `docker run` command, so that `pnpm remote clean` removes it.

### Tests that need a disposable server

Rebooting, stopping Docker and filling the disk affect everything on the machine. Never run them on a server that hosts anything else.

### ARM64

A test on an AMD64 server says nothing about ARM64. Run the same commands against a Raspberry Pi 5 or ARM64 server by setting `LM_TEST_SSH`.
