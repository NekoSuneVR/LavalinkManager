# Decisions

Short records of choices that are expensive to reverse. Add a new record to replace an old one, and mark the old one as superseded.

| #                                        | Decision                                                           | Status                           |
| ---------------------------------------- | ------------------------------------------------------------------ | -------------------------------- |
| [1](0001-outbound-agent.md)              | Agents connect out and accept only fixed operations                | Accepted                         |
| [2](0002-typescript-agent.md)            | The agent is written in TypeScript                                 | Accepted, review after measuring |
| [3](0003-database.md)                    | SQLite by default, PostgreSQL optional, through Kysely             | Accepted                         |
| [4](0004-replace-containers.md)          | Changes replace the container instead of editing it                | Accepted, to confirm in Phase 3  |
| [5](0005-docker-api-range.md)            | Docker Engine 25 or newer                                          | Accepted                         |
| [6](0006-restricted-sources.md)          | No guided setup for extracted keys or tokens                       | Accepted                         |
| [7](0007-typescript-6.md)                | TypeScript 6.0 until the lint tools support 7                      | Temporary                        |
| [8](0008-licence.md)                     | MIT licence                                                        | Default, owner may change        |
| [9](0009-dashboard-same-origin.md)       | The dashboard shares one address with the API                      | Accepted                         |
| [10](0010-manager-finds-versions.md)     | The manager reads GitHub and registries itself, without an account | Accepted                         |
| [11](0011-saved-and-running-settings.md) | Saved settings and running settings are kept apart                 | Accepted                         |
