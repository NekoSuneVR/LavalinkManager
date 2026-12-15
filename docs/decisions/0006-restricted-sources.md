# 6. No guided setup for extracted keys or tokens

**Why:** Several LavaSrc sources need a key or token that the service does not issue for this use, such as Deezer's track decryption key or a token copied from a website's code. The project must not bypass access controls.

**Decision:**

- Provide guided setup where a documented, issued credential exists.
- For other sources, do not supply, fetch or explain how to obtain the key. Show the source as needing unofficial credentials.
- Keep such settings if an administrator adds them through the YAML editor. Encrypt and redact them like any other secret.

**Cost:** Some sources that LavaSrc supports have no setup wizard here.

Details: [Music sources](../research/music-sources.md).
