// Stremio Ember proxy
// Serves the official web UI (https://web.stremio.com) on http://127.0.0.1:11471 and
// injects ember-loader.js, which adds a Plugins section to Settings.
// Also passes the local streaming server through under the same origin (/__ss/),
// and hosts the MAL Sync plugin's server side (/__ember/mal/*).
// Node 18+, no dependencies. Started by launch.js.

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const mal = require("./mal");

const PORT = Number(process.env.PORT) || 11471;
const UPSTREAM = "web.stremio.com";
const SELF_ORIGIN = `http://127.0.0.1:${PORT}`;
const PLUGINS = path.join(__dirname, "plugins");
const LOADER = path.join(__dirname, "ember-loader.js");
const MAL_REDIRECT = `${SELF_ORIGIN}/__ember/mal/callback`;

const SS_PREFIX = "/__ss/";
const SS_PORT = 11470;
const SS_HOST = `127.0.0.1:${SS_PORT}`;
// streaming-server endpoints the UI sometimes requests at the root instead of /__ss/
const SS_ROOT_PATHS = /^\/(subtitleSignature|subtitles\.vtt|opensubHash|hlsv2|proxy|probe|thumb|transcode|local-addon|get-https|[0-9a-f]{40}\/\d+|[0-9a-f-]{36}\/downloader)(\/|\?|$)/i;
// note: torrent paths are /<infohash>/<fileIdx>; the web UI's build folder is also 40 hex chars, so the file index is required

const INJECT = `<script src="/__ember/loader.js"></script>`;

const LOG = path.join(__dirname, "error.log");
const log = (line) => fs.appendFile(LOG, new Date().toISOString() + " " + line + "\n", () => {});
process.on("uncaughtException", (e) => log("UNCAUGHT " + (e.stack || e.message)));

// A broken connection mid-stream must never take the proxy down.
function fail(res, msg) {
  log("ERR " + msg);
  if (!res.headersSent) {
    res.writeHead(502);
    res.end(msg);
  } else {
    res.destroy();
  }
}

const json = (res, code, obj) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(obj));
};
// JSON bodies are tiny; anything over 64 KB is dropped (and the connection closed)
const MAX_JSON = 64 * 1024;
const readBody = (req) =>
  new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => {
      b += c;
      if (b.length > MAX_JSON) { req.destroy(); resolve({}); }
    });
    req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch { resolve({}); } });
  });

// Only answer requests addressed to this proxy by its loopback name. A malicious site using
// DNS rebinding (its own domain pointed at 127.0.0.1) sends its own domain as Host and is refused.
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);

// Content-Security-Policy for the Stremio page: only scripts from this proxy, the hosts Stremio
// itself loads, and (if Stremio ever adds any) its own inline scripts by hash. Injected
// <script> tags or onerror= attributes from bad data can't run.
const crypto = require("crypto");
function cspFor(html) {
  const hashes = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${crypto.createHash("sha256").update(m[1]).digest("base64")}'`);
  return [
    `script-src 'self' 'wasm-unsafe-eval' https://www.gstatic.com http://www.gstatic.com https://appleid.cdn-apple.com ${hashes.join(" ")}`.trim(),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");
}

// ---------- app icon ----------
const ICON_DIR = path.join(__dirname, "icons");
const ICONS = [
  { id: "ring", name: "Ember" },
  { id: "stripes", name: "Sunset" },
  { id: "anime", name: "Title card" },
  { id: "mecha", name: "Crimson" },
  { id: "stremio", name: "Stremio" },
];
const iconFile = (id) => path.join(ICON_DIR, id.replace(/[^a-z0-9-]/gi, "") + ".ico");
const SETTINGS = path.join(__dirname, "data", "ember.json");
const emberSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, "utf8")); } catch { return {}; } };
const saveEmberSettings = (s) => { fs.mkdirSync(path.dirname(SETTINGS), { recursive: true }); fs.writeFileSync(SETTINGS, JSON.stringify(s, null, 2)); };
function icoLargestPng(file) {
  try {
    const b = fs.readFileSync(file);
    let best = null;
    for (let i = 0; i < b.readUInt16LE(4); i++) {
      const e = 6 + 16 * i, size = b[e] || 256, data = b.subarray(b.readUInt32LE(e + 12), b.readUInt32LE(e + 12) + b.readUInt32LE(e + 8));
      if (data.readUInt32BE(0) === 0x89504e47 && (!best || size > best.size)) best = { size, data };
    }
    return best?.data || null;
  } catch { return null; }
}
const allIcons = () => [...ICONS, ...(emberSettings().customIcons || []).map((i) => ({ ...i, custom: true }))];
// sniff the image type from its first bytes (don't trust the file name)
function imageExt(b) {
  if (b.length < 8) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return ".png";
  if (b[0] === 0xff && b[1] === 0xd8) return ".jpg";
  if (b.toString("ascii", 0, 3) === "GIF") return ".gif";
  if (b.toString("ascii", 0, 2) === "BM") return ".bmp";
  if (b.readUInt32LE(0) === 0x00010000) return ".ico";
  return null;
}
const run = (cmd, args) => new Promise((resolve, reject) => {
  require("child_process").execFile(cmd, args, { windowsHide: true, timeout: 60000 }, (err, stdout, stderr) =>
    err ? reject(new Error((stderr || err.message).trim().slice(0, 300))) : resolve(stdout));
});
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".bmp": "image/bmp" };
const avatarFile = () => Object.keys(IMAGE_TYPES).map((e) => path.join(__dirname, "data", "avatar" + e)).find((f) => fs.existsSync(f)) || null;

