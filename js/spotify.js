// Spotify-koppling: inloggning (PKCE, ingen hemlig nyckel), sök och fjärrstyrning av
// Spotify-appen via Spotify Connect. Kräver Premium och ett eget Client ID.
import { matchArtist, matchTitle } from './fuzzy.js?v=4';
import { cleanTitle, spotifyId, trackKey } from './lists.js?v=4';

const AUTH = 'https://accounts.spotify.com/authorize';
const TOKEN = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative';
const LS = { cid: 'mq.clientId', tok: 'mq.tok', ver: 'mq.verifier', dev: 'mq.device', cache: 'mq.uris' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function redirectUri() {
  return location.origin + location.pathname.replace(/index\.html$/, '');
}
// Inbyggt Client ID (ingen hemlighet – PKCE-inloggning har ingen nyckel). Kan bytas i appen.
export const BUILTIN_CLIENT_ID = '0750bf36a65d417ea8bde26a6fb9b75d';
export const getClientId = () => localStorage.getItem(LS.cid) || BUILTIN_CLIENT_ID;
export const setClientId = (v) => localStorage.setItem(LS.cid, v.trim());
export const isLoggedIn = () => !!readTok();
export function logout() { localStorage.removeItem(LS.tok); }

function readTok() { try { return JSON.parse(localStorage.getItem(LS.tok)); } catch { return null; } }
function saveTok(j, old) {
  const t = { access: j.access_token, refresh: j.refresh_token || (old && old.refresh), exp: Date.now() + (j.expires_in || 3600) * 1000 };
  localStorage.setItem(LS.tok, JSON.stringify(t));
  return t;
}

function b64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function login() {
  const cid = getClientId();
  if (!cid) throw new Error('Client ID saknas');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  localStorage.setItem(LS.ver, verifier);
  const q = new URLSearchParams({
    client_id: cid, response_type: 'code', redirect_uri: redirectUri(), scope: SCOPES,
    code_challenge_method: 'S256', code_challenge: challenge,
  });
  location.assign(`${AUTH}?${q}`);
}

// Körs vid sidladdning. Returnerar 'ok', 'none' eller kastar fel.
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  const code = q.get('code'), err = q.get('error');
  if (!code && !err) return 'none';
  history.replaceState(null, '', redirectUri());
  if (err) throw new Error(err === 'access_denied' ? 'Inloggningen avbröts' : 'Spotify: ' + err);
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: redirectUri(),
    client_id: getClientId(), code_verifier: localStorage.getItem(LS.ver) || '',
  });
  const res = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Spotify-inloggning misslyckades: ' + (j.error_description || j.error || res.status));
  saveTok(j);
  localStorage.removeItem(LS.ver);
  return 'ok';
}

let refreshing = null;
async function accessToken(force) {
  let t = readTok();
  if (!t) throw new Error('Inte inloggad på Spotify');
  if (!force && t.exp - Date.now() > 60000) return t.access;
  if (!refreshing) {
    refreshing = (async () => {
      const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh, client_id: getClientId() });
      const res = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { if (res.status === 400) logout(); throw new Error('Spotify-inloggningen har gått ut – logga in igen'); }
      return saveTok(j, t).access;
    })().finally(() => { refreshing = null; });
  }
  return refreshing;
}

