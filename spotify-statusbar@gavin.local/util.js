// Shared helpers: HTTP (libsoup3), PKCE crypto, encoding, file download.
// Used by both the shell process (extension.js / spotifyApi.js) and the
// preferences process (prefs.js / oauth.js).

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

// Promisify once so we can await libsoup requests.
Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

let _session = null;
export function getSession() {
    if (!_session)
        _session = new Soup.Session();
    return _session;
}

// Perform an HTTP request. Returns {status, text, json|null}.
export async function http(method, url, {headers = {}, body = null, contentType = null} = {}) {
    const session = getSession();
    const msg = Soup.Message.new(method, url);
    if (!msg)
        throw new Error(`Invalid URL: ${url}`);

    const reqHeaders = msg.get_request_headers();
    for (const key in headers)
        reqHeaders.append(key, headers[key]);

    if (body !== null) {
        const bytes = GLib.Bytes.new(new TextEncoder().encode(body));
        msg.set_request_body_from_bytes(
            contentType || 'application/x-www-form-urlencoded', bytes);
    }

    const resBytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
    const status = msg.get_status();

    let text = '';
    if (resBytes) {
        const data = resBytes.get_data();
        if (data && data.length)
            text = new TextDecoder().decode(data);
    }

    let json = null;
    if (text) {
        try {
            json = JSON.parse(text);
        } catch {
            // non-JSON body (e.g. empty 204) — leave json null
        }
    }

    return {status, text, json};
}

// Download a URL to a local file. Returns true on success.
export async function downloadToFile(url, path) {
    const session = getSession();
    const msg = Soup.Message.new('GET', url);
    if (!msg)
        return false;

    const resBytes = await session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
    if (msg.get_status() !== 200 || !resBytes)
        return false;

    try {
        const file = Gio.File.new_for_path(path);
        file.replace_contents(
            resBytes.get_data(), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        return true;
    } catch {
        return false;
    }
}

// x-www-form-urlencoded encoder.
export function formEncode(obj) {
    return Object.entries(obj)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
}

// Cryptographically secure random bytes from /dev/urandom.
// GLib's PRNG (g_random_*) is not suitable for security tokens.
function secureRandomBytes(n) {
    const stream = Gio.File.new_for_path('/dev/urandom').read(null);
    try {
        const bytes = stream.read_bytes(n, null);
        const data = bytes.get_data();
        if (!data || data.length !== n)
            throw new Error('short read from /dev/urandom');
        return data;
    } finally {
        stream.close(null);
    }
}

// Random string from the PKCE "unreserved" character set, drawn from a CSPRNG.
// The set is exactly 64 chars, so (byte & 0x3f) maps uniformly with no bias.
const PKCE_CHARS =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
export function randomString(len) {
    const bytes = secureRandomBytes(len);
    let out = '';
    for (let i = 0; i < len; i++)
        out += PKCE_CHARS[bytes[i] & 0x3f];
    return out;
}

// base64url( SHA-256( str ) ), used for the PKCE code_challenge.
export function sha256Base64Url(str) {
    const hex = GLib.compute_checksum_for_data(
        GLib.ChecksumType.SHA256, new TextEncoder().encode(str));
    const raw = new Uint8Array(hex.length / 2);
    for (let i = 0; i < raw.length; i++)
        raw[i] = parseInt(hex.substr(i * 2, 2), 16);
    return GLib.base64_encode(raw)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}