// "http://127.0.0.1:11471/__ss//<hash>/<idx>?..." (or the 11470 form) -> "/<hash>/<idx>?..."
function toStreamingPath(u) {
  try {
    const x = new URL(u);
    if (x.hostname !== "127.0.0.1" && x.hostname !== "localhost") return null;
    let p = x.pathname;
    if (p.startsWith(SS_PREFIX)) p = "/" + p.slice(SS_PREFIX.length).replace(/^\/+/, "");
    if (!/^\/[0-9a-f]{40}\/\d+/i.test(p)) return null; // torrent streams only
    return p + x.search;
  } catch { return null; }
}
const ssRequest = (method, p, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: SS_PORT, path: p, method, headers: { host: SS_HOST, ...headers } }, resolve);
  r.on("error", reject);
  r.setTimeout(30000, () => r.destroy(new Error("timeout")));
  r.end();
});
const prefetching = new Set();
// Request a byte range and throw the data away: the streaming server downloads those torrent
// pieces (with raised priority) and keeps them in its cache, so mpv gets them instantly later.
async function prefetch(ssPath, from, to) {
  const key = `${ssPath}#${from.toFixed(3)}`;
  if (prefetching.has(key)) return;
  prefetching.add(key);
  setTimeout(() => prefetching.delete(key), 10 * 60 * 1000);
  const head = await ssRequest("HEAD", ssPath);
  head.resume();
  const size = Number(head.headers["content-length"]);
  if (!size) throw new Error("unknown file size");
  const start = Math.floor(size * from), end = Math.min(size - 1, Math.ceil(size * to));
  const res = await ssRequest("GET", ssPath, { range: `bytes=${start}-${end}`, "enginefs-prio": "10" });
  let got = 0;
  res.on("data", (c) => (got += c.length));
  await new Promise((resolve) => res.on("end", resolve).on("close", resolve).on("error", resolve));
  log(`prefetch done: ${(got / 1048576).toFixed(1)} MB at ${(from * 100).toFixed(1)}%`);
}
// updates the desktop shortcut + the open Stremio window (title bar, taskbar)
// A long-running PowerShell helper (icon-host.ps1) does the actual work: it compiles the Windows
// API bits once, so each change after that is instant instead of ~2.5s per click.
let iconHost = null;
function getIconHost() {
  if (iconHost && iconHost.exitCode === null && !iconHost.killed) return iconHost;
  iconHost = require("child_process").spawn("powershell", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "icon-host.ps1"),
  ], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  iconHost.on("error", (e) => { log("icon helper: " + e.message); iconHost = null; });
  iconHost.on("exit", () => { iconHost = null; });
  iconHost.stdout.on("data", (d) => {
    for (const line of String(d).split(/\r?\n/)) if (line && line !== "ok" && line !== "ready" && line !== "no window") log("icon helper: " + line);
  });
  iconHost.stderr.on("data", (d) => log("icon helper: " + String(d).trim().slice(0, 300)));
  return iconHost;
}
// updates the open Stremio window (title bar, taskbar) and, unless shortcut=false, the shortcuts
function applyIcon(id, shortcut = true) {
  try { getIconHost().stdin.write(`${shortcut ? 1 : 0}\t${iconFile(id)}\n`); }
  catch (e) { log("icon: " + e.message); }
}
getIconHost(); // warm it up now, so the first click is instant too

