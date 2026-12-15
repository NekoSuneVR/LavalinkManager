# 5. Docker Engine 25 or newer

**Why:** Docker Engine 29.0 to 29.2 accept no API version below 1.44 by default, which is the version Engine 25 introduced. One minimum of 1.44 therefore covers every engine from 25 to the latest.

**Decision:** Support API 1.44 and newer. Use the highest version that both the engine and our tests support, up to 1.57 for now. Refuse older engines with a clear message.

**Cost:** Servers with an old distribution package, such as Docker 20.10, must upgrade first.

Details: [Docker Engine API](../research/docker-engine-api.md).
