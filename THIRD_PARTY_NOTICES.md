# Third-party notices

Stremio Ember includes or uses the following third-party work.

## Included in this repository

| Component | Author | License | Location |
|---|---|---|---|
| Poster Size plugin | M-1u | MIT | `plugins/poster-size/` (see `LICENSE`) |
| Random Pick plugin | M-1u | MIT | `plugins/random-pick/` (see `LICENSE`) |
| Library Stats plugin | M-1u | MIT | `plugins/library-stats/` (see `LICENSE`) |
| Stream Quality Picker plugin | JZOnTheGit | MIT | `plugins/stream-quality-picker/` (see `LICENSE`) |
| AniSkip logo (`plugins/aniskip/logo.png`) | Lexes Jan Mantiquilla (aniskip-extension) | MIT | `plugins/aniskip/LOGO-LICENSE` |

The four plugins above are unmodified copies of the versions published for Stremio Enhanced.

## Used at runtime (not included)

- **Stremio web UI**: loaded from `web.stremio.com` when you use the app. Stremio Ember does not redistribute it.
- **Stremio's app icon**: extracted from your own Stremio install by `install.ps1`; not included in this repository.
- **AniSkip API** (`api.aniskip.com`): community skip times.
- **MyAnimeList API** (`api.myanimelist.net`): used with your own registered Client ID, under MyAnimeList's API License and Developer Agreement.
- **Kitsu API** (`kitsu.app`) and **Fribb/anime-lists** (GitHub): anime ID mappings, downloaded at runtime.

Stremio, MyAnimeList, AniSkip and Kitsu are trademarks of their respective owners. Stremio Ember is not affiliated with any of them.