// ---------- plugins ----------
function listPlugins() {
  return fs
    .readdirSync(PLUGINS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      try { return JSON.parse(fs.readFileSync(path.join(PLUGINS, d.name, "manifest.json"), "utf8").replace(/^﻿/, "")); } // tolerate a BOM
      catch (e) { log(`plugin ${d.name}: bad manifest.json (${e.message})`); return null; }
    })
    .filter(Boolean);
}
const TYPES = { ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };

// live reload: tell open pages when a plugin file changes
const clients = new Set();
fs.watch(PLUGINS, { recursive: true }, (_, file) => {
  for (const res of clients) res.write(`data: ${JSON.stringify(String(file || "").replace(/\\/g, "/"))}\n\n`);
});

async function ember(req, res, url) {
  const p = url.pathname;
  // state-changing calls only from the Stremio Ember page itself (blocks other websites)
  if (req.method === "POST" && req.headers.origin !== SELF_ORIGIN) return json(res, 403, { error: "forbidden" });

  if (p === "/__ember/loader.js") {
    res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
    return res.end(fs.readFileSync(LOADER));
  }
  if (p === "/__ember/plugins.json") return json(res, 200, listPlugins());

  // ----- app icon -----
  if (p === "/__ember/icons.json") {
    const current = emberSettings().icon || "ring";
    return json(res, 200, allIcons().filter((i) => fs.existsSync(iconFile(i.id))).map((i) => ({ ...i, current: i.id === current })));
  }
  if (p === "/__ember/icon/upload" && req.method === "POST") {
    // raw image bytes in the body; ?name=<original file name>
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 10 * 1024 * 1024) return json(res, 413, { error: "Image is over 10 MB" }); chunks.push(c); }
    const data = Buffer.concat(chunks);
    const ext = imageExt(data);
    if (!ext) return json(res, 400, { error: "Use a PNG, JPG, GIF, BMP or ICO image" });
    const id = "custom-" + Date.now().toString(36);
    const tmp = path.join(__dirname, "data", "upload" + ext);
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    fs.writeFileSync(tmp, data);
    try {
      await run("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "make-ico.ps1"), "-In", tmp, "-Out", iconFile(id)]);
      await run(process.execPath, [path.join(__dirname, "fix-ico.js"), iconFile(id)]);
    } catch (e) {
      log("icon upload: " + e.message);
      return json(res, 500, { error: "Couldn't convert that image" });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    const name = (url.searchParams.get("name") || "Custom").replace(/\.[^.]+$/, "").replace(/[^\w .-]/g, "").slice(0, 24) || "Custom";
    const s = emberSettings();
    saveEmberSettings({ ...s, customIcons: [...(s.customIcons || []), { id, name }] });
    return json(res, 200, { id, name });
  }
  // ----- custom avatar (shown only in Stremio Ember on this PC) -----
  if (p === "/__ember/avatar" && (req.method === "GET" || req.method === "HEAD")) {
    const f = avatarFile();
    if (!f) return json(res, 404, { error: "no avatar" });
    res.writeHead(200, { "content-type": IMAGE_TYPES[path.extname(f)], "cache-control": "no-store" });
    return res.end(req.method === "HEAD" ? undefined : fs.readFileSync(f));
  }
  if (p === "/__ember/avatar/upload" && req.method === "POST") {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 10 * 1024 * 1024) return json(res, 413, { error: "Image is over 10 MB" }); chunks.push(c); }
    const data = Buffer.concat(chunks);
    const ext = imageExt(data);
    if (!ext || ext === ".ico") return json(res, 400, { error: "Use a PNG, JPG, GIF or BMP image" });
    for (const e of Object.keys(IMAGE_TYPES)) fs.rmSync(path.join(__dirname, "data", "avatar" + e), { force: true });
    fs.writeFileSync(path.join(__dirname, "data", "avatar" + ext), data);
    return json(res, 200, { ok: true, v: Date.now() });
  }
  if (p === "/__ember/avatar/delete" && req.method === "POST") {
    for (const e of Object.keys(IMAGE_TYPES)) fs.rmSync(path.join(__dirname, "data", "avatar" + e), { force: true });
    return json(res, 200, { ok: true });
  }

  // ----- prefetch: ask the streaming server to download part of a torrent ahead of time -----
  // body: { url: <stream url as mpv plays it>, from: 0..1, to: 0..1 } (fractions of the file)
  if (p === "/__ember/prefetch" && req.method === "POST") {
    const { url: streamUrl, from, to } = await readBody(req);
    const ssPath = toStreamingPath(streamUrl);
    if (!ssPath || !(from >= 0 && to > from && to <= 1)) return json(res, 400, { error: "bad request" });
    prefetch(ssPath, from, to).catch((e) => log("prefetch: " + e.message));
    return json(res, 200, { ok: true });
  }

  if (p === "/__ember/icon/delete" && req.method === "POST") {
    const { id } = await readBody(req);
    const s = emberSettings();
    if (!(s.customIcons || []).some((i) => i.id === id)) return json(res, 400, { error: "Only custom icons can be deleted" });
    s.customIcons = s.customIcons.filter((i) => i.id !== id);
    if (s.icon === id) { s.icon = "ring"; applyIcon("ring"); } // was in use: back to the default
    saveEmberSettings(s);
    fs.rmSync(iconFile(id), { force: true });
    return json(res, 200, { ok: true });
  }
  if (p.startsWith("/__ember/icons/") && p.endsWith(".png")) {
    const png = icoLargestPng(iconFile(path.basename(p, ".png")));
    if (!png) return json(res, 404, { error: "not found" });
    res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
    return res.end(png);
  }
  // the page calls this once it has loaded, so the saved icon is applied to the real window
  if (p === "/__ember/icon/apply" && req.method === "POST") {
    const id = emberSettings().icon || "ring";
    if (fs.existsSync(iconFile(id))) applyIcon(id, false);
    return json(res, 200, { ok: true });
  }
  // "Plugins folder" button: show the plugins folder in Explorer
  if (p === "/__ember/plugins/open-folder" && req.method === "POST") {
    require("child_process").spawn("explorer.exe", [PLUGINS], { detached: true, stdio: "ignore" }).unref();
    return json(res, 200, { ok: true });
  }
  if (p === "/__ember/icon" && req.method === "POST") {
    const { id } = await readBody(req);
    if (!allIcons().some((i) => i.id === id) || !fs.existsSync(iconFile(id))) return json(res, 400, { error: "unknown icon" });
    saveEmberSettings({ ...emberSettings(), icon: id });
    applyIcon(id);
    return json(res, 200, { ok: true });
  }
  if (p === "/__ember/log" && req.method === "POST") {
    let b = "";
    req.on("data", (c) => { b += c; if (b.length > 4096) req.destroy(); });
    return req.on("end", () => (log("PAGE " + b.slice(0, 500).replace(/[\r\n]+/g, " ")), res.end()));
  }
  if (p === "/__ember/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    res.write("\n");
    clients.add(res);
    return req.on("close", () => clients.delete(res));
  }
  if (p.startsWith("/__ember/plugins/")) {
    const file = path.normalize(path.join(PLUGINS, decodeURIComponent(p.slice("/__ember/plugins/".length))));
    if (!file.startsWith(PLUGINS + path.sep) || !fs.existsSync(file)) return json(res, 404, { error: "not found" });
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    return res.end(fs.readFileSync(file));
  }

  // ----- MAL Sync -----
  try {
    if (p === "/__ember/resolve") return json(res, 200, (await mal.resolve(url.searchParams.get("videoId"))) || { notFound: true });
    if (p === "/__ember/aniskip") return json(res, 200, await mal.skipTimes(url.searchParams.get("videoId"), Number(url.searchParams.get("len"))));
    if (p === "/__ember/mal/status") return json(res, 200, { ...mal.status(), redirectUri: MAL_REDIRECT });
    if (p === "/__ember/mal/config" && req.method === "POST") { mal.setConfig(await readBody(req)); return json(res, 200, mal.status()); }
    if (p === "/__ember/mal/login" && req.method === "POST") return json(res, 200, { url: mal.loginUrl(MAL_REDIRECT) });
    if (p === "/__ember/mal/logout" && req.method === "POST") { mal.logout(); return json(res, 200, mal.status()); }
    if (p === "/__ember/mal/scrobble" && req.method === "POST") return json(res, 200, await mal.scrobble((await readBody(req)).videoId));
    if (p === "/__ember/mal/callback") {
      // opened in your normal browser after you approve on myanimelist.net
      const page = (title, msg) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;background:#0c0c0d;color:#ece9e4;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2>${title}</h2><p>${msg}</p></div>`);
      };
      if (url.searchParams.get("error")) return page("MAL login cancelled", "You can close this tab.");
      try {
        await mal.callback({ code: url.searchParams.get("code"), state: url.searchParams.get("state") }, MAL_REDIRECT);
        return page("Connected to MyAnimeList", "You can close this tab and go back to Stremio Ember.");
      } catch (e) {
        log("MAL " + e.message);
        return page("MAL login failed", String(e.message).replace(/[<>&]/g, ""));
      }
    }
  } catch (e) {
    log("MAL " + e.message);
    return json(res, 200, { error: e.message });
  }
  return json(res, 404, { error: "not found" });
}

