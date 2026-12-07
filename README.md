<p align="center">
  <img src="docs/banner.png" alt="Stremio Ember" width="820">
</p>

<p align="center">
  A plugin loader for the <b>Stremio 5</b> desktop app on Windows.<br>
  Themes, anime extras and quality-of-life plugins, toggled from Stremio's own Settings.
</p>

---

Stremio Ember runs the official Stremio app with a small local layer on top. It adds a **Plugins** tab to Stremio's sidebar, right under Addons and styled just like it, where every plugin is off until you turn it on. Your normal Stremio stays exactly as it is: Ember is a separate shortcut, and nothing in Stremio's install folder is changed.

> **Unofficial.** Stremio Ember is a community project. It is not made by, affiliated with or endorsed by Stremio, MyAnimeList or AniSkip.

## Features

| Plugin | What it does |
|---|---|
| **AniSkip** | Skip anime openings, endings and recaps with a Skip button (or automatically), using the community [AniSkip](https://aniskip.com) database. Smooth fade instead of a hard cut, and it preloads what comes after so the skip doesn't wait on buffering. |
| **MyAnimeList Sync** | Updates your MAL list when you pass 80% of an episode: watching + episode count, completed on the last one. Never lowers your progress. |
| **Graphite theme** | Flat near-black UI with an amber accent and hairline borders. |
| **Custom Avatar** | Use your own picture as your profile avatar (only shown in Stremio Ember on your PC). |
| **Poster Size** | S / M / L / XL posters on Discover and Library. *by M-1u* |
| **Random Pick** | A random-pick button on Discover and Library. *by M-1u* |
| **Library Stats** | A stats panel for your Library. *by M-1u* |
| **Stream Quality Picker** | Groups streams by resolution with badges and a Best Pick button. *by JZOnTheGit* |

Also built in:

- **App icon picker** (**Settings > Ember > App icon**): five icons, or upload your own picture. It changes the shortcut, the title bar and the taskbar.
- **Styled subtitles**: ASS/SSA subtitles (karaoke, signs, positioning) render properly through Stremio's own player.

AniSkip and MAL Sync work with anime from the **Anime Kitsu** addon and from **Cinemeta** (IMDb IDs), including seasons that MyAnimeList splits into parts.

## Requirements

- Windows 10 or 11
- [Stremio 5](https://www.stremio.com/downloads) for Windows (the regular installer)
- [Node.js](https://nodejs.org) 18 or newer (the LTS version is fine)

## Install

1. **Download** this repository: click **Code > Download ZIP** and unzip it somewhere permanent, for example `C:\Users\<you>\stremio-ember`. Or clone it:
   ```powershell
   git clone https://github.com/Lamba2/stremio-ember.git
   ```
2. **Run the installer** from that folder:
   ```powershell
   powershell -ExecutionPolicy Bypass -File install.ps1
   ```
   It checks for Node.js and Stremio, then adds a **Stremio Ember** shortcut to your Desktop and Start menu.
3. **Open Stremio Ember** from the shortcut.

Keep the folder where it is: the shortcut runs Stremio Ember from there.

### First launch

- **Log in once.** Stremio Ember keeps its own login, separate from normal Stremio. Your addons, library and watch progress sync back from your account.
- **Turn plugins on** in the **Plugins** tab in the sidebar (the plug icon under Addons).
- Opening Stremio Ember closes normal Stremio if it's running (Stremio only allows one window at a time).

## Setting up MyAnimeList Sync

MAL Sync uses MyAnimeList's official API, so you register your own (free) app with MAL:

1. Go to [myanimelist.net/apiconfig](https://myanimelist.net/apiconfig) and click **Create ID**.
2. Fill in:
   - **App Type**: `other`
   - **App Redirect URL**: `http://127.0.0.1:11471/__ember/mal/callback`
   - **Commercial / Non-Commercial**: Non-Commercial
   - The rest describes your personal use. Read MAL's API agreement before you accept it.
3. In Stremio Ember, open the **Plugins** tab, enable **MyAnimeList Sync**, click its **Settings**, paste your **Client ID** and click **Connect MyAnimeList**.
4. Approve in the browser tab that opens. The panel shows "Connected as …".

Keep your Client ID to yourself (MAL's terms say not to share it). Your login token is stored only on your PC, in `data/mal.json`.

## Updating

Download the new version over the old folder (or `git pull`). Your settings in `data/` are kept. Restart Stremio Ember afterwards.

## Uninstall

```powershell
powershell -ExecutionPolicy Bypass -File uninstall.ps1
```

This removes the shortcuts and stops the background proxy. Then delete the folder. Normal Stremio is never touched.

## How it works

```
Stremio app ──loads its UI from──▶ http://127.0.0.1:11471  (Stremio Ember proxy, server.js)
                                        │
                                        ├─ web.stremio.com            official Stremio UI, plus ember-loader.js
                                        ├─ /__ss/ → 127.0.0.1:11470   Stremio's local streaming server
                                        └─ /__ember/…                 plugins, app icon, MAL Sync, AniSkip
```

- Stremio 5 can load its interface from any address (`--webui-url`). The launcher starts a small Node.js proxy and opens Stremio pointed at it.
- The proxy serves the official web UI unchanged, adding one script (`ember-loader.js`) that draws the Plugins tab and loads the plugins you've enabled.
- Stremio's streaming server only accepts its own origins, so the proxy passes it through on the same address. Requests from any other website are refused.

### Writing a plugin

Make a folder in `plugins/` with a `manifest.json`:

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "description": "What it does.",
  "version": "1.0.0",
  "js": "plugin.js",
  "css": "style.css",
  "logo": "logo.svg"
}
```

`css` and `js` are both optional. A JS plugin can register itself to get start/stop and a settings panel:

```js
Ember.define("my-plugin", {
  start() { /* turned on */ },
  stop() { /* turned off */ },
  settings(container) { /* build its settings UI */ },
});
```

Helpers: `Ember.toast(text)`, `Ember.playerTime()`, `Ember.playerVideoId()`, `Ember.seek(seconds)`, `Ember.smoothSeek(seconds)`, `Ember.api(path, body)`. CSS files live-reload while you edit them.

## Privacy and security

- Everything runs on your PC. The proxy only listens on `127.0.0.1` (not your network).
- Data in `data/` (settings, MAL token, custom icons/avatar) never leaves your PC, except your MAL token going to MyAnimeList's own API.
- Network requests made by Ember itself: `web.stremio.com` (the UI), `myanimelist.net` / `api.myanimelist.net` (MAL Sync), `kitsu.app` and the [Fribb/anime-lists](https://github.com/Fribb/anime-lists) mapping on GitHub (ID lookups), `api.aniskip.com` (skip times).

## Troubleshooting

| Problem | Fix |
|---|---|
| "Streaming server is not available" | Fully close Stremio (including the tray icon) and open Stremio Ember again. |
| Black video, sound plays | A theme is covering the player. Update to the latest version; Ember keeps the player see-through. |
| "Couldn't load its interface" | The proxy isn't running. Open Stremio Ember from its shortcut (not normal Stremio). |
| Something else | Check `error.log` in the Stremio Ember folder and open an issue with it. |

## Credits

- Ported plugins: **Poster Size**, **Random Pick** and **Library Stats** by [M-1u](https://github.com/M-1u), **Stream Quality Picker** by [JZOnTheGit](https://github.com/JZOnTheGit). All MIT, originally for [Stremio Enhanced](https://github.com/REVENGE977/stremio-enhanced). Their licenses are kept in each plugin's folder.
- AniSkip logo from [aniskip-extension](https://github.com/aniskip/aniskip-extension) (MIT).
- Skip times from [AniSkip](https://aniskip.com). ID mappings from [Fribb/anime-lists](https://github.com/Fribb/anime-lists) and [Kitsu](https://kitsu.app).

See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE). Ported plugins keep their own MIT licenses.
