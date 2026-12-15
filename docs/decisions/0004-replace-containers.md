# 4. Changes replace the container instead of editing it

**Why:** Updates and configuration changes must be reversible, including after a crash part way through.

**Decision:** Create a new container with its own configuration and plugins, then swap. Keep the old container, stopped, until the new one is healthy. See [Applying changes safely](../architecture.md#applying-changes-safely).

**Cost:** Every change causes a short interruption, even a small one. Settings that a plugin can change at runtime may skip this, but must also be saved for the next replacement.

**To confirm:** How Lavalink treats plugin JARs placed before startup.

**Rejected:** Editing mounted files in place, because a failed change would leave the only copy broken.
