// Spotify Status Bar — GNOME Shell extension entry point.

import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {SpotifyClient} from './spotifyApi.js';
import * as Util from './util.js';

const BAR_WIDTH = 300; // keep in sync with .spotify-bar width in stylesheet.css
const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'spotify-statusbar']);

function fmtTime(ms) {
    const total = Math.floor(Math.max(0, ms) / 1000);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
}

const SpotifyIndicator = GObject.registerClass(
class SpotifyIndicator extends PanelMenu.Button {
    _init(ext) {
        super._init(0.0, 'Spotify Status Bar', false);

        this._ext = ext;
        this._settings = ext.getSettings();
        this._client = new SpotifyClient(this._settings);

        this._trackId = null;
        this._isPlaying = false;
        this._progressMs = 0;
        this._durationMs = 0;
        this._lastSyncUs = 0;
        this._closedTimer = 0;
        this._tickTimer = 0;
        this._openSyncCount = 0;
        this._polling = false;
        this._destroyed = false;

        // --- Panel button content -------------------------------------
        const box = new St.BoxLayout({style_class: 'panel-status-menu-box spotify-panel-box'});
        this._panelIcon = new St.Icon({
            icon_name: 'audio-headphones-symbolic',
            style_class: 'system-status-icon',
        });
        this._panelLabel = new St.Label({
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'spotify-panel-label',
        });
        box.add_child(this._panelIcon);
        box.add_child(this._panelLabel);
        this.add_child(box);

        this._buildMenu();

        // Re-render when login state changes; restart polling if interval changed.
        this._cTok = this._settings.connect('changed::tokens-stamp',
            () => this._client.load().then(() => this._refreshNow()).catch(() => {}));
        this._cPoll = this._settings.connect('changed::poll-closed',
            () => this._startClosedPolling());

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._onMenuOpen();
            else
                this._onMenuClose();
        });

        this._startClosedPolling();
        this._client.load().then(() => this._refreshNow()).catch(() => this._refreshNow());
    }

    _buildMenu() {
        // Header: album art + title/artist.
        const header = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const hbox = new St.BoxLayout({style_class: 'spotify-header', x_expand: true});
        this._art = new St.Icon({
            icon_name: 'audio-x-generic-symbolic',
            icon_size: 84,
            style_class: 'spotify-art',
        });
        const info = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'spotify-info',
        });
        this._titleLabel = new St.Label({text: 'Not playing', style_class: 'spotify-title'});
        this._titleLabel.clutter_text.set_line_wrap(true);
        this._artistLabel = new St.Label({text: '', style_class: 'spotify-artist'});
        this._artistLabel.clutter_text.set_line_wrap(true);
        info.add_child(this._titleLabel);
        info.add_child(this._artistLabel);
        hbox.add_child(this._art);
        hbox.add_child(info);
        header.add_child(hbox);
        this.menu.addMenuItem(header);

        // Progress bar + times.
        const prog = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const pbox = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: 'spotify-progress-box',
        });
        this._bar = new St.BoxLayout({style_class: 'spotify-bar'});
        this._barFill = new St.Widget({style_class: 'spotify-bar-fill'});
        this._bar.add_child(this._barFill);
        const times = new St.BoxLayout({x_expand: true, style_class: 'spotify-times'});
        this._posLabel = new St.Label({text: '0:00'});
        this._durLabel = new St.Label({
            text: '0:00',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        times.add_child(this._posLabel);
        times.add_child(this._durLabel);
        pbox.add_child(this._bar);
        pbox.add_child(times);
        prog.add_child(pbox);
        this.menu.addMenuItem(prog);

        // Controls: previous / play-pause / next.
        const ctrl = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const cbox = new St.BoxLayout({
            x_expand: true,
            x_align: Clutter.ActorAlign.CENTER,
            style_class: 'spotify-controls',
        });
        this._prevBtn = this._makeButton('media-skip-backward-symbolic',
            () => this._do('previous'));
        this._playBtn = this._makeButton('media-playback-start-symbolic',
            () => this._togglePlay());
        this._playBtn.add_style_class_name('spotify-play');
        this._nextBtn = this._makeButton('media-skip-forward-symbolic',
            () => this._do('next'));
        cbox.add_child(this._prevBtn);
        cbox.add_child(this._playBtn);
        cbox.add_child(this._nextBtn);
        ctrl.add_child(cbox);
        this.menu.addMenuItem(ctrl);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._statusItem = new PopupMenu.PopupMenuItem('');
        this._statusItem.visible = false;
        this._statusItem.sensitive = false;
        this.menu.addMenuItem(this._statusItem);

        this._loginItem = new PopupMenu.PopupMenuItem('Sign in to Spotify…');
        this._loginItem.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(this._loginItem);

        const prefItem = new PopupMenu.PopupMenuItem('Settings…');
        prefItem.connect('activate', () => this._ext.openPreferences());
        this.menu.addMenuItem(prefItem);
    }

    _makeButton(iconName, callback) {
        const btn = new St.Button({
            style_class: 'spotify-ctrl-btn',
            can_focus: true,
            child: new St.Icon({icon_name: iconName, icon_size: 22}),
        });
        btn.connect('clicked', callback);
        return btn;
    }

    // --- Polling / timers ---------------------------------------------
    _startClosedPolling() {
        if (this._closedTimer) {
            GLib.source_remove(this._closedTimer);
            this._closedTimer = 0;
        }
        const secs = this._settings.get_int('poll-closed');
        this._closedTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            this._poll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _onMenuOpen() {
        this._openSyncCount = 0;
        this._poll();
        if (!this._tickTimer) {
            this._tickTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._tick();
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    _onMenuClose() {
        if (this._tickTimer) {
            GLib.source_remove(this._tickTimer);
            this._tickTimer = 0;
        }
    }

    _tick() {
        if (this._isPlaying && this._durationMs > 0) {
            const now = GLib.get_monotonic_time();
            this._progressMs += (now - this._lastSyncUs) / 1000;
            this._lastSyncUs = now;
            if (this._progressMs > this._durationMs)
                this._progressMs = this._durationMs;
            this._updateBar();
        }
        // Re-sync from the server every ~5 seconds while open.
        if (++this._openSyncCount >= 5) {
            this._openSyncCount = 0;
            this._poll();
        }
    }

    _refreshNow() {
        this._poll();
    }

    async _poll() {
        if (this._destroyed || this._polling)
            return;
        this._polling = true;
        try {
            if (!this._client._loaded)
                await this._client.load();
            if (!this._client.isConfigured()) {
                this._renderLoggedOut();
                return;
            }
            const playback = await this._client.getPlayback();
            this._applyPlayback(playback);
        } catch (e) {
            if (String(e.message || e).includes('not-logged-in'))
                this._renderLoggedOut();
            else
                this._setStatus(`⚠ ${e.message || e}`);
        } finally {
            this._polling = false;
        }
    }

    // --- Rendering -----------------------------------------------------
    _applyPlayback(playback) {
        this._loginItem.visible = false;

        if (!playback || !playback.item) {
            this._isPlaying = false;
            this._progressMs = 0;
            this._durationMs = 0;
            this._trackId = null;
            this._titleLabel.text = 'Nothing playing';
            this._artistLabel.text = 'Start Spotify on any device';
            this._panelLabel.text = '';
            this._setPlayIcon(false);
            this._setStatus('');
            this._clearArt();
            this._updateBar();
            return;
        }

        const item = playback.item;
        const artists = (item.artists || []).map(a => a.name).join(', ');

        this._isPlaying = !!playback.is_playing;
        this._progressMs = playback.progress_ms || 0;
        this._durationMs = item.duration_ms || 0;
        this._lastSyncUs = GLib.get_monotonic_time();

        this._titleLabel.text = item.name || '';
        this._artistLabel.text = artists;
        this._setPlayIcon(this._isPlaying);
        this._setStatus('');
        this._updatePanelLabel(item.name || '', artists);

        const id = item.id || item.name;
        if (id !== this._trackId) {
            this._trackId = id;
            this._loadArt(item);
        }

        this._updateBar();
    }

    _renderLoggedOut() {
        this._isPlaying = false;
        this._progressMs = 0;
        this._durationMs = 0;
        this._trackId = null;
        this._panelLabel.text = '';
        this._panelIcon.icon_name = 'audio-headphones-symbolic';
        this._titleLabel.text = 'Not connected';
        this._artistLabel.text = 'Sign in to show your music';
        this._loginItem.visible = true;
        this._setPlayIcon(false);
        this._setStatus('');
        this._clearArt();
        this._updateBar();
    }

    _updatePanelLabel(title, artist) {
        const maxLen = this._settings.get_int('max-title-length');
        let text = title;
        if (this._settings.get_boolean('show-artist') && artist)
            text = `${title} — ${artist}`;
        if (text.length > maxLen)
            text = `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
        this._panelLabel.text = text;
    }

    _updateBar() {
        const frac = this._durationMs > 0
            ? Math.min(1, this._progressMs / this._durationMs) : 0;
        this._barFill.set_width(Math.round(BAR_WIDTH * frac));
        this._posLabel.text = fmtTime(this._progressMs);
        this._durLabel.text = fmtTime(this._durationMs);
    }

    _setPlayIcon(playing) {
        const icon = this._playBtn.get_child();
        if (icon) {
            icon.icon_name = playing
                ? 'media-playback-pause-symbolic'
                : 'media-playback-start-symbolic';
        }
    }

    _setStatus(text) {
        if (text) {
            this._statusItem.label.text = text;
            this._statusItem.visible = true;
        } else {
            this._statusItem.visible = false;
        }
    }

    _clearArt() {
        this._art.gicon = null;
        this._art.icon_name = 'audio-x-generic-symbolic';
    }

    async _loadArt(item) {
        try {
            const images = (item.album && item.album.images) || [];
            if (!images.length) {
                this._clearArt();
                return;
            }
            // Prefer a mid-size image if present.
            const url = (images[1] || images[0]).url;
            const id = String(item.id || item.name).replace(/[^A-Za-z0-9]/g, '');
            GLib.mkdir_with_parents(CACHE_DIR, 0o755);
            const path = GLib.build_filenamev([CACHE_DIR, `art-${id}.jpg`]);

            const ok = Gio.File.new_for_path(path).query_exists(null)
                || await Util.downloadToFile(url, path);

            // Guard against a track change that happened while downloading.
            if (ok && this._trackId === (item.id || item.name)) {
                this._art.icon_name = null;
                this._art.gicon = Gio.FileIcon.new(Gio.File.new_for_path(path));
            }
        } catch {
            this._clearArt();
        }
    }

    // --- Controls ------------------------------------------------------
    _togglePlay() {
        const next = !this._isPlaying;
        this._isPlaying = next;        // optimistic
        this._setPlayIcon(next);
        this._do(next ? 'play' : 'pause');
    }

    async _do(action) {
        try {
            const res = await this._client[action]();
            if (res && res.status === 403)
                this._setStatus('Playback control requires Spotify Premium.');
            else if (res && res.status === 404)
                this._setStatus('No active device — start playback somewhere first.');
        } catch (e) {
            if (String(e.message || e).includes('not-logged-in'))
                this._renderLoggedOut();
        }
        // Give Spotify a moment, then re-sync true state.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            this._poll();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        this._destroyed = true;
        if (this._closedTimer) {
            GLib.source_remove(this._closedTimer);
            this._closedTimer = 0;
        }
        if (this._tickTimer) {
            GLib.source_remove(this._tickTimer);
            this._tickTimer = 0;
        }
        if (this._cTok) {
            this._settings.disconnect(this._cTok);
            this._cTok = 0;
        }
        if (this._cPoll) {
            this._settings.disconnect(this._cPoll);
            this._cPoll = 0;
        }
        super.destroy();
    }
});

export default class SpotifyStatusBarExtension extends Extension {
    enable() {
        this._indicator = new SpotifyIndicator(this);
        const pos = this.getSettings().get_int('panel-position');
        Main.panel.addToStatusArea('spotify-statusbar', this._indicator, pos, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