export async function api(method, path, { query, body } = {}, attempt = 0) {
  const tok = await accessToken(false);
  const url = API + path + (query ? '?' + new URLSearchParams(query) : '');
  const res = await fetch(url, {
    method, headers: { Authorization: 'Bearer ' + tok, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && attempt === 0) { await accessToken(true); return api(method, path, { query, body }, 1); }
  if (res.status === 429 && attempt < 2) {
    const wait = Math.min(6, +(res.headers.get('Retry-After') || 1));
    await sleep(wait * 1000 + 200);
    return api(method, path, { query, body }, attempt + 1);
  }
  if (res.status === 204 || res.status === 202) return null;
  const text = await res.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* vissa svar är inte JSON */ }
  if (!res.ok) {
    const e = new Error(explain(res.status, j));
    e.status = res.status; e.reason = j?.error?.reason;
    throw e;
  }
  return j;
}

function explain(status, j) {
  const msg = j?.error?.message || '', reason = j?.error?.reason || '';
  if (status === 404 || reason === 'NO_ACTIVE_DEVICE') return 'Spotify hittar ingen aktiv spelare. Öppna Spotify-appen, spela valfri låt en sekund och försök igen.';
  if (status === 403 && /premium/i.test(msg + reason)) return 'Spotify Premium krävs för att styra uppspelningen.';
  if (status === 403 && /not registered|allowlist|developer/i.test(msg)) return 'Det här Spotify-kontot är inte tillagt som användare i din Spotify-app (User Management i dashboarden).';
  if (status === 429) return 'Spotify säger att vi gör för många anrop just nu – vänta en liten stund.';
  return `Spotify-fel ${status}${msg ? ': ' + msg : ''}`;
}

export const me = () => api('GET', '/me');
export async function devices() {
  const j = await api('GET', '/me/player/devices');
  return (j?.devices || []).filter((d) => !d.is_restricted);
}
export const getDevice = () => localStorage.getItem(LS.dev) || '';
export const setDevice = (id) => localStorage.setItem(LS.dev, id || '');

// ---------- sök ----------
function cache() { try { return JSON.parse(localStorage.getItem(LS.cache)) || {}; } catch { return {}; } }
function cachePut(k, v) { const c = cache(); c[k] = v; try { localStorage.setItem(LS.cache, JSON.stringify(c)); } catch { /* fullt */ } }

const qclean = (s) => s.replace(/["“”]/g, '').replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();

function pick(items, t) {
  const bad = /karaoke|tribute|made famous|in the style of|cover version/i;
  const ok = (it) => it && it.uri && !bad.test(it.name + ' ' + (it.album?.name || '') + ' ' + it.artists.map((a) => a.name).join(' '));
  const artistOk = (it) => it.artists.some((a) => matchArtist(a.name, t.artist) || matchArtist(t.artist, a.name));
  const titleOk = (it) => matchTitle(t.title, cleanTitle(it.name)) || matchTitle(cleanTitle(it.name), t.title);
  const live = (it) => /\blive\b|remix/i.test(it.name) && !/\blive\b|remix/i.test(t.title);
  const c = items.filter(ok);
  return c.find((it) => artistOk(it) && titleOk(it) && !live(it)) || c.find((it) => artistOk(it) && titleOk(it)) || null;
}

// Hittar Spotify-låten för en rad i listan. Returnerar samma objekt med uri (eller null).
export async function resolve(t) {
  if (t.uri && t.artist && t.title) return t;
  if (t.uri) {
    const j = await api('GET', '/tracks/' + spotifyId(t.uri));
    return { ...t, artist: j.artists.map((a) => a.name).slice(0, 2).join(' & '), title: cleanTitle(j.name), year: t.year || +(j.album?.release_date || '').slice(0, 4) || null, ms: j.duration_ms };
  }
  const key = trackKey(t), c = cache();
  if (c[key]) return { ...t, uri: c[key] };
  if (c[key] === 0) return null;
  const first = t.artist.split(/,|&|\bfeat\b|\bft\b/i)[0].trim();
  const tries = [`track:${qclean(t.title)} artist:${qclean(first)}`, `${qclean(first)} ${qclean(t.title)}`];
  for (const q of tries) {
    const j = await api('GET', '/search', { query: { q, type: 'track', limit: 10 } });
    const hit = pick(j?.tracks?.items || [], t);
    if (hit) { cachePut(key, hit.uri); return { ...t, uri: hit.uri, ms: hit.duration_ms }; }
  }
  cachePut(key, 0);
  return null;
}

// Läser en egen (eller delad) spellista och gör om den till listrader.
export async function importPlaylist(link) {
  const id = spotifyId(link, 'playlist');
  if (!id) throw new Error('Det där ser inte ut som en Spotify-spellistelänk');
  const meta = await api('GET', '/playlists/' + id, { query: { fields: 'name,owner(display_name)' } }).catch(() => null);
  const tracks = [];
  for (let offset = 0; offset < 500; offset += 50) {
    let j;
    try { j = await api('GET', `/playlists/${id}/items`, { query: { limit: 50, offset } }); }
    catch (e) {
      if (e.status === 403 || e.status === 404) throw new Error('Spotify släpper bara igenom spellistor du själv äger eller samarbetar på. Kopiera listan till en egen spellista i Spotify och klistra in den länken.');
      throw e;
    }
    const items = j?.items || [];
    for (const it of items) {
      const tr = it.item || it.track;
      if (!tr || tr.type !== 'track' || !tr.uri || tr.is_local) continue;
      tracks.push({ artist: tr.artists.map((a) => a.name).slice(0, 2).join(' & '), title: cleanTitle(tr.name), year: +(tr.album?.release_date || '').slice(0, 4) || null, uri: tr.uri });
    }
    if (items.length < 50) break;
  }
  if (!tracks.length) throw new Error('Hittade inga låtar – Spotify visar bara innehållet i spellistor du äger eller samarbetar på.');
  const text = [`# Titel: ${meta?.name || 'Spellista'}`, ...tracks.map((t) => `${t.artist} – ${t.title}${t.year ? ` (${t.year})` : ''} | ${t.uri}`)].join('\n');
  return { title: meta?.name || 'Spellista', text, count: tracks.length };
}

// ---------- uppspelning ----------
export class SpotifyMusic {
  constructor() { this.kind = 'spotify'; }
  _q() { const d = getDevice(); return d ? { device_id: d } : undefined; }
  async play(track, posMs = 0) {
    const body = { uris: [track.uri], position_ms: posMs };
    try { await api('PUT', '/me/player/play', { query: this._q(), body }); }
    catch (e) {
      // Enheten kan ha bytt id eller somnat – försök hitta den igen en gång.
      if (e.status !== 404) throw e;
      const list = await devices();
      const d = list.find((x) => x.id === getDevice()) || list.find((x) => x.is_active) || list[0];
      if (!d) throw e;
      setDevice(d.id);
      await api('PUT', '/me/player/play', { query: this._q(), body });
    }
    // Vänta tills ljudet faktiskt har startat så att korta klipp blir rätt långa.
    for (let i = 0; i < 6; i++) {
      await sleep(250);
      const st = await api('GET', '/me/player').catch(() => null);
      if (st && st.is_playing && st.item?.uri === track.uri && st.progress_ms > posMs) break;
    }
  }
  async pause() {
    try { await api('PUT', '/me/player/pause', { query: this._q() }); }
    catch (e) { if (e.status !== 403) throw e; } // redan pausad
  }
  async resume() {
    try { await api('PUT', '/me/player/play', { query: this._q() }); }
    catch (e) { if (e.status !== 403) throw e; } // spelar redan
  }
}

let audioCtx = null;
// Anropas direkt i ett knapptryck så att mobilen tillåter ljud.
export function unlockAudio() {
  try {
    if (!audioCtx) { const C = window.AudioContext || window.webkitAudioContext; if (C) audioCtx = new C(); }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  } catch { /* inget ljud */ }
  return audioCtx;
}

// Demoläge utan Spotify: enkla pip så att man hör när "musiken" går.
export class DemoMusic {
  constructor() { this.kind = 'demo'; this.timer = null; this.i = 0; this.seed = 0; }
  _ctx() { return unlockAudio(); }
  _tick() {
    const ctx = this._ctx();
    if (!ctx) return;
    const scale = [0, 2, 4, 7, 9, 12, 14, 16];
    const n = scale[(this.i * (3 + (this.seed % 4)) + this.seed) % scale.length];
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.value = 220 * Math.pow(2, (n + (this.seed % 5)) / 12);
    g.gain.setValueAtTime(0.12, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.25);
    this.i++;
  }
  _go() { clearInterval(this.timer); this.timer = setInterval(() => this._tick(), 260); this._tick(); }
  async play(track) { this.seed = [...(track.title || 'x')].reduce((a, c) => a + c.charCodeAt(0), 0); this.i = 0; this._go(); }
  async pause() { clearInterval(this.timer); this.timer = null; }
  async resume() { if (!this.timer) this._go(); }
}
