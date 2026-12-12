# Spotify Status Bar

A GNOME Shell extension that puts the currently playing Spotify track in your
top bar, next to the WiFi, sound, and battery icons. Click it to open a dropdown
like Spotify's mini player: album art, track and artist, a live progress bar,
and previous / play-pause / next controls.

Built for GNOME Shell 45 to 48 (developed on Ubuntu 24.04 / GNOME 46, Wayland).
It talks to Spotify through the official Web API using OAuth 2.0 with PKCE, so
all you need is a free Spotify developer app and its Client ID. There is no
client secret to store.

> Note on controls: reading the current track works on any Spotify account, but
> skipping and pausing through the Web API require Spotify Premium. That is
> Spotify's restriction. Without Premium the display still works, and the
> control buttons report that Premium is required.

> Note on volume: the volume slider only shows up when the active device
> reports that it supports volume control. Some Connect targets, like certain
> casts and speakers, don't expose it through the Web API at all, so on those
> the slider is hidden instead of shown grayed out.

## 1. Create a Spotify app (one-time)

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   and log in.
2. Click Create app. The name and description can be anything.
3. In the app's settings, under Redirect URIs, add exactly:

   ```
   http://127.0.0.1:8888/callback
   ```

4. Under APIs, select Web API, then save.
5. Copy the Client ID. You do not need the client secret.

## 2. Install

```bash
./install.sh
```

This copies the extension into `~/.local/share/gnome-shell/extensions/` and
compiles its settings schema.

## 3. Enable

On Wayland, new extensions load only after a session restart:

1. Log out and back in.
2. Enable it:

   ```bash
   gnome-extensions enable spotify-statusbar@gavin.local
   ```

## 4. Connect your account

```bash
gnome-extensions prefs spotify-statusbar@gavin.local
```

Paste your Client ID, then click Log in with Spotify. Your browser opens, you
authorize, and the tab confirms the connection. The track appears in the top bar
within a few seconds while Spotify is playing.

## Settings

| Setting | What it does |
| --- | --- |
| Client ID | Your Spotify app's Client ID. |
| Show artist in the top bar | Show the artist next to the title, or just the title. |
| Max characters in the top bar | Truncates long titles with an ellipsis. |
| Refresh interval | How often it polls while the dropdown is closed. |

## How it works

- `extension.js`: the panel indicator, dropdown UI, polling, and live progress.
- `spotifyApi.js`: Web API client with automatic access-token refresh.
- `oauth.js`: PKCE login. Opens a loopback server on `127.0.0.1:8888`, launches
  the browser, and exchanges the code for tokens.
- `tokenStore.js`: stores tokens in the login keyring via libsecret.
- `prefs.js`: the settings window.
- `util.js`: libsoup HTTP, PKCE crypto, album-art download.
- `spotify-login.js`: a standalone CLI login helper for logging in without the
  settings window.

Access and refresh tokens are stored encrypted in the GNOME login keyring
(libsecret / Secret Service) rather than in dconf. Only the public Client ID and
display preferences live in GSettings. The access token refreshes automatically.
The dropdown re-syncs with Spotify every few seconds and ticks the progress bar
locally in between.

## Uninstall

```bash
gnome-extensions disable spotify-statusbar@gavin.local
rm -rf ~/.local/share/gnome-shell/extensions/spotify-statusbar@gavin.local
```

## Troubleshooting

- Nothing in the top bar: confirm it is enabled
  (`gnome-extensions info spotify-statusbar@gavin.local`) and that you logged out
  and back in.
- "Not connected": open prefs, check the Client ID, and log in again.
- Controls do nothing, or report that Premium is required: Web API playback
  control needs Premium, and a Spotify device must be active (play something once).
- Watch logs: `journalctl -f -o cat /usr/bin/gnome-shell`

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
