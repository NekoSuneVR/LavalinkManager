# 10. The manager reads GitHub and registries itself, without an account

**Why:** Versions have to be known before there is a host to ask, and once for all hosts instead of once for each. Asking for a GitHub or registry login during setup would be one more secret to protect, for data that is public.

**Decision:**

- The API asks GitHub for releases and the registry for images every six hours. It keeps the ETag, so that an unchanged list does not count towards the limit of GitHub.
- When a limit is reached, it waits until the time that the other side gives, and shows the data it has.
- It reads image descriptions only, never the image. The agent downloads images, by the digest that was shown.
- Every build keeps its own versions. A fork and official Lavalink are never compared or mixed.

**Consequences:** Images that need a login cannot be used yet. Installations that share an address also share the limit of 60 requests an hour. Servers without internet can turn the checks off and upload JAR files.
