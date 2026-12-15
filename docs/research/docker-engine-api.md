# Docker Engine API

Read from Docker's documentation and the Moby repository on 2026-12-15. Not yet tested against a real engine.

## Supported range

| Docker Engine           | Highest API  | Lowest API | Supported |
| ----------------------- | ------------ | ---------- | --------- |
| 29.10 (latest, 29.10.2) | 1.57         | 1.40       | Yes       |
| 29.0 to 29.2            | 1.52 to 1.53 | 1.44       | Yes       |
| 28.x                    | 1.48 to 1.51 | 1.24       | Yes       |
| 25.0 to 27.x            | 1.44 to 1.47 | 1.24       | Yes       |
| 20.10 to 24.0           | 1.41 to 1.43 | 1.12       | No        |

The agent asks the engine for its version, then uses the highest version that both sides support, between 1.44 and 1.57. A newer engine should still work, because engines accept a range of older API versions. Raise the upper limit only after testing.

An administrator can raise an engine's lowest version with `min-api-version`. If there is no overlap, show a clear error.

## Differences that matter

| API  | Change                                                                              | What we do                                            |
| ---- | ----------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1.44 | MAC address moved from the container to each network endpoint                       | Set it only on endpoints                              |
| 1.52 | `NetworkSettings` no longer has top-level `IPAddress`, `Gateway` and similar fields | Always read addresses from `NetworkSettings.Networks` |
| 1.52 | Empty `PortBindings` lists are deprecated and will be dropped                       | Always write the host address and port in full        |
| 1.52 | Events no longer include `status`, `id` and `from`                                  | Use `Action` and `Actor`                              |

## Rules for the agent

- Always send the host address for a published port. Leaving it out normally publishes on every interface.
- Pull by digest, and compare the image's architecture with the host before creating a container.
- Use labels to find our resources, never names.
- Handle `409` (name in use) and `304` (already started or stopped) as expected results.
- Stream logs and image downloads. Do not hold them in memory.

## Lavalink image users

Files must be readable by the user in the image. From Lavalink's Docker documentation:

| Image                    | User and group |
| ------------------------ | -------------- |
| Ubuntu (default), Alpine | 322            |
| Distroless               | 65532          |

Moving between Distroless and the others changes the user, so volumes need their ownership updated.

## Sources

- <https://docs.docker.com/reference/api/engine/>
- <https://github.com/moby/moby/blob/master/api/docs/CHANGELOG.md>
- <https://lavalink.dev/getting-started/docker>
