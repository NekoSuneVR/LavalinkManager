# 2. The agent is written in TypeScript

**Why:** Sharing message schemas with the API removes a common source of bugs, and the project needs only one toolchain.

**Decision:** TypeScript on Node.js, calling the Docker API directly with few dependencies.

**Cost:** More memory than a compiled language such as Go, which matters on a Raspberry Pi.

**Review:** Measure it on a Raspberry Pi 5. If idle memory is above 80 MB, consider rewriting it in Go. The JSON protocol makes that possible without changing the API.