// ---------- server ----------
http
  .createServer((req, res) => {
    if (!ALLOWED_HOSTS.has(String(req.headers.host || "").toLowerCase())) {
      res.writeHead(421, { "content-type": "text/plain" });
      return res.end("Misdirected request");
    }
    const url = new URL(req.url, SELF_ORIGIN);

    if (url.pathname.startsWith("/__ember/")) return void ember(req, res, url);

    // Stremio's service worker caches index.html (stale page without the loader). Replace it with one that removes itself.
    if (url.pathname === "/service-worker.js") {
      res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" });
      return res.end(
        "self.addEventListener('install',()=>self.skipWaiting());" +
          "self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.map(c=>caches.delete(c)))).then(()=>self.registration.unregister())));"
      );
    }

    // Streaming server, same-origin. Stremio joins "<serverUrl>/" + path ("/__ss//hash"), so strip extra slashes.
    // Only requests from this UI (or with no Origin, e.g. mpv) go through; CORS headers are stripped so other sites stay blocked.
    let ssPath = null;
    if (req.url.startsWith(SS_PREFIX)) ssPath = "/" + req.url.slice(SS_PREFIX.length).replace(/^\/+/, "");
    else if (SS_ROOT_PATHS.test(req.url)) ssPath = req.url;
    if (ssPath !== null) {
      const origin = req.headers.origin;
      if (origin && origin !== SELF_ORIGIN) {
        res.writeHead(403);
        return res.end();
      }
      const ssHeaders = { ...req.headers, host: SS_HOST };
      if (origin) ssHeaders.origin = `http://${SS_HOST}`;
      delete ssHeaders.referer;
      const ss = http.request({ host: "127.0.0.1", port: SS_PORT, path: ssPath, method: req.method, headers: ssHeaders }, (ssRes) => {
        const h = { ...ssRes.headers };
        for (const k of Object.keys(h)) if (k.startsWith("access-control-")) delete h[k];
        res.writeHead(ssRes.statusCode, h);
        ssRes.pipe(res);
      });
      ss.on("error", (e) => fail(res, "streaming server error: " + e.message));
      res.on("close", () => ss.destroy());
      return req.pipe(ss);
    }

    // Everything else: the official web UI, with the loader injected into the page.
    const headers = { ...req.headers, host: UPSTREAM, "accept-encoding": "identity" };
    delete headers.origin;
    delete headers.referer;
    const up = https.request({ host: UPSTREAM, path: req.url, method: req.method, headers }, (upRes) => {
      if (!(upRes.headers["content-type"] || "").includes("text/html")) {
        res.writeHead(upRes.statusCode, upRes.headers);
        return upRes.pipe(res);
      }
      let body = "";
      upRes.setEncoding("utf8");
      upRes.on("data", (c) => (body += c));
      upRes.on("end", () => {
        body = body.replace("</head>", INJECT + "</head>");
        const h = { ...upRes.headers, "cache-control": "no-store", "content-security-policy": cspFor(body) };
        delete h["content-length"];
        res.writeHead(upRes.statusCode, h);
        res.end(body);
      });
    });
    up.on("error", (e) => fail(res, "upstream error: " + e.message));
    res.on("close", () => up.destroy());
    req.pipe(up);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`Stremio Ember proxy on ${SELF_ORIGIN}/`));
