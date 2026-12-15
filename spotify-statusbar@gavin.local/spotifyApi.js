// Thin Spotify Web API client. Handles token refresh and the player endpoints
// the extension needs. Tokens live in the login keyring (via tokenStore) and
// are cached in memory here. Runs inside the shell process.

import * as Util from './util.js';
import * as TokenStore from './tokenStore.js';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';

export class SpotifyClient {
    constructor(settings) {
        this._settings = settings;
        this._tokens = null;   // {access_token, refresh_token, expiry}
        this._loaded = false;
    }

    get _clientId() {
        return this._settings.get_string('client-id').trim();
    }

    // (Re)load tokens from the keyring into memory.
    async load() {
        try {
            this._tokens = await TokenStore.loadTokens();
        } catch {
            this._tokens = null;
        }
        this._loaded = true;
        return this._tokens;
    }

    isConfigured() {
        return !!this._clientId && !!(this._tokens && this._tokens.refresh_token);
    }

    async _ensureToken() {
        if (!this._loaded)
            await this.load();
        if (!this._tokens || !this._tokens.refresh_token)
            throw new Error('not-logged-in');

        const now = Math.floor(Date.now() / 1000);
        if (this._tokens.access_token && now < (this._tokens.expiry || 0))
            return this._tokens.access_token;
        return this._refresh();
    }

    // Concurrent callers (poll, queue load, device load, …) share one
    // in-flight refresh. Spotify rotates the refresh token on every use, so
    // two requests racing with the same stale token would otherwise have
    // the loser rejected and its tokens wiped, forcing a re-login.
    _refresh() {
        if (!this._refreshPromise) {
            this._refreshPromise = this._doRefresh()
                .finally(() => (this._refreshPromise = null));
        }
        return this._refreshPromise;
    }

    async _doRefresh() {
        const refreshToken = this._tokens && this._tokens.refresh_token;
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
                await this._clear();
                throw new Error('not-logged-in');
            }
            throw new Error(`token refresh failed (HTTP ${status})`);
        }

        this._tokens = {
            access_token: json.access_token,
            refresh_token: json.refresh_token || refreshToken,
            expiry: Math.floor(Date.now() / 1000) + (json.expires_in || 3600) - 30,
        };
        try {
            await TokenStore.storeTokens(this._tokens);
        } catch {
            // In-memory token still works for this session even if the write fails.
        }
        return this._tokens.access_token;
    }

    async _clear() {
        this._tokens = null;
        try {
            await TokenStore.clearTokens();
        } catch {
            // nothing more we can do
        }
    }

    async _call(method, path, {query = null, body = null, retry = true} = {}) {
        const token = await this._ensureToken();
        let url = API + path;
        if (query)
            url += `?${Util.formEncode(query)}`;

        const opts = {headers: {Authorization: `Bearer ${token}`}};
        if (body !== null) {
            opts.body = JSON.stringify(body);
            opts.contentType = 'application/json';
        }
        const res = await Util.http(method, url, opts);

        if (res.status === 401 && retry) {
            await this._refresh();
            return this._call(method, path, {query, body, retry: false});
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

    shuffle(state) {
        return this._call('PUT', '/me/player/shuffle',
            {query: {state: state ? 'true' : 'false'}});
    }

    volume(percent) {
        return this._call('PUT', '/me/player/volume',
            {query: {volume_percent: Math.max(0, Math.min(100, Math.round(percent)))}});
    }

    // Returns the list of available Connect devices (empty array if none).
    async getDevices() {
        const {status, json} = await this._call('GET', '/me/player/devices');
        if (status !== 200)
            throw new Error(`devices request failed (HTTP ${status})`);
        return (json && json.devices) || [];
    }

    transferPlayback(deviceId, play) {
        return this._call('PUT', '/me/player',
            {body: {device_ids: [deviceId], play: !!play}});
    }

    // state: 'off' | 'context' | 'track'
    repeat(state) {
        return this._call('PUT', '/me/player/repeat', {query: {state}});
    }

    // Returns the upcoming tracks (empty array if none or nothing playing).
    // There is no Web API endpoint to remove or reorder queued tracks.
    async getQueue() {
        const {status, json} = await this._call('GET', '/me/player/queue');
        if (status !== 200)
            throw new Error(`queue request failed (HTTP ${status})`);
        return (json && json.queue) || [];
    }

    // Full-catalog track search, not limited to the user's library.
    async searchTracks(query, limit = 8) {
        const {status, json} = await this._call('GET', '/search',
            {query: {q: query, type: 'track', limit}});
        if (status !== 200)
            throw new Error(`search request failed (HTTP ${status})`);
        return (json && json.tracks && json.tracks.items) || [];
    }

    // Appends a track to the end of the queue (the only position the API allows).
    addToQueue(uri) {
        return this._call('POST', '/me/player/queue', {query: {uri}});
    }
}
