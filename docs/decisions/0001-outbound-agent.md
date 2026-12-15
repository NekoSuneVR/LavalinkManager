# 1. Agents connect out and accept only fixed operations

**Why:** Docker socket access is equal to root. Exposing the Docker API, or forwarding arbitrary calls, would let one dashboard bug take over every host. Private hosts should also not need open ports.

**Decision:** Each host runs an agent that opens a WebSocket to the manager. It accepts a fixed list of typed operations and builds the Docker requests itself. The local host works the same way.

**Cost:** Every new Docker feature needs a new operation in both the API and the agent. Agents must be updated alongside the manager.

**Rejected:** Docker over TCP or SSH, which gives the manager full control of the host. Socket proxies that filter by URL, because they do not judge what a container definition asks for.
