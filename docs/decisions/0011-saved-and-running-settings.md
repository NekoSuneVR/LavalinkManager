# 11. Saved settings and running settings are kept apart

**Why:** A change needs a new container and interrupts music, so people must be able to prepare it and choose the moment. After a failure, the manager also has to know exactly what ran before.

**Decision:**

- An instance holds what is wanted. Each container has a `deployments` row with a copy of the settings, the version and the image digest it was made from. Comparing both gives the list of changes that are not in use yet.
- Starting or restarting uses the existing container if nothing changed, and makes a new one otherwise.
- Changed settings never bring another version along, also not in a channel that follows new releases. Only "Get the newest version" and, later, the updater do that.
- The API changes settings only for the revision that the person saw.
- Passwords are written into the container's `application.yml`. They are never environment variables, because `docker inspect` shows those.

**Consequences:** A crashed container that Docker restarts keeps its old settings until somebody applies the new ones. Each replacement loses whatever Lavalink wrote outside the storage folders.
