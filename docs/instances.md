# Instances

An instance is one Lavalink server in a container of its own. Its settings, password and ports belong to it alone, so a change to one instance leaves the others running.

None of this has run on a real Docker Engine yet. [TODO.md](../TODO.md) shows what is verified.

## Create one

**Simple setup** asks for a name, a host, a size and who can connect. **Advanced setup** shows every setting. Both look for problems while you type, such as a port that is taken, an image for another processor, or more memory than the host has.

The first start downloads the image, so it can take a few minutes. After that, the page of the instance shows the address. **Show password** gives the password for your bot.

Passwords are random unless you enter your own. They are stored encrypted, and showing one needs a recent sign-in and is recorded in the audit log.

## When changes take effect

Saving settings does not touch the running container. The page says what is not in use yet.

| Choose                  | What happens                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| Save for the next start | Used the next time somebody starts or restarts the instance                                         |
| Save and apply now      | A new container replaces the old one. Music stops for a moment.                                     |
| Make a new container    | The same version again, in a fresh container                                                        |
| Get the newest version  | Looks for the newest version that the settings allow. Nothing else brings another version by itself |

The old container stays until Lavalink answers in the new one. If that fails, the new one is removed, the old one starts again, and the page shows the reason.

Only folders listed under **Storage** survive a replacement. Everything else in the container is made again.

## Who can connect

| Address                    | Who can reach it                                    |
| -------------------------- | --------------------------------------------------- |
| `127.0.0.1` (default)      | Programs on the same server                         |
| A private or VPN address   | Devices in that network                             |
| A public one, or `0.0.0.0` | Everybody. Needs a confirmation, which is recorded. |

Two warnings apply to public addresses:

- Docker opens published ports past `ufw` and `firewalld`. A rule there does not protect them.
- Lavalink does not encrypt its connection, so its password can be read on the way. Use a VPN or a reverse proxy with HTTPS.

**Test connections** tries the ports from where the manager runs. It cannot see a firewall of your provider or router.

## Ports and addresses

Leave a port empty to get the first free one from the range of the host. The page **Addresses and ports** shows the range, what is taken, and reservations that keep a port free for something else.

The manager knows about its own instances and, on Linux, about ports that other programs use at the moment. It does not know about programs that are stopped right now.

Addresses that a server cannot know itself can be added there as notes: the domain that bots should use, an address behind NAT, or the outgoing one. They change nothing on the host.

## Docker networks

| Choice                         | Use it when                                                                                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard Docker network        | Almost always                                                                                                                                                         |
| A network of your own          | Other containers connect by name, the container needs a fixed address, or outgoing connections should use a certain address of the host. Create it under **Networks** |
| The network of the host itself | Ports should not go through Docker. Lavalink and its plugins can then reach everything that listens only on the host                                                  |

## Proxy

With a proxy, Lavalink loads tracks through it. Voice connections do not use it. The password of the proxy is stored encrypted.

## Copy and move

- **Clone** copies the settings. The copy gets its own password and ports, no fixed address, and is never public at first.
- **Export settings** saves a file without passwords. **Import** makes an instance from it, with a new password. Ports that are taken are replaced, and a network of your own has to be chosen again.

Stored folders are not copied by either.

## Maintenance

During maintenance, only people who may change an instance can start or stop it. The container is not touched.

## Delete

Deleting removes the container, settings and password. Stored folders stay on the host as Docker volumes, unless you choose to delete them too.

If the host is gone, the manager can only **forget** the instance. Its container stays on the host and may keep running.
