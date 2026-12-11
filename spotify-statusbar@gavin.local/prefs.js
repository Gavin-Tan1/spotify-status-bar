// Preferences window: Client ID entry, OAuth login, and appearance options.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';

import {ExtensionPreferences} from 'resource:///org/gnome/shell/extensions/prefs.js';

import * as OAuth from './oauth.js';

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
            statusRow.subtitle = settings.get_string('refresh-token')
                ? 'Connected ✔' : 'Not connected';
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

        loginBtn.connect('clicked', () => {
            loginBtn.sensitive = false;
            loginBtn.label = 'Waiting for browser…';
            const server = OAuth.beginLogin(settings, (ok, message) => {
                loginBtn.sensitive = true;
                loginBtn.label = 'Log in with Spotify';
                refreshStatus();
                window.add_toast(new Adw.Toast({title: message, timeout: ok ? 3 : 6}));
            });
            if (!server) {
                loginBtn.sensitive = true;
                loginBtn.label = 'Log in with Spotify';
            }
        });

        logoutBtn.connect('clicked', () => {
            settings.set_string('refresh-token', '');
            settings.set_string('access-token', '');
            settings.set_int64('token-expiry', 0);
            refreshStatus();
        });

        statusRow.add_suffix(loginBtn);
        statusRow.add_suffix(logoutBtn);
        account.add(statusRow);

        settings.connect('changed::refresh-token', refreshStatus);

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
