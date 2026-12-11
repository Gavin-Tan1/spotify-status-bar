#!/usr/bin/env -S gjs -m
// Standalone Spotify login helper.
//
//   gjs -m spotify-login.js <SPOTIFY_CLIENT_ID>
//
// Stores the Client ID, runs the OAuth PKCE flow (opens your browser), and
// saves the tokens into the extension's settings — no preferences window
// required. Run this in a normal terminal in your own desktop session.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import System from 'system';

import * as OAuth from './oauth.js';

const SCHEMA_ID = 'org.gnome.shell.extensions.spotify-statusbar';

// Find the compiled schema sitting next to this script.
const selfPath = GLib.filename_from_uri(import.meta.url)[0];
const selfDir = GLib.path_get_dirname(selfPath);
const schemaDir = GLib.build_filenamev([selfDir, 'schemas']);

const source = Gio.SettingsSchemaSource.new_from_directory(
    schemaDir, Gio.SettingsSchemaSource.get_default(), false);
const schema = source.lookup(SCHEMA_ID, false);
if (!schema) {
    printerr(`Could not load the settings schema from ${schemaDir}.`);
    printerr('Run ./install.sh first.');
    System.exit(1);
}
const settings = new Gio.Settings({settings_schema: schema});

const args = (typeof ARGV !== 'undefined') ? ARGV : [];
let clientId = (args[0] || '').trim();
if (clientId)
    settings.set_string('client-id', clientId);
clientId = settings.get_string('client-id').trim();

if (!clientId) {
    printerr('Usage: gjs -m spotify-login.js <SPOTIFY_CLIENT_ID>');
    printerr('Get a Client ID at https://developer.spotify.com/dashboard');
    printerr(`(register the redirect URI ${OAuth.REDIRECT_URI})`);
    System.exit(1);
}

print(`Logging in with Client ID ${clientId.slice(0, 6)}…`);

const loop = GLib.MainLoop.new(null, false);
let exitCode = 0;

OAuth.beginLogin(
    settings,
    (ok, message) => {
        if (ok) {
            Gio.Settings.sync();
            print(`✅ ${message}`);
            print('Tokens saved. Log out and back in to see it in your top bar.');
        } else {
            exitCode = 1;
            printerr(`❌ ${message}`);
        }
        loop.quit();
    },
    authUrl => {
        print('\nAuthorize in the browser window that just opened.');
        print('If nothing opened, paste this into any browser:\n');
        print(authUrl + '\n');
    });

loop.run();
System.exit(exitCode);
