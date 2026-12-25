/* Shared by the phone app and Pro (contract: docs/b-006/spec.md). WebCrypto only: window.SyncCore, or require() in node.
   Errors here never include a secret, a token or any expense content. */
(function (root) {
  'use strict';

  var enc = new TextEncoder();
  var dec = new TextDecoder('utf-8', { fatal: true });
  var BLOCK = 1024, MAX_DATA = 8000;

  function wc() { return root.crypto || globalThis.crypto; }
  function subtle() { return wc().subtle; }
  function fail(what) { throw new Error('sync: ' + what); }

  function toB64u(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // Strict: exactly one spelling per value, so nothing can be altered without being noticed.
  function fromB64u(s) {
    if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) fail('encoding');
    var b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    if (toB64u(out) !== s) fail('encoding');
    return out;
  }
  function isSecret(s) {
    if (typeof s !== 'string' || s.length !== 43) return false;
    try { return fromB64u(s).length === 32; } catch (e) { return false; }
  }

  function newSecret() { return toB64u(wc().getRandomValues(new Uint8Array(32))); }

  async function derive(secret, info) {
    if (!isSecret(secret)) fail('secret');
    var base = await subtle().importKey('raw', fromB64u(secret), 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle().deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(info) }, base, 256));
  }

  async function phoneKeys(P) {
    var r = await Promise.all([derive(P, 'fm-sync/1 write'), derive(P, 'fm-sync/1 enc'), derive(P, 'fm-sync/1 id')]);
    return {
      writeToken: toB64u(r[0]),
      encKey: await subtle().importKey('raw', r[1], 'AES-GCM', false, ['encrypt', 'decrypt']),
      idKey: await subtle().importKey('raw', r[2], { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    };
  }
  async function readToken(R) { return toB64u(await derive(R, 'fm-sync/1 read')); }

  async function tokenHash(token) {
    var h = new Uint8Array(await subtle().digest('SHA-256', enc.encode(token)));
    return Array.from(h, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }

  function isOrigin(o) {
    if (typeof o !== 'string' || o.length > 200) return false;
    var u;
    try { u = new URL(o); } catch (e) { return false; }
    if (u.origin !== o) return false;                       // no path, no user, no default port, no odd spelling
    return u.protocol === 'https:' || /^http:\/\/localhost:\d{1,5}$/.test(o);
  }

  /* CRC-32: catches a code that was cut or mistyped. Not a security measure. */
  function check(s) {
    var bytes = enc.encode(s), c = -1;
    for (var i = 0; i < bytes.length; i++) {
      c ^= bytes[i];
      for (var k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xEDB88320 : 0);
    }
    return ('0000000' + (~c >>> 0).toString(16)).slice(-8);
  }

  function makeCode(P, origin) {
    if (!isSecret(P)) fail('secret');
    if (!isOrigin(origin)) fail('address');
    var body = 'FM1.' + P + '.' + toB64u(enc.encode(origin));
    return body + '.' + check(body);
  }

  function parseCode(text) {
    if (typeof text !== 'string' || text.length > 2000) return null;
    // Chat apps like to add invisible direction marks around copied text.
    var t = text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim();
    var m = /^(?:https?:\/\/[^\s#]+#pair=)?(FM1\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]+))\.([0-9a-f]{8})$/.exec(t);
    if (!m || check(m[1]) !== m[4] || !isSecret(m[2])) return null;
    var origin;
    try { origin = dec.decode(fromB64u(m[3])); } catch (e) { return null; }
    return isOrigin(origin) ? { secret: m[2], origin: origin } : null;
  }

  async function itemId(keys, rowId) {
    return toB64u(new Uint8Array(await subtle().sign('HMAC', keys.idKey, enc.encode(rowId))));
  }
  function aad(id, v) { return enc.encode('fm-sync/1|' + id + '|' + v); }
  function isStamp(v) { return Number.isSafeInteger(v) && v > 0; }

  async function seal(keys, x) {
    var row = x.row;
    if (!row || typeof row.id !== 'string' || !row.id || !isStamp(row.updatedAt)) fail('row');
    var id = await itemId(keys, row.id), v = row.updatedAt;
    var json = enc.encode(JSON.stringify({ row: row, cat: x.cat || null }));
    var plain = new Uint8Array(Math.ceil(json.length / BLOCK) * BLOCK).fill(32);
    plain.set(json);
    var iv = wc().getRandomValues(new Uint8Array(12));
    var ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: iv, additionalData: aad(id, v) }, keys.encKey, plain));
    var all = new Uint8Array(12 + ct.length);
    all.set(iv); all.set(ct, 12);
    var data = toB64u(all);
    if (data.length > MAX_DATA) fail('too long');
    return { id: id, v: v, data: data };
  }

  async function open(keys, item) {
    if (!item || typeof item.id !== 'string' || !isStamp(item.v)) fail('item');
    var all = fromB64u(item.data);
    if (all.length < 12 + 16) fail('item');
    var plain;
    try {
      plain = await subtle().decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: aad(item.id, item.v) }, keys.encKey, all.subarray(12));
    } catch (e) { fail('cannot open'); }
    var o;
    try { o = JSON.parse(dec.decode(plain)); } catch (e) { fail('content'); }
    if (!o || !o.row || typeof o.row.id !== 'string' || o.row.updatedAt !== item.v || await itemId(keys, o.row.id) !== item.id) fail('mismatch');
    return { row: o.row, cat: o.cat || null };
  }

  var api = {
    newSecret: newSecret, phoneKeys: phoneKeys, readToken: readToken, tokenHash: tokenHash,
    makeCode: makeCode, parseCode: parseCode, seal: seal, open: open
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SyncCore = api;
})(typeof self !== 'undefined' ? self : this);
