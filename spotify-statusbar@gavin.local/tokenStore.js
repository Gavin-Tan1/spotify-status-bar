// Secure token storage via libsecret (GNOME Keyring / Secret Service).
// Tokens are kept encrypted in the login keyring, not in dconf.
// A single JSON blob holds {access_token, refresh_token, expiry}.

import Secret from 'gi://Secret';

const SCHEMA = new Secret.Schema(
    'org.gnome.shell.extensions.spotify-statusbar',
    Secret.SchemaFlags.NONE,
    {account: Secret.SchemaAttributeType.STRING});

const ATTRS = {account: 'spotify'};
const LABEL = 'Spotify Status Bar tokens';

export function storeTokens(tokens) {
    const secret = JSON.stringify(tokens);
    return new Promise((resolve, reject) => {
        Secret.password_store(SCHEMA, ATTRS, Secret.COLLECTION_DEFAULT, LABEL,
            secret, null, (_src, res) => {
                try {
                    resolve(Secret.password_store_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}

export function loadTokens() {
    return new Promise((resolve, reject) => {
        Secret.password_lookup(SCHEMA, ATTRS, null, (_src, res) => {
            try {
                const s = Secret.password_lookup_finish(res);
                if (!s) {
                    resolve(null);
                    return;
                }
                try {
                    resolve(JSON.parse(s));
                } catch {
                    resolve(null); // corrupt entry — treat as logged out
                }
            } catch (e) {
                reject(e);
            }
        });
    });
}

export function clearTokens() {
    return new Promise((resolve, reject) => {
        Secret.password_clear(SCHEMA, ATTRS, null, (_src, res) => {
            try {
                resolve(Secret.password_clear_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}
