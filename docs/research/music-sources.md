# Music sources

Based on the LavaSrc, youtube-source and Lavalink documentation, read on 2026-12-15. Nothing here was tested with real accounts. Plugin versions at the time: LavaSrc 4.8.3, youtube-source 1.18.2.

## Summary

**Playback:** _Direct_ means the source provides the audio. _Mirror_ means it provides only track details, and the audio comes from a match on another source.

| Source                                    | Provided by    | Playback   | Credentials                                                      | Guided setup                                     |
| ----------------------------------------- | -------------- | ---------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| YouTube, YouTube Music                    | youtube-source | Direct     | Optional OAuth device code, or poToken                           | Yes                                              |
| SoundCloud, Bandcamp, Twitch, Vimeo, Nico | Lavalink       | Direct     | None in the example config                                       | Yes                                              |
| HTTP streams, radio                       | Lavalink       | Direct     | None                                                             | Yes, with a warning                              |
| Local files                               | Lavalink       | Direct     | None                                                             | Yes, approved folders only                       |
| Spotify                                   | LavaSrc        | **Mirror** | Client ID and secret from Spotify's developer dashboard          | Yes                                              |
| Apple Music                               | LavaSrc        | **Mirror** | MusicKit key, key ID and team ID from an Apple developer account | Yes                                              |
| Flowery TTS                               | LavaSrc        | Direct     | None                                                             | Yes                                              |
| Yandex Music                              | LavaSrc        | Direct     | Account access token, valid for a year                           | Manual entry                                     |
| VK Music                                  | LavaSrc        | Direct     | Account token that can reach personal data                       | Manual entry, with a warning                     |
| Qobuz                                     | LavaSrc        | Direct     | Session token copied from the browser; paid account              | No                                               |
| Tidal                                     | LavaSrc        | **Mirror** | Token with no documented official source                         | No                                               |
| Deezer                                    | LavaSrc        | Direct     | Track decryption key, plus the `arl` login cookie                | No                                               |
| JioSaavn                                  | LavaSrc        | Direct     | Track decryption key                                             | No                                               |
| yt-dlp                                    | LavaSrc        | Direct     | None, but needs the yt-dlp program in the container              | Later                                            |
| Amazon Music                              | Not in LavaSrc | None       |                                                                  | Unsupported, unless a maintained plugin is found |

"No" follows [decision 6](../decisions/0006-restricted-sources.md). Settings added by hand in the YAML editor are still kept.

## Details that affect the design

### YouTube

- Available clients change between plugin versions, so the list must be tied to the installed version.
- OAuth works only with the `TV` and `ANDROID_VR` clients, which use separate refresh tokens.
- `TV` can play but provides no metadata, so it needs another client for search and lookups.
- `MUSIC` can search but cannot play.
- `poToken` applies only to `WEB` and `WEBEMBEDDED`.
- A token can be set on a running node through `POST /youtube`. It must also be written to the configuration to be there after the container is replaced.
- Upstream warns that OAuth can lead to the account being terminated. See the [security model](../security-model.md#youtube-tokens) for token exposure.

### Spotify

- Client ID and secret are required for `spsearch`.
- Spotify's own generated playlists and lyrics need anonymous or account tokens. The account option is the `sp_dc` browser cookie, so it has no guided setup.
- Recommendations by seed need Spotify's extended quota mode or anonymous tokens.

### Apple Music

- LavaSrc also describes copying a token out of Apple's website code. We offer only the official developer key.

### Mirror sources

- `plugins.lavasrc.providers` sets the order in which other sources are searched for the audio. The default is YouTube by ISRC (a recording's unique code), then YouTube by text. If YouTube is broken, Spotify and Apple Music playback breaks too, so the dashboard must show that dependency.
- A text match can return the wrong recording. Show when a match was made without an ISRC.

### Changing settings without a restart

`PATCH /v4/lavasrc/config` covers Spotify, Apple Music, Deezer, Yandex, VK, Qobuz and yt-dlp. It does not save to `application.yml`, so the manager must store the change as well.

### HTTP and local files

- With HTTP enabled, anyone who can request a track can make the node connect to an address they choose. This reveals its IP address and may reach private services. Keep it off by default, and offer Lavalink's `httpConfig` proxy.
- Local files must be limited to folders an administrator approved, mounted read-only.

### Regional restrictions

LavaSrc says Yandex, VK and JioSaavn depend on region, and offers proxy settings for that. We do not suggest or generate them.

## Sources

- <https://github.com/topi314/LavaSrc>
- <https://github.com/lavalink-devs/youtube-source>
- <https://github.com/lavalink-devs/Lavalink/blob/master/LavalinkServer/application.yml.example>
