// Preferences window: Client ID entry, OAuth login, and appearance options.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';

import * as OAuth from './oauth.js';
import * as TokenStore from './tokenStore.js';

// GNOME 46 moved this module to a capitalized resource path; older/newer
// shells may use either, so try both rather than hard-coding one.
let ExtensionPreferences;
try {
    ({ExtensionPreferences} =
        await import('resource:///org/gnome/shell/extensions/prefs.js'));
} catch {
    ({ExtensionPreferences} =
        await import('resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js'));
}

export default class SpotifyPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(640, 720);

        const page = new Adw.PreferencesPage({
            title: 'Spotify',
            icon_name: 'audio-headphones-symbolic',
        });
        window.add(page);

        // --- Account -------------------------------------------------
        const account = new Adw.PreferencesGroup({
            title: 'Spotify Account',
            description:
                'Connects with the Spotify Web API using OAuth PKCE (no client '
                + 'secret needed). Reading the current track works on any account; '
                + 'skip / pause controls require Spotify Premium.',
        });
        page.add(account);

        const clientRow = new Adw.EntryRow({title: 'Client ID'});
        clientRow.text = settings.get_string('client-id');
        clientRow.connect('changed',
            () => settings.set_string('client-id', clientRow.text.trim()));
        account.add(clientRow);

        const redirectRow = new Adw.ActionRow({
            title: 'Redirect URI',
            subtitle: OAuth.REDIRECT_URI,
        });
        const copyBtn = new Gtk.Button({
            icon_name: 'edit-copy-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Copy',
        });
        copyBtn.connect('clicked', () => {
            const display = Gdk.Display.get_default();
            if (display)
                display.get_clipboard().set(OAuth.REDIRECT_URI);
        });
        redirectRow.add_suffix(copyBtn);
        account.add(redirectRow);

        const statusRow = new Adw.ActionRow({title: 'Connection'});
        const refreshStatus = () => {
            TokenStore.loadTokens()
                .then(t => {
                    statusRow.subtitle = (t && t.refresh_token)
                        ? 'Connected ✔' : 'Not connected';
                })
                .catch(() => {
                    statusRow.subtitle = 'Not connected';
                });
        };
        refreshStatus();

        const loginBtn = new Gtk.Button({
            label: 'Log in with Spotify',
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        const logoutBtn = new Gtk.Button({
            label: 'Log out',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });

        // Fallback login link, revealed after clicking Log in — for when the
        // browser doesn't open automatically.
        const urlRow = new Adw.ActionRow({
            title: 'Login link',
            subtitle: 'Appears after you click “Log in”.',
            visible: false,
        });
        let lastAuthUrl = '';
        const copyUrlBtn = new Gtk.Button({
            icon_name: 'edit-copy-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Copy login link',
        });
        copyUrlBtn.connect('clicked', () => {
            const display = Gdk.Display.get_default();
            if (display && lastAuthUrl)
                display.get_clipboard().set(lastAuthUrl);
        });
        const openUrlBtn = new Gtk.Button({
            icon_name: 'web-browser-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Open login link',
        });
        openUrlBtn.connect('clicked', () => {
            if (lastAuthUrl)
                Gtk.show_uri(window, lastAuthUrl, Gdk.CURRENT_TIME);
        });
        urlRow.add_suffix(copyUrlBtn);
        urlRow.add_suffix(openUrlBtn);

        // The login button is useless without a Client ID — keep it disabled
        // until one is entered, and say why.
        const updateLoginSensitivity = () => {
            const hasId = clientRow.text.trim().length > 0;
            loginBtn.sensitive = hasId;
            loginBtn.tooltip_text = hasId ? '' : 'Enter your Client ID first';
        };
        clientRow.connect('changed', updateLoginSensitivity);
        updateLoginSensitivity();

        loginBtn.connect('clicked', () => {
            loginBtn.sensitive = false;
            loginBtn.label = 'Waiting for authorization…';
            const server = OAuth.beginLogin(settings, (ok, message) => {
                loginBtn.label = 'Log in with Spotify';
                updateLoginSensitivity();
                refreshStatus();
                window.add_toast(new Adw.Toast({title: message, timeout: ok ? 3 : 8}));
            }, authUrl => {
                lastAuthUrl = authUrl;
                urlRow.subtitle = 'Didn’t open automatically? Copy or open it here →';
                urlRow.visible = true;
            });
            if (!server) {
                loginBtn.label = 'Log in with Spotify';
                updateLoginSensitivity();
            }
        });

        logoutBtn.connect('clicked', () => {
            urlRow.visible = false;
            TokenStore.clearTokens()
                .catch(() => {})
                .then(() => {
                    settings.set_int64('tokens-stamp', Date.now());
                    refreshStatus();
                });
        });

        statusRow.add_suffix(loginBtn);
        statusRow.add_suffix(logoutBtn);
        account.add(statusRow);
        account.add(urlRow);

        settings.connect('changed::tokens-stamp', refreshStatus);

        // --- Appearance ----------------------------------------------
        const appearance = new Adw.PreferencesGroup({title: 'Appearance'});
        page.add(appearance);

        const showArtist = new Adw.SwitchRow({title: 'Show artist in the top bar'});
        settings.bind('show-artist', showArtist, 'active',
            Gio.SettingsBindFlags.DEFAULT);
        appearance.add(showArtist);

        const maxRow = new Adw.SpinRow({
            title: 'Max characters in the top bar',
            adjustment: new Gtk.Adjustment({lower: 6, upper: 120, step_increment: 1}),
        });
        maxRow.value = settings.get_int('max-title-length');
        maxRow.connect('notify::value',
            () => settings.set_int('max-title-length', Math.round(maxRow.value)));
        appearance.add(maxRow);

        const pollRow = new Adw.SpinRow({
            title: 'Refresh interval (seconds)',
            subtitle: 'How often to update while the dropdown is closed',
            adjustment: new Gtk.Adjustment({lower: 2, upper: 60, step_increment: 1}),
        });
        pollRow.value = settings.get_int('poll-closed');
        pollRow.connect('notify::value',
            () => settings.set_int('poll-closed', Math.round(pollRow.value)));
        appearance.add(pollRow);

        // --- Setup help ----------------------------------------------
        const help = new Adw.PreferencesGroup({
            title: 'How to set up',
            description:
                '1. Open the Spotify Developer Dashboard and create an app.\n'
                + '2. In the app settings, add the Redirect URI shown above, exactly.\n'
                + '3. Copy the app’s Client ID into the field above.\n'
                + '4. Click “Log in with Spotify” and authorize in the browser.',
        });
        page.add(help);

        const dashRow = new Adw.ActionRow({title: 'Spotify Developer Dashboard'});
        const openBtn = new Gtk.LinkButton({
            uri: 'https://developer.spotify.com/dashboard',
            label: 'Open',
            valign: Gtk.Align.CENTER,
        });
        dashRow.add_suffix(openBtn);
        help.add(dashRow);
    }
}
