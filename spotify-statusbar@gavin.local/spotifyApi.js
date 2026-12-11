// Thin Spotify Web API client. Handles token refresh and the player endpoints
// the extension needs. Runs inside the shell process.

import * as Util from './util.js';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';

export class SpotifyClient {
    constructor(settings) {
        this._settings = settings;
    }

    get _clientId() {
        return this._settings.get_string('client-id').trim();
    }

    get _refreshToken() {
        return this._settings.get_string('refresh-token');
    }

    isConfigured() {
        return !!this._clientId && !!this._refreshToken;
    }

    async _ensureToken() {
        const now = Math.floor(Date.now() / 1000);
        const expiry = this._settings.get_int64('token-expiry');
        const token = this._settings.get_string('access-token');
        if (token && now < expiry)
            return token;
        return this._refresh();
    }

    async _refresh() {
        const refreshToken = this._refreshToken;
        if (!refreshToken)
            throw new Error('not-logged-in');

        const body = Util.formEncode({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: this._clientId,
        });

        const {status, json} = await Util.http('POST', TOKEN_URL, {body});
        if (status !== 200 || !json || !json.access_token) {
            // 400/401 here means the refresh token is dead; force re-login.
            if (status === 400 || status === 401) {
                this._settings.set_string('refresh-token', '');
                this._settings.set_string('access-token', '');
                this._settings.set_int64('token-expiry', 0);
                throw new Error('not-logged-in');
            }
            throw new Error(`token refresh failed (HTTP ${status})`);
        }

        this._settings.set_string('access-token', json.access_token);
        if (json.refresh_token)
            this._settings.set_string('refresh-token', json.refresh_token);
        this._settings.set_int64('token-expiry',
            Math.floor(Date.now() / 1000) + (json.expires_in || 3600) - 30);
        return json.access_token;
    }

    async _call(method, path, {query = null, retry = true} = {}) {
        const token = await this._ensureToken();
        let url = API + path;
        if (query)
            url += `?${Util.formEncode(query)}`;

        const res = await Util.http(method, url, {
            headers: {Authorization: `Bearer ${token}`},
        });

        if (res.status === 401 && retry) {
            await this._refresh();
            return this._call(method, path, {query, retry: false});
        }
        return res;
    }

    // Returns the full player object, or null when nothing is active.
    async getPlayback() {
        const {status, json} = await this._call('GET', '/me/player');
        if (status === 204 || status === 404 || !json)
            return null;
        return json;
    }

    play() {
        return this._call('PUT', '/me/player/play');
    }

    pause() {
        return this._call('PUT', '/me/player/pause');
    }

    next() {
        return this._call('POST', '/me/player/next');
    }

    previous() {
        return this._call('POST', '/me/player/previous');
    }

    seek(positionMs) {
        return this._call('PUT', '/me/player/seek',
            {query: {position_ms: Math.max(0, Math.floor(positionMs))}});
    }
}
