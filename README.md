# Spotify Status Bar

A GNOME Shell extension that puts the currently playing Spotify track in your
top bar — next to WiFi / sound / battery — with a dropdown that mirrors
Spotify's mini player: album art, track + artist, a live progress bar, and
**previous / play-pause / next** controls.

Built for **GNOME Shell 45–48** (developed on Ubuntu 24.04 / GNOME 46, Wayland).
Talks to Spotify through the official **Web API** using OAuth 2.0 with PKCE, so
you only need a free Spotify developer app and its **Client ID** (no client
secret is stored anywhere).

> **Note on controls:** reading the current track works on any Spotify account.
> Skip / pause / next through the Web API require **Spotify Premium** — that's a
> Spotify restriction, not this extension's. Without Premium the display still
> works; control buttons will report that Premium is required.

---

## 1. Create a Spotify app (one-time)

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   and log in.
2. Click **Create app**. Name/description can be anything.
3. In the app's settings, under **Redirect URIs**, add exactly:

   ```
   http://127.0.0.1:8888/callback
   ```

4. For the APIs, select **Web API**. Save.
5. Copy the **Client ID** (you do **not** need the client secret).

## 2. Install

```bash
./install.sh
```

This copies the extension into `~/.local/share/gnome-shell/extensions/` and
compiles its settings schema.

## 3. Enable

On **Wayland**, new extensions are only picked up after a session restart, so:

1. **Log out and back in.**
2. Enable it:

   ```bash
   gnome-extensions enable spotify-statusbar@gavin.local
   ```

## 4. Connect your account

```bash
gnome-extensions prefs spotify-statusbar@gavin.local
```

- Paste your **Client ID**.
- Click **Log in with Spotify** — your browser opens, you authorize, and the
  tab confirms it's connected.

The track should appear in the top bar within a few seconds while Spotify is
playing.

---

## Settings

| Setting | What it does |
| --- | --- |
| Client ID | Your Spotify app's Client ID. |
| Show artist in the top bar | Toggle `Title — Artist` vs just the title. |
| Max characters in the top bar | Truncates long titles with an ellipsis. |
| Refresh interval | How often it polls while the dropdown is closed. |

## How it works

- `extension.js` — the panel indicator, dropdown UI, polling, and live progress.
- `spotifyApi.js` — Web API client with automatic access-token refresh.
- `oauth.js` — PKCE login: opens a loopback server on `127.0.0.1:8888`, launches
  the browser, exchanges the code for tokens.
- `tokenStore.js` — stores tokens in the login keyring via libsecret.
- `prefs.js` — the settings window.
- `util.js` — libsoup HTTP, PKCE crypto (CSPRNG), album-art download.
- `spotify-login.js` — standalone CLI login helper (no settings window needed).

Tokens (access + refresh) are stored **encrypted in the GNOME login keyring**
(libsecret / Secret Service), not in dconf. Only the public Client ID and
display preferences live in GSettings. The access token is refreshed
automatically; the dropdown re-syncs with Spotify every few seconds and ticks
the progress bar locally in between.

## Uninstall

```bash
gnome-extensions disable spotify-statusbar@gavin.local
rm -rf ~/.local/share/gnome-shell/extensions/spotify-statusbar@gavin.local
```

## Troubleshooting

- **Nothing in the top bar:** confirm it's enabled
  (`gnome-extensions info spotify-statusbar@gavin.local`) and that you logged out/in.
- **"Not connected":** open prefs, check the Client ID, log in again.
- **Controls do nothing / "requires Premium":** Web API playback control needs
  Premium, and there must be an active Spotify device (start playing once).
- **Watch logs:** `journalctl -f -o cat /usr/bin/gnome-shell`
