# Music node

A ready-made Lavalink server with YouTube, SoundCloud, Spotify and Apple Music, in [deploy/music](../deploy/music/compose.yml). It is for using these plugins before the manager can install them itself.

**The manager does not control this server.** It runs next to it, and does not appear under Instances.

## Start

```sh
cd deploy/music
cp .env.example .env
chmod 600 .env
# Edit .env: LAVALINK_PASSWORD and YT_CIPHER_TOKEN are required.
docker compose up -d
docker compose logs -f lavalink
```

Lavalink listens on `127.0.0.1:2333`. Change `LAVALINK_PORT` if an instance of the manager already uses that port. A bot in another Compose project can join the network `lavalink-music_default` and connect to `lavalink-v4:2333`.

## What is in it

| Part                 | Purpose                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------- |
| Lavalink 4.2.2       | The server. Set `LAVALINK_VERSION` for another one.                                       |
| YouTube plugin       | Replaces the source in Lavalink, which no longer works                                    |
| yt-cipher            | Solves YouTube's signatures for that plugin                                               |
| Soundy               | Plays SoundCloud. Downloaded from GitHub and checked, because no Maven repository has it. |
| LavaSrc              | Finds songs of Spotify and Apple Music, and plays them from YouTube                       |
| webpo-generator      | Optional, see below                                                                       |
| Spotify token server | Optional, see below                                                                       |

CI starts it on AMD64 and ARM64, and checks that Lavalink answers with all plugins and sources. **Playing music is not tested**, and neither is Spotify.

## Spotify

Make an application at <https://developer.spotify.com/dashboard>. Put its ID and secret in `.env`, and set `SPOTIFY_ENABLED=true`.

## Optional: webpo-generator

It makes poTokens for YouTube. The released YouTube plugin (1.18.2) **has no setting for it and ignores it**. It only helps with a plugin build that contains [pull request 229](https://github.com/lavalink-devs/youtube-source/pull/229), which was not merged on 2026-12-15. Such a build is code of somebody else, so use one only if you trust its author.

In `.env`, set `WEBPO_TOKEN`, `YOUTUBE_PLUGIN` and `YOUTUBE_PLUGIN_REPOSITORY`, and add `compose.webpo.yml` to `COMPOSE_FILE`.

## Optional: Spotify token server

Some Spotify content needs an anonymous token that the official keys do not give. LavaSrc can ask a server of your own for it.

Put your program at `deploy/music/tokener/tokener.mjs`, and add `compose.spotify-tokener.yml` to `COMPOSE_FILE`. Git ignores that folder.

The program is not part of this repository. Programs like this imitate Spotify's website, which Spotify's terms do not allow, and stop working when Spotify changes it. Whether to use one is your decision.
