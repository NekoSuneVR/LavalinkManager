# Versions

What the manager knows about Lavalink versions, and how it decides what an instance runs.

## Three separate choices

| Choice         | Default           | Where                                                                              |
| -------------- | ----------------- | ---------------------------------------------------------------------------------- |
| Server build   | Official Lavalink | **Builds and platforms**: forks, container images and JAR files can be added       |
| Voice platform | Discord           | **Builds and platforms**: others can be added, and one instance can serve several  |
| Version        | Stable channel    | A channel that follows new releases, or one version that stays until you change it |

An instance never changes to another build by itself.

## Channels

| Channel           | Offers                                                   |
| ----------------- | -------------------------------------------------------- |
| Stable            | Stable releases only                                     |
| Release candidate | The above, and prereleases such as `4.4.0-rc.1`          |
| Beta              | The above, and betas                                     |
| Nightly           | Only builds of the latest code, named after their commit |

A pinned version can also hold the digest of its image. If the project then puts another image under the same version, the manager reports it instead of using it.

## Where versions come from

| Build             | Versions                      | Images                                           |
| ----------------- | ----------------------------- | ------------------------------------------------ |
| With a repository | GitHub releases, up to 500    | The same version as a tag of its image, if given |
| Only an image     | Tags that look like a version | The same tags                                    |
| Neither           | JAR files that you upload     | None                                             |

Checks run every six hours ([settings](configuration.md)). Images are looked up for the 12 newest versions, and for older ones when you press **Check the registry**. The last ten nightly builds are kept.

## Voice support

The manager says that a version works with Discord only if it is an official version that is known to support DAVE, or a build whose administrator confirmed that it uses the same version numbers. Everything else is "unverified". That is not a warning: nobody has checked it.

A supported server is not enough. The library of the bot must support DAVE as well.

## Uploading a JAR file

Add a build without a repository and image, then choose **Upload a JAR file** from its menu. The file must be a server that can be started, up to 300 MB. Its version and Java version are read from the file. Give the SHA-256 checksum if the project publishes one.

The manager cannot tell whether code is safe. Only add builds that you trust.

With a reverse proxy, allow request bodies of that size for `/api/`.
