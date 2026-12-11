// OAuth 2.0 Authorization Code flow with PKCE (public client, no secret).
// Runs inside the preferences process. Opens the user's browser, catches the
// redirect on a loopback server, and exchanges the code for tokens.

import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

import * as Util from './util.js';
import * as TokenStore from './tokenStore.js';

export const REDIRECT_PORT = 8888;
export const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}/callback`;

const SCOPES = [
    'user-read-playback-state',
    'user-read-currently-playing',
    'user-modify-playback-state',
].join(' ');

const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function resultPage(title, body) {
    const t = escapeHtml(title);
    const b = escapeHtml(body);
    return `<!doctype html><html><head><meta charset="utf-8">`
        + `<title>${t}</title></head>`
        + `<body style="font-family:sans-serif;background:#121212;color:#fff;`
        + `display:flex;align-items:center;justify-content:center;height:100vh;margin:0">`
        + `<div style="text-align:center"><h2 style="color:#1db954">${t}</h2>`
        + `<p>${b}</p></div></body></html>`;
}

function respond(msg, title, body) {
    msg.set_status(200, null);
    msg.set_response('text/html; charset=utf-8', Soup.MemoryUse.COPY,
        new TextEncoder().encode(resultPage(title, body)));
}

// Begin the login flow. Calls onResult(ok: bool, message: string) when done.
// onAuthUrl(url), if given, is invoked with the authorization URL just before
// the browser is launched, so the caller can show a copyable fallback link.
// Returns the Soup.Server (or null if it could not start) so callers may keep
// a reference; it is torn down automatically when the flow finishes.
export function beginLogin(settings, onResult, onAuthUrl = null) {
    const clientId = settings.get_string('client-id').trim();
    if (!clientId) {
        onResult(false, 'Enter your Spotify Client ID first.');
        return null;
    }

    const verifier = Util.randomString(64);
    const challenge = Util.sha256Base64Url(verifier);
    const state = Util.randomString(24);

    const server = new Soup.Server();
    try {
        server.listen_local(REDIRECT_PORT, Soup.ServerListenOptions.IPV4_ONLY);
    } catch (e) {
        onResult(false,
            `Could not open port ${REDIRECT_PORT} (${e.message}). `
            + 'Close whatever is using it and try again.');
        return null;
    }

    let finished = false;
    const finish = (ok, message) => {
        if (finished)
            return;
        finished = true;
        try {
            server.disconnect();
        } catch {
            // ignore
        }
        onResult(ok, message);
    };

    server.add_handler('/callback', (_srv, msg) => {
        const query = msg.get_uri().get_query() || '';
        const params = {};
        for (const part of query.split('&')) {
            if (!part)
                continue;
            const idx = part.indexOf('=');
            const k = idx >= 0 ? part.slice(0, idx) : part;
            const v = idx >= 0 ? part.slice(idx + 1) : '';
            params[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
        }

        if (params.error) {
            respond(msg, 'Login cancelled', params.error);
            finish(false, `Spotify returned: ${params.error}`);
            return;
        }
        if (params.state !== state) {
            respond(msg, 'Login failed', 'State mismatch — please try again.');
            finish(false, 'State mismatch (possible CSRF). Try again.');
            return;
        }
        if (!params.code) {
            respond(msg, 'Login failed', 'No authorization code received.');
            finish(false, 'No authorization code received.');
            return;
        }

        exchangeCode(clientId, params.code, verifier, settings)
            .then(() => {
                respond(msg, 'Connected ✔',
                    'You can close this tab and return to settings.');
                finish(true, 'Connected to Spotify.');
            })
            .catch(err => {
                respond(msg, 'Login failed', err.message);
                finish(false, err.message);
            });
    });

    const authUrl = `${AUTH_URL}?` + Util.formEncode({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: REDIRECT_URI,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state,
        scope: SCOPES,
    });

    if (onAuthUrl)
        onAuthUrl(authUrl);

    try {
        Gio.AppInfo.launch_default_for_uri(authUrl, null);
    } catch (e) {
        // Not fatal: the server is still listening. The caller shows a
        // copyable link the user can paste into any browser manually.
        logError(e, 'spotify-statusbar: could not auto-open browser');
    }

    return server;
}

async function exchangeCode(clientId, code, verifier, settings) {
    const body = Util.formEncode({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: clientId,
        code_verifier: verifier,
    });

    const {status, json, text} = await Util.http('POST', TOKEN_URL, {body});
    if (status !== 200 || !json || !json.access_token)
        throw new Error(`Token exchange failed (HTTP ${status}): ${text.slice(0, 160)}`);

    await TokenStore.storeTokens({
        access_token: json.access_token,
        refresh_token: json.refresh_token || '',
        expiry: Math.floor(Date.now() / 1000) + (json.expires_in || 3600) - 30,
    });
    // Signal any running shell process to reload tokens from the keyring.
    settings.set_int64('tokens-stamp', Date.now());
}
