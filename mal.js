// MyAnimeList side of the MAL Sync plugin (runs inside the proxy, server-side).
// OAuth2 + PKCE login, token refresh, Kitsu -> MAL id mapping, list updates.
// Config and tokens live in data/mal.json on this PC only.

const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const FILE = path.join(__dirname, "data", "mal.json");
const load = () => { try { return JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { return {}; } };
const save = (cfg) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(cfg, null, 2)); };

function request(method, url, { headers = {}, form } = {}) {
  return new Promise((resolve, reject) => {
    const body = form ? new URLSearchParams(form).toString() : null;
    const h = { "user-agent": "StremioEmber", accept: "application/json", ...headers };
    if (body) { h["content-type"] = "application/x-www-form-urlencoded"; h["content-length"] = Buffer.byteLength(body); }
    const r = https.request(url, { method, headers: h }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, json, text: data });
      });
    });
    r.on("error", reject);
    r.setTimeout(15000, () => r.destroy(new Error("timeout")));
    if (body) r.write(body);
    r.end();
  });
}

const pending = new Map(); // state -> { verifier, at }

function status() {
  const cfg = load();
  return { configured: !!cfg.clientId, connected: !!cfg.token, user: cfg.user || null, clientId: cfg.clientId || "" };
}

function setConfig({ clientId, clientSecret }) {
  const cfg = load();
  if (cfg.clientId !== clientId) delete cfg.token; // new app = new login
  cfg.clientId = String(clientId || "").trim();
  cfg.clientSecret = String(clientSecret || "").trim() || undefined;
  save(cfg);
}

function loginUrl(redirectUri) {
  const cfg = load();
  if (!cfg.clientId) throw new Error("Add your MAL client ID first");
  const verifier = crypto.randomBytes(48).toString("base64url"); // 64 chars, MAL wants 43-128
  const state = crypto.randomBytes(16).toString("hex");
  pending.set(state, { verifier, at: Date.now() });
  const q = new URLSearchParams({
    response_type: "code", client_id: cfg.clientId, state, redirect_uri: redirectUri,
    code_challenge: verifier, code_challenge_method: "plain", // MAL only supports "plain"
  });
  return "https://myanimelist.net/v1/oauth2/authorize?" + q;
}

async function tokenRequest(form) {
  const cfg = load();
  const r = await request("POST", "https://myanimelist.net/v1/oauth2/token", {
    form: { client_id: cfg.clientId, ...(cfg.clientSecret ? { client_secret: cfg.clientSecret } : {}), ...form },
  });
  if (r.status !== 200 || !r.json?.access_token) throw new Error("MAL token error " + r.status + ": " + (r.json?.message || r.json?.error || r.text.slice(0, 200)));
  cfg.token = { access: r.json.access_token, refresh: r.json.refresh_token, expires: Date.now() + r.json.expires_in * 1000 };
  save(cfg);
}

async function callback({ code, state }, redirectUri) {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || Date.now() - p.at > 10 * 60 * 1000) throw new Error("Login expired or invalid, try Connect again");
  await tokenRequest({ grant_type: "authorization_code", code, code_verifier: p.verifier, redirect_uri: redirectUri });
  const me = await api("GET", "/v2/users/@me");
  const cfg = load();
  cfg.user = me?.name || null;
  save(cfg);
}

function logout() {
  const cfg = load();
  delete cfg.token;
  delete cfg.user;
  save(cfg);
}

async function api(method, p, form) {
  let cfg = load();
  if (!cfg.token) throw new Error("Not connected to MAL");
  if (Date.now() > cfg.token.expires - 60_000) {
    await tokenRequest({ grant_type: "refresh_token", refresh_token: cfg.token.refresh });
    cfg = load();
  }
  const r = await request(method, "https://api.myanimelist.net" + p, { headers: { authorization: "Bearer " + cfg.token.access }, form });
  if (r.status === 401) throw new Error("MAL login expired, reconnect in Settings");
  if (r.status >= 400) throw new Error("MAL API " + r.status + ": " + (r.json?.message || r.json?.error || ""));
  return r.json;
}

async function kitsuToMal(kitsuId) {
  const cfg = load();
  cfg.map = cfg.map || {};
  if (cfg.map[kitsuId]) return cfg.map[kitsuId];
  const r = await request("GET", `https://kitsu.app/api/edge/anime/${kitsuId}/mappings?filter[externalSite]=myanimelist/anime`, {
    headers: { accept: "application/vnd.api+json" },
  });
  const malId = r.json?.data?.[0]?.attributes?.externalId;
  if (!malId) throw new Error("No MAL entry found for Kitsu " + kitsuId);
  cfg.map[kitsuId] = Number(malId);
  save(cfg);
  return Number(malId);
}

// ---------- IMDb -> MAL (for anime coming from Cinemeta) ----------
// Uses the Fribb/anime-lists mapping (imdb_id + TVDB season -> mal_id), cached in data/ and refreshed weekly.
const LIST_URL = "https://raw.githubusercontent.com/Fribb/anime-lists/master/anime-list-full.json";
const LIST_FILE = path.join(__dirname, "data", "anime-list.json");
const WEEK = 7 * 24 * 3600 * 1000;
let imdbIndex = null;
let imdbLoading = null;

