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
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {SpotifyClient} from './spotifyApi.js';
import * as Util from './util.js';

const CACHE_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'spotify-statusbar']);
const HANDLE_SIZE = 12; // seek handle diameter; bar hit area is 16px tall (see stylesheet)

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
        this._shuffle = false;
        this._repeat = 'off';       // 'off' | 'context' | 'track'
        this._dragging = false;
        this._seekFrac = 0;
        this._seekGrab = null;
        this._supportsVolume = false;
        this._volumePercent = 100;
        this._volumeDragging = false;
        this._lastSyncUs = 0;
        this._closedTimer = 0;
        this._tickTimer = 0;
        this._openSyncCount = 0;
        this._queueSyncCount = 0;
        this._queueLoading = false;
        this._queueLoadedOnce = false;
        this._lastQueueKey = null;
        this._queueSearchToken = 0;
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
        // Reactive 16px hit strip; the thin 4px track/fill and the handle are
        // positioned by hand inside it (see _layoutBar).
        this._bar = new St.Widget({
            style_class: 'spotify-bar',
            reactive: true,
            track_hover: true,
            x_expand: true,
        });
        this._barTrack = new St.Widget({style_class: 'spotify-bar-track'});
        this._barFill = new St.Widget({style_class: 'spotify-bar-fill'});
        this._barHandle = new St.Widget({style_class: 'spotify-bar-handle'});
        this._barHandle.opacity = 0;
        this._bar.add_child(this._barTrack);
        this._bar.add_child(this._barFill);
        this._bar.add_child(this._barHandle);
        this._bar.connect('button-press-event', (_a, event) => this._onSeekPress(event));
        this._bar.connect('motion-event', (_a, event) => this._onSeekMotion(event));
        this._bar.connect('button-release-event', (_a, event) => this._onSeekRelease(event));
        this._bar.connect('notify::width', () => this._layoutBar());
        this._bar.connect('notify::hover', () => this._updateHandleVisibility());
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
        const shuf = this._makeToggleButton('media-playlist-shuffle-symbolic',
            () => this._toggleShuffle());
        this._shuffleBtn = shuf.btn;
        this._shuffleIcon = shuf.icon;
        this._shuffleDot = shuf.dot;
        this._prevBtn = this._makeButton('media-skip-backward-symbolic',
            () => this._do(() => this._client.previous()));
        this._playBtn = this._makeButton('media-playback-start-symbolic',
            () => this._togglePlay());
        this._playBtn.add_style_class_name('spotify-play');
        this._nextBtn = this._makeButton('media-skip-forward-symbolic',
            () => this._do(() => this._client.next()));
        const rep = this._makeToggleButton('media-playlist-repeat-symbolic',
            () => this._cycleRepeat());
        this._repeatBtn = rep.btn;
        this._repeatIcon = rep.icon;
        this._repeatDot = rep.dot;
        cbox.add_child(this._shuffleBtn);
        cbox.add_child(this._prevBtn);
        cbox.add_child(this._playBtn);
        cbox.add_child(this._nextBtn);
        cbox.add_child(this._repeatBtn);
        ctrl.add_child(cbox);
        this.menu.addMenuItem(ctrl);

        // Volume slider — only shown when the active device reports volume
        // support (some Connect targets, e.g. casts, don't).
        const volItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const volBox = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'spotify-volume-box',
        });
        this._volumeIcon = new St.Icon({
            icon_name: 'audio-volume-high-symbolic',
            icon_size: 16,
            style_class: 'spotify-volume-icon',
        });
        this._volumeSlider = new Slider(1);
        this._volumeSlider.x_expand = true;
        this._volumeSliderChangedId = this._volumeSlider.connect('notify::value',
            () => this._updateVolumeIcon(this._volumeSlider.value));
        this._volumeSlider.connect('drag-begin', () => (this._volumeDragging = true));
        this._volumeSlider.connect('drag-end', () => this._onVolumeDragEnd());
        volBox.add_child(this._volumeIcon);
        volBox.add_child(this._volumeSlider);
        volItem.add_child(volBox);
        this._volumeItem = volItem;
        this._volumeItem.visible = false;
        this.menu.addMenuItem(volItem);

        // Device switcher — devices are fetched lazily, each time this
        // submenu is opened (not every time the main dropdown opens), so a
        // rarely-used switcher doesn't add an extra API call every time the
        // dropdown opens.
        this._devicesItem = new PopupMenu.PopupSubMenuMenuItem('Devices', true);
        this._devicesItem.icon.icon_name = 'audio-speakers-symbolic';
        this._devicesItem.visible = false;
        this._devicesLoading = false;
        this._devicesItem.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._loadDevices();
        });
        this.menu.addMenuItem(this._devicesItem);

        // Queue — upcoming tracks plus a catalog search to add more to the
        // end. The Web API has no endpoint to remove or reorder a queued
        // track, so this only ever shows the list and appends to it.
        this._queueItem = new PopupMenu.PopupSubMenuMenuItem('Queue', true);
        this._queueItem.icon.icon_name = 'view-list-symbolic';
        this._queueItem.visible = false;
        // The upcoming-tracks list is capped to a fixed height and scrolls;
        // the search box below it is a separate, unscrolled menu item, so a
        // long queue can never push it out of view.
        this._queueListBox = new St.BoxLayout({vertical: true, x_expand: true});
        this._queueScroll = new St.ScrollView({
            style_class: 'spotify-queue-scroll',
            x_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
        });
        this._queueScroll.add_child(this._queueListBox);
        const queueListItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        queueListItem.add_child(this._queueScroll);
        this._queueItem.menu.addMenuItem(queueListItem);
        this._queueItem.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const searchItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._queueSearchEntry = new St.Entry({
            style_class: 'spotify-search-entry',
            hint_text: 'Search to add to queue…',
            can_focus: true,
            x_expand: true,
        });
        this._queueSearchEntry.clutter_text.connect('activate',
            () => this._searchForQueue());
        searchItem.add_child(this._queueSearchEntry);
        this._queueItem.menu.addMenuItem(searchItem);
        this._queueSearchSection = new PopupMenu.PopupMenuSection();
        this._queueItem.menu.addMenuItem(this._queueSearchSection);
        this._queueItem.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._queueSyncCount = 0;
                this._loadQueue();
            }
        });
        this.menu.addMenuItem(this._queueItem);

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

    // A control button with a small dot beneath it that lights up when the
    // toggle (shuffle / repeat) is active.
    _makeToggleButton(iconName, callback) {
        const icon = new St.Icon({icon_name: iconName, icon_size: 18});
        const dot = new St.Widget({style_class: 'spotify-toggle-dot'});
        dot.opacity = 0;
        const vbox = new St.BoxLayout({
            vertical: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        vbox.add_child(icon);
        vbox.add_child(dot);
        const btn = new St.Button({
            style_class: 'spotify-ctrl-btn',
            can_focus: true,
            child: vbox,
        });
        btn.connect('clicked', callback);
        return {btn, icon, dot};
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
        if (this._dragging)
            return;  // the user owns the playhead until they let go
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
        // Same cadence for the queue, but only while that panel is expanded.
        if (this._queueItem.menu.isOpen && ++this._queueSyncCount >= 5) {
            this._queueSyncCount = 0;
            this._loadQueue();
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
            if (this._destroyed)
                return;
            if (!this._client.isConfigured()) {
                this._renderLoggedOut();
                return;
            }
            const playback = await this._client.getPlayback();
            if (this._destroyed)
                return;
            this._applyPlayback(playback);
        } catch (e) {
            if (this._destroyed)
                return;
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
        // Shown even with nothing currently playing, so an idle device can
        // still be woken up; unlike the volume slider, it isn't tied to a
        // specific active device's capabilities.
        this._devicesItem.visible = true;
        this._queueItem.visible = true;

        if (!playback || !playback.item) {
            // Spotify often drops the active device (and so returns no item)
            // shortly after a pause, well before the user actually stopped
            // listening. Keep showing the last-known track as paused instead
            // of snapping to "Nothing playing" — only a track we never
            // loaded in the first place still falls back to that.
            this._isPlaying = false;
            this._setPlayIcon(false);
            this._setStatus('');
            this._supportsVolume = false;
            this._volumeItem.visible = false;
            if (!this._trackId) {
                this._progressMs = 0;
                this._durationMs = 0;
                this._shuffle = false;
                this._repeat = 'off';
                this._titleLabel.text = 'Nothing playing';
                this._artistLabel.text = 'Start Spotify on any device';
                this._panelLabel.text = '';
                this._updateToggleButtons();
                this._clearArt();
            }
            this._updateBar();
            return;
        }

        const item = playback.item;
        const artists = (item.artists || []).map(a => a.name).join(', ');

        this._isPlaying = !!playback.is_playing;
        this._progressMs = playback.progress_ms || 0;
        this._durationMs = item.duration_ms || 0;
        this._shuffle = !!playback.shuffle_state;
        this._repeat = playback.repeat_state || 'off';
        this._lastSyncUs = GLib.get_monotonic_time();

        const device = playback.device || null;
        this._supportsVolume = !!(device && device.supports_volume);
        this._volumeItem.visible = this._supportsVolume;
        if (this._supportsVolume && !this._volumeDragging
            && typeof device.volume_percent === 'number') {
            this._volumePercent = device.volume_percent;
            this._setVolumeSlider(this._volumePercent);
        }

        this._titleLabel.text = item.name || '';
        this._artistLabel.text = artists;
        this._setPlayIcon(this._isPlaying);
        this._updateToggleButtons();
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
        this._shuffle = false;
        this._repeat = 'off';
        this._panelLabel.text = '';
        this._panelIcon.icon_name = 'audio-headphones-symbolic';
        this._titleLabel.text = 'Not connected';
        this._artistLabel.text = 'Sign in to show your music';
        this._loginItem.visible = true;
        this._setPlayIcon(false);
        this._updateToggleButtons();
        this._setStatus('');
        this._clearArt();
        this._updateBar();
        this._supportsVolume = false;
        this._volumeItem.visible = false;
        this._devicesItem.visible = false;
        this._queueItem.visible = false;
    }

    _updatePanelLabel(title, artist) {
        const maxLen = this._settings.get_int('max-title-length');
        let text = title;
        if (this._settings.get_boolean('show-artist') && artist)
            text = `${title} - ${artist}`;
        if (text.length > maxLen)
            text = `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
        this._panelLabel.text = text;
    }

    _updateBar() {
        this._layoutBar();
        const shownMs = this._dragging
            ? this._seekFrac * this._durationMs : this._progressMs;
        this._posLabel.text = fmtTime(shownMs);
        this._durLabel.text = fmtTime(this._durationMs);
    }

    _currentFrac() {
        if (this._dragging)
            return this._seekFrac;
        return this._durationMs > 0
            ? Math.min(1, this._progressMs / this._durationMs) : 0;
    }

    // Lay out the thin track, the green fill and the handle inside the 16px
    // hit strip, using the bar's real allocated width.
    _layoutBar() {
        const w = this._bar.get_width();
        if (w <= 0)
            return;
        const frac = this._currentFrac();
        const fillW = Math.round(w * frac);
        this._barTrack.set_position(0, 6);
        this._barTrack.set_size(w, 4);
        this._barFill.set_position(0, 6);
        this._barFill.set_size(fillW, 4);
        let hx = fillW - HANDLE_SIZE / 2;
        hx = Math.max(0, Math.min(w - HANDLE_SIZE, hx));
        this._barHandle.set_position(hx, (16 - HANDLE_SIZE) / 2);
        this._barHandle.set_size(HANDLE_SIZE, HANDLE_SIZE);
    }

    _updateHandleVisibility() {
        const show = this._dragging || (this._bar.hover && this._durationMs > 0);
        this._barHandle.opacity = show ? 255 : 0;
    }

    _fracFromEvent(event) {
        const [stageX, stageY] = event.get_coords();
        const [, localX] = this._bar.transform_stage_point(stageX, stageY);
        const w = this._bar.get_width();
        if (w <= 0)
            return 0;
        return Math.max(0, Math.min(1, localX / w));
    }

    _onSeekPress(event) {
        if (event.get_button() !== 1 || this._durationMs <= 0)
            return Clutter.EVENT_PROPAGATE;
        this._dragging = true;
        this._seekFrac = this._fracFromEvent(event);
        this._seekGrab = global.stage.grab(this._bar);
        this._updateHandleVisibility();
        this._updateBar();
        return Clutter.EVENT_STOP;
    }

    _onSeekMotion(event) {
        if (!this._dragging)
            return Clutter.EVENT_PROPAGATE;
        this._seekFrac = this._fracFromEvent(event);
        this._updateBar();
        return Clutter.EVENT_STOP;
    }

    _onSeekRelease(event) {
        if (!this._dragging)
            return Clutter.EVENT_PROPAGATE;
        this._seekFrac = this._fracFromEvent(event);
        this._endSeekDrag();
        const ms = Math.round(this._seekFrac * this._durationMs);
        this._progressMs = ms;                        // optimistic
        this._lastSyncUs = GLib.get_monotonic_time();
        this._updateBar();
        this._do(() => this._client.seek(ms));
        return Clutter.EVENT_STOP;
    }

    _endSeekDrag() {
        this._dragging = false;
        if (this._seekGrab) {
            this._seekGrab.dismiss();
            this._seekGrab = null;
        }
        this._updateHandleVisibility();
    }

    _updateToggleButtons() {
        this._setToggleActive(this._shuffleBtn, this._shuffleDot, this._shuffle);
        this._repeatIcon.icon_name = this._repeat === 'track'
            ? 'media-playlist-repeat-song-symbolic'
            : 'media-playlist-repeat-symbolic';
        this._setToggleActive(this._repeatBtn, this._repeatDot, this._repeat !== 'off');
    }

    _setToggleActive(btn, dot, active) {
        if (active)
            btn.add_style_class_name('spotify-toggle-active');
        else
            btn.remove_style_class_name('spotify-toggle-active');
        dot.opacity = active ? 255 : 0;
    }

    // Move the slider thumb without re-triggering our own 'notify::value'
    // handler (which would otherwise read back as a user drag).
    _setVolumeSlider(percent) {
        this._volumeSlider.block_signal_handler(this._volumeSliderChangedId);
        this._volumeSlider.value = Math.max(0, Math.min(100, percent)) / 100;
        this._volumeSlider.unblock_signal_handler(this._volumeSliderChangedId);
        this._updateVolumeIcon(this._volumeSlider.value);
    }

    _updateVolumeIcon(frac) {
        let icon = 'audio-volume-high-symbolic';
        if (frac <= 0)
            icon = 'audio-volume-muted-symbolic';
        else if (frac < 0.3)
            icon = 'audio-volume-low-symbolic';
        else if (frac < 0.7)
            icon = 'audio-volume-medium-symbolic';
        this._volumeIcon.icon_name = icon;
    }

    _onVolumeDragEnd() {
        this._volumeDragging = false;
        const pct = Math.round(this._volumeSlider.value * 100);
        this._volumePercent = pct;     // optimistic
        this._do(() => this._client.volume(pct));
    }

    async _loadDevices() {
        if (this._destroyed || this._devicesLoading)
            return;
        this._devicesLoading = true;
        const menu = this._devicesItem.menu;
        menu.removeAll();
        const loading = new PopupMenu.PopupMenuItem('Loading…');
        loading.sensitive = false;
        menu.addMenuItem(loading);
        try {
            const devices = await this._client.getDevices();
            if (this._destroyed)
                return;
            menu.removeAll();
            if (devices.length === 0) {
                const none = new PopupMenu.PopupMenuItem('No devices found');
                none.sensitive = false;
                menu.addMenuItem(none);
                return;
            }
            for (const device of devices) {
                const item = new PopupMenu.PopupImageMenuItem(
                    device.name || 'Unknown device', this._deviceIconName(device.type));
                item.setOrnament(device.is_active
                    ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
                item.connect('activate', () => this._switchDevice(device));
                menu.addMenuItem(item);
            }
        } catch {
            if (this._destroyed)
                return;
            menu.removeAll();
            const err = new PopupMenu.PopupMenuItem('Could not load devices');
            err.sensitive = false;
            menu.addMenuItem(err);
        } finally {
            this._devicesLoading = false;
        }
    }

    _deviceIconName(type) {
        switch ((type || '').toLowerCase()) {
        case 'smartphone': return 'phone-symbolic';
        case 'speaker': return 'audio-speakers-symbolic';
        case 'tv': return 'tv-symbolic';
        case 'computer': return 'computer-symbolic';
        default: return 'audio-x-generic-symbolic';
        }
    }

    _switchDevice(device) {
        if (device.is_active)
            return;
        this._do(() => this._client.transferPlayback(device.id, this._isPlaying));
        // Give Spotify a moment, then reload so the checkmark moves to the
        // new active device instead of staying on the one we just left.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            if (!this._destroyed)
                this._loadDevices();
            return GLib.SOURCE_REMOVE;
        });
    }

    _trackLabel(track) {
        const artists = (track.artists || []).map(a => a.name).join(', ');
        return artists ? `${track.name} - ${artists}` : track.name;
    }

    // A plain, non-interactive row for the queue list — these tracks can't
    // be clicked (no API to jump or reorder), so they skip PopupMenuItem's
    // focus/activation machinery entirely.
    _queueRow(text) {
        return new St.Label({text, style_class: 'spotify-queue-row'});
    }

    async _loadQueue() {
        if (this._destroyed || this._queueLoading)
            return;
        this._queueLoading = true;
        // Only show the loading placeholder (and touch the DOM at all) on
        // the first load. The periodic background refresh while the panel
        // stays open compares against the last-known queue and leaves the
        // list — and the user's scroll position — alone when nothing
        // actually changed, instead of rebuilding it every few seconds.
        if (!this._queueLoadedOnce) {
            this._queueListBox.destroy_all_children();
            this._queueListBox.add_child(this._queueRow('Loading…'));
        }
        try {
            const queue = await this._client.getQueue();
            if (this._destroyed)
                return;
            const key = queue.map(t => t.id || t.uri || t.name).join('|');
            if (this._queueLoadedOnce && key === this._lastQueueKey)
                return;
            this._lastQueueKey = key;
            this._queueLoadedOnce = true;
            this._queueListBox.destroy_all_children();
            if (queue.length === 0) {
                this._queueListBox.add_child(this._queueRow('Nothing queued'));
                return;
            }
            for (const track of queue)
                this._queueListBox.add_child(this._queueRow(this._trackLabel(track)));
        } catch {
            if (this._destroyed)
                return;
            // A transient refresh failure shouldn't wipe out a list that
            // was already showing successfully.
            if (!this._queueLoadedOnce) {
                this._queueListBox.destroy_all_children();
                this._queueListBox.add_child(this._queueRow('Could not load queue'));
            }
        } finally {
            this._queueLoading = false;
        }
    }

    async _searchForQueue() {
        const q = this._queueSearchEntry.get_text().trim();
        const token = ++this._queueSearchToken;
        this._queueSearchSection.removeAll();
        if (!q)
            return;
        const searching = new PopupMenu.PopupMenuItem('Searching…');
        searching.sensitive = false;
        this._queueSearchSection.addMenuItem(searching);
        try {
            const tracks = await this._client.searchTracks(q);
            // A newer search (or destroy) may have landed while this one
            // was in flight — don't let a stale response clobber it.
            if (this._destroyed || token !== this._queueSearchToken)
                return;
            this._queueSearchSection.removeAll();
            if (tracks.length === 0) {
                const none = new PopupMenu.PopupMenuItem('No results');
                none.sensitive = false;
                this._queueSearchSection.addMenuItem(none);
                return;
            }
            for (const track of tracks) {
                const item = new PopupMenu.PopupMenuItem(this._trackLabel(track));
                item.connect('activate', () => this._addToQueue(track));
                this._queueSearchSection.addMenuItem(item);
            }
        } catch {
            if (this._destroyed || token !== this._queueSearchToken)
                return;
            this._queueSearchSection.removeAll();
            const err = new PopupMenu.PopupMenuItem('Search failed');
            err.sensitive = false;
            this._queueSearchSection.addMenuItem(err);
        }
    }

    async _addToQueue(track) {
        try {
            const res = await this._client.addToQueue(track.uri);
            if (res && res.status === 403)
                this._setStatus('Playback control requires Spotify Premium.');
            else if (res && res.status === 404)
                this._setStatus('No active device — start playback somewhere first.');
            else
                this._setStatus(`Added "${track.name}" to queue`);
        } catch (e) {
            if (String(e.message || e).includes('not-logged-in'))
                this._renderLoggedOut();
        }
        this._queueSearchEntry.set_text('');
        this._queueSearchToken++;
        this._queueSearchSection.removeAll();
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
            if (!this._destroyed)
                this._loadQueue();
            return GLib.SOURCE_REMOVE;
        });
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
        this._do(() => (next ? this._client.play() : this._client.pause()));
    }

    _toggleShuffle() {
        this._shuffle = !this._shuffle;        // optimistic
        this._updateToggleButtons();
        this._do(() => this._client.shuffle(this._shuffle));
    }

    _cycleRepeat() {
        const nextOf = {off: 'context', context: 'track', track: 'off'};
        this._repeat = nextOf[this._repeat] || 'context';   // optimistic
        this._updateToggleButtons();
        this._do(() => this._client.repeat(this._repeat));
    }

    async _do(action) {
        try {
            const res = await action();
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
            if (!this._destroyed)
                this._poll();
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        this._destroyed = true;
        if (this._seekGrab) {
            this._seekGrab.dismiss();
            this._seekGrab = null;
        }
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
        this._rightBox = Main.panel._rightBox;

        // Sit at the far left of the right-hand panel area — before the app
        // tray icons (Claude, FortiClient, …) and the system menu.
        Main.panel.addToStatusArea('spotify-statusbar', this._indicator, 0, 'right');
        this._pinLeftmost();

        // Tray icons for other apps are inserted into this same box as they
        // appear, which would push us right. Re-pin to stay leftmost.
        this._childAddedId = this._rightBox.connect('child-added',
            () => this._queuePin());
    }

    _queuePin() {
        if (this._pinIdleId)
            return;
        this._pinIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pinIdleId = 0;
            this._pinLeftmost();
            return GLib.SOURCE_REMOVE;
        });
    }

    _pinLeftmost() {
        const box = this._rightBox;
        const container = this._indicator?.container;
        if (!box || !container || container.get_parent() !== box)
            return;
        if (box.get_first_child() !== container)
            box.set_child_at_index(container, 0);
    }

    disable() {
        if (this._pinIdleId) {
            GLib.source_remove(this._pinIdleId);
            this._pinIdleId = 0;
        }
        if (this._childAddedId) {
            this._rightBox.disconnect(this._childAddedId);
            this._childAddedId = 0;
        }
        this._rightBox = null;
        this._indicator?.destroy();
        this._indicator = null;
    }
}