async function loadImdbIndex() {
  if (imdbIndex) return imdbIndex;
  return (imdbLoading ||= (async () => {
    let text = null;
    try { if (Date.now() - fs.statSync(LIST_FILE).mtimeMs < WEEK) text = fs.readFileSync(LIST_FILE, "utf8"); } catch {}
    if (!text) {
      const r = await request("GET", LIST_URL);
      if (r.status !== 200) throw new Error("Couldn't download the anime ID list (" + r.status + ")");
      text = r.text;
      fs.mkdirSync(path.dirname(LIST_FILE), { recursive: true });
      fs.writeFileSync(LIST_FILE, text);
    }
    const idx = new Map();
    for (const e of JSON.parse(text)) {
      if (!e.mal_id) continue;
      for (const id of [].concat(e.imdb_id || [])) {
        if (!idx.has(id)) idx.set(id, []);
        idx.get(id).push({ mal: e.mal_id, type: e.type, season: e.season?.tvdb });
      }
    }
    imdbIndex = idx;
    setTimeout(() => { imdbIndex = null; imdbLoading = null; }, WEEK).unref(); // pick up list updates
    return idx;
  })().finally(() => { if (!imdbIndex) imdbLoading = null; }));
}

// public anime info; uses your login if connected, otherwise just the Client ID
async function animeInfo(malId, fields) {
  if (load().token) return api("GET", `/v2/anime/${malId}?fields=${fields}`);
  const cfg = load();
  if (!cfg.clientId) return null;
  const r = await request("GET", `https://api.myanimelist.net/v2/anime/${malId}?fields=${fields}`, { headers: { "x-mal-client-id": cfg.clientId } });
  return r.status === 200 ? r.json : null;
}

// Turn a Stremio video id into { malId, ep }.
//   kitsu:13600:4        -> Kitsu mapping
//   tt4574736:1:2        -> IMDb show, season 1, episode 2
//   tt1234567            -> IMDb movie
async function resolve(videoId) {
  let m = /^kitsu:(\d+)(?::(\d+))?$/.exec(videoId || "");
  if (m) return { malId: await kitsuToMal(m[1]), ep: Number(m[2] || 1) };

  m = /^(tt\d+)(?::(\d+):(\d+))?$/.exec(videoId || "");
  if (!m) return null;
  const entries = (await loadImdbIndex()).get(m[1]);
  if (!entries) return null; // not an anime (or not in the list)

  if (!m[2]) { // movie
    const movie = entries.find((e) => e.type === "MOVIE") || (entries.length === 1 ? entries[0] : null);
    return movie ? { malId: movie.mal, ep: 1 } : null;
  }
  const season = Number(m[2]);
  let ep = Number(m[3]);
  const parts = entries.filter((e) => e.season === season && ["TV", "ONA"].includes(e.type));
  if (!parts.length) return null;
  if (parts.length === 1) return { malId: parts[0].mal, ep };

  // a season split into several MAL entries (e.g. "Part 2"): walk them in release order by episode count
  const info = await Promise.all(parts.map((p) => animeInfo(p.mal, "num_episodes,start_date").catch(() => null)));
  const ordered = parts.map((p, i) => ({ ...p, n: info[i]?.num_episodes || 0, start: info[i]?.start_date || "9999" }))
    .sort((a, b) => a.start.localeCompare(b.start));
  for (const p of ordered) {
    if (!p.n || ep <= p.n) return { malId: p.mal, ep };
    ep -= p.n;
  }
  return null;
}

async function scrobble(videoId) {
  const r = await resolve(videoId);
  if (!r) return { unsupported: true, reason: "Not an anime MAL knows about" };
  const { malId, ep } = r;
  const info = await api("GET", `/v2/anime/${malId}?fields=num_episodes,my_list_status`);
  const watched = info.my_list_status?.num_episodes_watched || 0;
  const total = info.num_episodes || 0;
  if (ep <= watched) return { skipped: true, title: info.title, episode: ep, watched };
  const status = total && ep >= total ? "completed" : "watching";
  await api("PATCH", `/v2/anime/${malId}/my_list_status`, { status, num_watched_episodes: String(ep) });
  return { updated: true, title: info.title, episode: ep, total, status };
}

// AniSkip: opening/ending/recap times for an episode (public API, no login needed)
const skipCache = new Map();
async function skipTimes(videoId, episodeLength) {
  const r0 = await resolve(videoId);
  if (!r0) return { unsupported: true, reason: "Not an anime AniSkip knows about" };
  const { malId, ep } = r0;
  const key = `${malId}:${ep}`;
  if (skipCache.has(key)) return skipCache.get(key);
  const types = ["op", "ed", "mixed-op", "mixed-ed", "recap"].map((t) => "types=" + t).join("&");
  const r = await request("GET", `https://api.aniskip.com/v2/skip-times/${malId}/${ep}?${types}&episodeLength=${Math.round(episodeLength || 0)}`);
  const segments = (r.json?.found ? r.json.results : []).map((s) => ({
    type: s.skipType, start: s.interval.startTime, end: s.interval.endTime,
  }));
  const out = { malId, episode: ep, segments };
  skipCache.set(key, out);
  return out;
}

// read / set one list entry directly (manual corrections)
const getEntry = (malId) => api("GET", `/v2/anime/${malId}?fields=num_episodes,my_list_status`);
const setEntry = (malId, form) => api("PATCH", `/v2/anime/${malId}/my_list_status`, form);

module.exports = { status, setConfig, loginUrl, callback, logout, scrobble, skipTimes, resolve, getEntry, setEntry };
