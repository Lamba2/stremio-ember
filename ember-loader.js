// Stremio Ember loader, injected into Stremio's web UI by server.js.
// - keeps the streaming server pointed at the proxy
// - keeps the page see-through on the player (mpv draws video behind it)
// - adds a "Plugins" tab to Settings (#/settings/plugins), one toggle per plugin (all off by default)
// Plugins live in StremioEmber/plugins/<id>/ with a manifest.json ({ id, name, description, author?, source?, license?, css?, js? }).
// JS plugins either call Ember.define(id, { start(), stop(), settings(container) }) or are plain scripts that run on load.
(() => {
  // ---- streaming server: this origin can only reach it through the proxy ----
  // Storage copied from normal Stremio points at 127.0.0.1:11470, which refuses this origin.
  // Streaming settings are per-device, so normal Stremio is unaffected.
  try {
    const profile = JSON.parse(localStorage.getItem("profile") || "null");
    if (profile && /^https?:\/\/(127\.0\.0\.1|localhost):11470\/?$/.test(profile?.settings?.streamingServerUrl || "")) {
      profile.settings.streamingServerUrl = location.origin + "/__ss/";
      localStorage.setItem("profile", JSON.stringify(profile));
    }
  } catch {}

  // old single-theme toggle -> Graphite plugin
  if (localStorage.getItem("customTheme.enabled") === "on") localStorage.setItem("ember.plugin.graphite", "on");
  localStorage.removeItem("customTheme.enabled");

  const KEY = (id) => "ember.plugin." + id;
  const isOn = (id) => localStorage.getItem(KEY(id)) === "on";
  let manifests = [];
  const defs = {}; // id -> { start, stop, settings }
  const running = new Set();

  // mpv reports time-pos/duration to the page through the shell; listen in (read-only)
  const mpv = { time: 0, duration: 0, at: 0, volume: null, mute: false, paused: false, buffering: false, seeking: false };
  window.chrome?.webview?.addEventListener("message", (ev) => {
    try {
      const msg = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
      const [name, data] = msg?.args || [];
      if (name !== "mpv-prop-change" || !data) return;
      if (data.name === "time-pos" && typeof data.data === "number") { mpv.time = data.data; mpv.at = Date.now(); }
      if (data.name === "duration" && typeof data.data === "number") mpv.duration = data.data;
      if (data.name === "volume" && typeof data.data === "number" && !ramping) mpv.volume = data.data;
      if (data.name === "mute") mpv.mute = data.data === true || data.data === "yes";
      if (data.name === "pause") mpv.paused = data.data === true || data.data === "yes";
      if (data.name === "path" && typeof data.data === "string") mpv.path = data.data;
      if (data.name === "paused-for-cache") mpv.buffering = data.data === true || data.data === "yes";
      if (data.name === "seeking") mpv.seeking = data.data === true || data.data === "yes";
    } catch {}
  });

  let ramping = false; // true while smoothSeek fades the volume (ignore those volume reports)
  let seeking = false;

  // Which episode is on screen and since when. When autoplay jumps to the next episode, the
  // player briefly still shows the previous episode's time (e.g. 23:50 / 24:00), so for the
  // first few seconds after a switch we report no time at all and forget mpv's old values.
  const session = { videoId: null, since: 0 };
  const GRACE_MS = 4000;
  setInterval(() => {
    const id = Ember.playerVideoId();
    if (id !== session.videoId) {
      session.videoId = id;
      session.since = Date.now();
      mpv.time = 0; mpv.duration = 0; mpv.at = 0;
    }
  }, 250);

  // ---- small helpers plugins can use ----
  const Ember = (window.Ember = {
    define(id, def) {
      defs[id] = def;
      if (isOn(id) && !running.has(id)) { running.add(id); try { def.start?.(); } catch (e) { console.error("[ember]", id, e); } }
      document.querySelector(`[data-ember-page] [data-plugin="${id}"]`)?._sync?.(); // show its Settings button
    },
    async api(path, body) {
      const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      return r.json();
    },
    toast(text, ms = 4000) {
      const t = document.createElement("div");
      t.textContent = text;
      Object.assign(t.style, {
        position: "fixed", right: "24px", bottom: "24px", zIndex: 99999, maxWidth: "360px",
        padding: "12px 16px", borderRadius: "10px", font: "500 14px/1.4 PlusJakartaSans, system-ui, sans-serif",
        color: "#fff", background: "rgba(20,20,22,.94)", boxShadow: "0 8px 28px rgba(0,0,0,.5)",
        border: "1px solid rgba(255,255,255,.1)", transition: "opacity .3s", pointerEvents: "none",
      });
      document.body.appendChild(t);
      setTimeout(() => (t.style.opacity = "0"), ms);
      setTimeout(() => t.remove(), ms + 400);
    },
    // current player position in seconds, read from the player's time labels (null if not on the player)
    playerTime() {
      if (!location.hash.startsWith("#/player")) return null;
      if (Ember.playerVideoId() !== session.videoId || Date.now() - session.since < GRACE_MS) return null;
      // precise values straight from mpv (desktop app), if they're fresh
      if (mpv.duration > 0 && Date.now() - mpv.at < 2000) return { current: mpv.time, duration: mpv.duration };
      const re = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/;
      const times = [];
      for (const el of document.querySelectorAll("div, span")) {
        if (el.childElementCount) continue;
        const m = re.exec(el.textContent.trim());
        if (m) times.push((+m[1] || 0) * 3600 + +m[2] * 60 + +m[3]);
        if (times.length === 2) break;
      }
      return times.length === 2 && times[1] > 0 ? { current: times[0], duration: times[1] } : null;
    },
    // { videoId, since } of the episode currently on screen
    playerSession() { return { ...session }; },
    // the stream URL mpv is playing (desktop app), e.g. http://127.0.0.1:11471/__ss//<hash>/3?...
    playerStreamUrl() { return location.hash.startsWith("#/player") ? mpv.path || null : null; },
    // jump to a position (seconds). Desktop app: tell mpv through the shell's IPC; browser: the <video> element.
    seek(seconds) {
      const s = Math.max(0, Number(seconds) || 0);
      if (window.chrome?.webview) {
        window.chrome.webview.postMessage(JSON.stringify({ id: Date.now(), args: ["mpv-set-prop", ["time-pos", s]] }));
        return true;
      }
      const v = document.querySelector("video");
      if (v) { v.currentTime = s; return true; }
      return false;
    },
    // set player volume (0-100) without touching Stremio's saved volume setting
    setVolume(v) {
      if (window.chrome?.webview) window.chrome.webview.postMessage(JSON.stringify({ id: Date.now(), args: ["mpv-set-prop", ["volume", v]] }));
      else { const el = document.querySelector("video"); if (el) el.volume = Math.max(0, Math.min(1, v / 100)); }
    },
    // seek with a short fade to black + audio fade, instead of a hard cut
    async smoothSeek(target, { fadeOut = 350, fadeIn = 500 } = {}) {
      if (seeking) return;
      seeking = true;
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const startVol = window.chrome?.webview ? mpv.volume : (document.querySelector("video")?.volume ?? 1) * 100;
      const fadeAudio = typeof startVol === "number" && startVol > 0 && !mpv.mute;
      const veil = document.createElement("div");
      Object.assign(veil.style, { position: "fixed", inset: "0", background: "#000", opacity: "0", zIndex: 99997, pointerEvents: "none" });
      document.body.appendChild(veil);
      // picture (black veil) and sound move in the same steps, so they stay in sync
      const fade = async (toBlack, ms) => {
        if (fadeAudio) ramping = true;
        const steps = Math.max(1, Math.round(ms / 30));
        for (let i = 1; i <= steps; i++) {
          const k = i / steps;
          const eased = toBlack ? k * k : 1 - (1 - k) * (1 - k); // ease-in going out, ease-out coming back
          const black = toBlack ? eased : 1 - eased;
          veil.style.opacity = String(black);
          if (fadeAudio) Ember.setVolume(startVol * (1 - black));
          await sleep(ms / steps);
        }
        ramping = false;
      };
      try {
        await fade(true, fadeOut);
        Ember.seek(target);
        // Stay black until the new spot is actually playing. Torrents often haven't downloaded the
        // part we jumped to yet; fading in early shows a frozen frame. Spinner after 0.5s, give up after 15s.
        if (window.chrome?.webview) {
          const started = Date.now();
          let spinner = null;
          const playing = () =>
            !mpv.buffering && !mpv.seeking && Math.abs(mpv.time - target) < 30 &&
            (mpv.paused || (mpv.time > target + 0.25 && Date.now() - mpv.at < 600));
          await sleep(150);
          while (!playing() && Date.now() - started < 15000) {
            if (!spinner && Date.now() - started > 500) {
              spinner = document.createElement("div");
              Object.assign(spinner.style, {
                position: "absolute", left: "50%", top: "50%", width: "42px", height: "42px", margin: "-21px 0 0 -21px",
                border: "4px solid rgba(255,255,255,.2)", borderTopColor: "rgba(255,255,255,.85)", borderRadius: "50%",
              });
              spinner.animate([{ transform: "rotate(0)" }, { transform: "rotate(360deg)" }], { duration: 800, iterations: Infinity });
              veil.append(spinner);
            }
            await sleep(80);
          }
          spinner?.remove();
        }
        await sleep(80);
        await fade(false, fadeIn);
      } finally {
        ramping = false;
        if (fadeAudio) Ember.setVolume(startVol);
        veil.remove();
        seeking = false;
      }
    },
    // the video id Stremio is playing, e.g. "kitsu:13600:4" (last segment of the player route)
    playerVideoId() {
      if (!location.hash.startsWith("#/player")) return null;
      const seg = location.hash.split("?")[0].split("/").filter(Boolean);
      return seg.length >= 7 ? decodeURIComponent(seg[seg.length - 1]) : null;
    },
  });

  // ---- enabling / disabling ----
  function enable(m) {
    if (m.css && !document.getElementById("ember-css-" + m.id)) {
      const l = document.createElement("link");
      l.id = "ember-css-" + m.id;
      l.rel = "stylesheet";
      l.href = `/__ember/plugins/${m.id}/${m.css}`;
      document.head.appendChild(l);
    }
    if (m.js) {
      if (defs[m.id]) { if (!running.has(m.id)) { running.add(m.id); defs[m.id].start?.(); } }
      else if (!document.getElementById("ember-js-" + m.id)) {
        const s = document.createElement("script");
        s.id = "ember-js-" + m.id;
        s.src = `/__ember/plugins/${m.id}/${m.js}`;
        document.head.appendChild(s);
      }
    }
  }
  function disable(m) {
    document.getElementById("ember-css-" + m.id)?.remove();
    if (running.has(m.id)) { running.delete(m.id); try { defs[m.id]?.stop?.(); } catch {} }
  }
  // plain scripts (ported plugins without stop()) can't be unloaded live
  const needsReload = (m) => m.js && !defs[m.id]?.stop && !!document.getElementById("ember-js-" + m.id);

  // live reload of plugin CSS while editing
  new EventSource("/__ember/events").onmessage = (e) => {
    const file = JSON.parse(e.data);
    const id = file.split("/")[0];
    const l = document.getElementById("ember-css-" + id);
    if (l) l.href = l.href.split("?")[0] + "?" + Date.now();
  };

  // ---- player: keep the page see-through so mpv's video shows ----
  const markPlayer = () => {
    const html = document.documentElement;
    const on = location.hash.startsWith("#/player");
    if (on !== html.hasAttribute("data-ember-player")) html.toggleAttribute("data-ember-player", on);
  };

  const style = document.createElement("style");
  style.textContent = `
    html[data-ember-player], html[data-ember-player] body { background: transparent !important; }
    [data-ember-hidden] { display: none !important; }
    [data-ember-unselected] { background: transparent !important; opacity: .4 !important; font-weight: 500 !important; }
    [data-ember-unselected] * { font-weight: 500 !important; }`;
  document.head.appendChild(style);

  // ---- Settings: "Plugins" tab ----
  // Everything is cloned from Stremio's own settings markup, so it matches the current build.
  // Stremio doesn't know #/settings/plugins and keeps rendering its Interface page there;
  // we hide that page and show ours in the same pane.
  const ROUTE = "#/settings/plugins";
  const onRoute = () => location.hash.split("?")[0] === ROUTE;
  const PLUG_ICON =
    '<path d="M176 64v96M336 64v96M128 160h256v72a128 128 0 0 1-256 0v-72ZM256 360v88" ' +
    'style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/>';
  let selClass = null; // Stremio's hashed "selected" class for menu items

  function renderNav() {
    const nav = document.querySelector('nav[class*="menu-"]');
    // a menu item inside a real group (logged in, the profile card at the top is also a settings link)
    const tmpl = [...(nav?.querySelectorAll('a[href^="#/settings/"]:not([data-ember-nav])') || [])]
      .find((a) => a.closest('[class*="group-"]') && a.querySelector('[class*="item-label-"]'));
    if (!nav || !tmpl) return;
    selClass ||= [...nav.querySelectorAll("a")].flatMap((a) => [...a.classList]).find((c) => /^selected-/.test(c)) || null;

    let item = nav.querySelector("[data-ember-nav]");
    if (!item) {
      const group0 = tmpl.closest('[class*="group-"]');
      const group = group0.cloneNode(false);
      const label = group0.firstElementChild.cloneNode(true);
      label.textContent = "Ember";
      item = tmpl.cloneNode(true);
      item.dataset.emberNav = "";
      item.setAttribute("href", ROUTE);
      item.title = "Plugins";
      if (selClass) item.classList.remove(selClass);
      const l = item.querySelector('[class*="item-label-"]');
      if (l) l.textContent = "Plugins";
      const svg = item.querySelector("svg");
      if (svg) { svg.setAttribute("viewBox", "0 0 512 512"); svg.innerHTML = PLUG_ICON; }
      group.append(label, item);
      group0.after(group);
    }

    const on = onRoute();
    if (selClass) item.classList.toggle(selClass, on);
    for (const a of nav.querySelectorAll("a:not([data-ember-nav])")) {
      const mark = on && selClass && a.classList.contains(selClass);
      if (mark !== a.hasAttribute("data-ember-unselected")) a.toggleAttribute("data-ember-unselected", !!mark);
    }
  }

  // ---- Plugins page: addon-style cards (sizes/colors mirror Stremio's Addons tab, via its CSS variables) ----
  const svg = (d) => `<svg viewBox="0 0 512 512"><path d="${d}" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:28px"/></svg>`;
  const LOGOS = {
    graphite: svg("M256 64a192 192 0 1 0 0 384c18 0 24-14 24-30 0-24-16-30-16-50 0-18 14-32 32-32h56c58 0 96-40 96-96 0-98-86-176-192-176ZM160 224a1 1 0 0 0 0 1M208 160a1 1 0 0 0 0 1M304 160a1 1 0 0 0 0 1M352 224a1 1 0 0 0 0 1"),
    "mal-sync": svg("M96 256a160 160 0 0 1 280-106l40 42M416 256a160 160 0 0 1-280 106l-40-42M416 112v80h-80M96 400v-80h80"),
    aniskip: svg("M96 112v288l192-144ZM288 112v288l192-144Z"),
    "poster-size": svg("M80 80h144v144H80ZM288 80h144v144H288ZM80 288h144v144H80ZM288 288h144v144H288Z"),
    "random-pick": svg("M96 96h320v320H96ZM176 176a1 1 0 0 0 0 1M336 176a1 1 0 0 0 0 1M256 256a1 1 0 0 0 0 1M176 336a1 1 0 0 0 0 1M336 336a1 1 0 0 0 0 1"),
    "library-stats": svg("M80 432h352M128 400V240M224 400V128M320 400V288M416 400V192"),
    "stream-quality-picker": svg("M96 144h192M352 144h64M96 256h64M224 256h192M96 368h256M416 368h0M320 112v64M192 224v64M384 336v64"),
  };
  const DEFAULT_LOGO = svg("M176 64v96M336 64v96M128 160h256v72a128 128 0 0 1-256 0v-72ZM256 360v88");

  style.textContent += `
    [data-ember-page] .em-h{font-size:1.05rem;font-weight:600;color:var(--foreground-color-primary);margin:1.75rem 0 .85rem}
    [data-ember-page] .em-icons{display:flex;gap:.85rem;flex-wrap:wrap}
    [data-ember-page] .em-icon{width:6.5rem;display:flex;flex-direction:column;align-items:center;gap:.55rem;padding:.85rem .5rem;border-radius:var(--border-radius);background:var(--surface-background-color);border:2px solid transparent;cursor:pointer;font-size:.85rem;color:var(--foreground-color-primary);transition:border-color .15s}
    [data-ember-page] .em-icon img{width:3.75rem;height:3.75rem;display:block}
    [data-ember-page] .em-icon:hover{border-color:var(--surface-background-color)}
    [data-ember-page] .em-icon.on{border-color:var(--accent-color)}
    [data-ember-page] .em-icon{position:relative}
    [data-ember-page] .em-icon-del{position:absolute;top:.3rem;right:.45rem;width:1.4rem;height:1.4rem;border-radius:50%;display:grid;place-items:center;font-size:1rem;line-height:1;opacity:0;background:rgba(0,0,0,.55);transition:opacity .15s}
    [data-ember-page] .em-icon:hover .em-icon-del{opacity:.85}
    [data-ember-page] .em-icon-del:hover{opacity:1;background:var(--danger-color, #dc2626)}
    [data-ember-page] .em-icon-add{opacity:.6}
    [data-ember-page] .em-icon-add:hover{opacity:1}
    [data-ember-page] .em-icon-plus{width:3.75rem;height:3.75rem;display:grid;place-items:center;font-size:2rem;border:2px dashed currentColor;border-radius:var(--border-radius);opacity:.7}
    [data-ember-page] .em-toolbar{display:flex;gap:1rem;align-items:center;margin:1.75rem 0 1.25rem;flex-wrap:wrap}
    [data-ember-page] .em-filter{display:flex;background:var(--surface-background-color);border-radius:3.5rem;padding:.3rem}
    [data-ember-page] .em-filter button{border:0;background:none;color:var(--foreground-color-primary);opacity:.55;padding:.6rem 1.15rem;border-radius:3.5rem;font:inherit;font-weight:600;cursor:pointer}
    [data-ember-page] .em-filter button.on{background:var(--overlay-background-color, rgba(255,255,255,.08));opacity:1}
    [data-ember-page] .em-search{flex:1;min-width:12rem;display:flex;align-items:center;gap:.6rem;background:var(--surface-background-color);border-radius:3.5rem;padding:0 1.25rem;height:3.1rem}
    [data-ember-page] .em-search input{flex:1;background:none;border:0;outline:0;color:var(--foreground-color-primary);font:inherit;font-size:1rem}
    [data-ember-page] .em-search svg{width:1.2rem;height:1.2rem;opacity:.5;color:var(--foreground-color-primary)}
    [data-ember-page] .em-card{display:flex;align-items:flex-start;flex-wrap:wrap;background:var(--surface-background-color);border:2px solid transparent;border-radius:var(--border-radius);padding:1.5rem;margin-bottom:1.25rem;color:var(--foreground-color-primary);transition:border-color .15s}
    [data-ember-page] .em-card:hover{border-color:var(--surface-background-color)}
    [data-ember-page] .em-logo{flex:0 0 auto;width:6.5rem;height:6.5rem;color:var(--foreground-color-primary)}
    [data-ember-page] .em-logo svg{width:100%;height:100%;padding:1.15rem;display:block}
    [data-ember-page] .em-logo img{width:100%;height:100%;padding:.5rem;display:block;object-fit:contain;border-radius:calc(var(--border-radius) * 2)}
    [data-ember-page] .em-info{flex:1 1 0;min-width:12rem;display:flex;flex-wrap:wrap;align-items:baseline;padding:0 .5rem}
    [data-ember-page] .em-name{font-size:1.6rem;padding:0 .5rem}
    [data-ember-page] .em-version{flex:1 1 auto;opacity:.6;padding:0 .5rem;margin-top:.5rem}
    [data-ember-page] .em-types{flex:0 0 100%;opacity:.4;padding:0 .5rem;margin-top:.5rem}
    [data-ember-page] .em-desc{flex:0 0 100%;padding:0 .5rem;margin-top:.5rem;line-height:1.45}
    [data-ember-page] .em-buttons{flex:0 0 auto;width:12.5rem;display:flex;flex-direction:column;gap:.85rem}
    [data-ember-page] .em-btn{display:flex;align-items:center;justify-content:center;height:3.5rem;border-radius:3.5rem;padding:0 1rem;border:0;background:none;color:var(--foreground-color-primary);font:inherit;font-weight:700;font-size:1.1rem;cursor:pointer}
    [data-ember-page] .em-btn.enable{background:var(--action-background-color)}
    [data-ember-page] .em-btn.enable:hover{background:transparent;outline:var(--focus-outline-size, 2px) solid var(--action-background-color)}
    [data-ember-page] .em-btn.disable{opacity:.3;outline:2px solid var(--foreground-color-primary)}
    [data-ember-page] .em-btn.disable:hover{opacity:1}
    [data-ember-page] .em-btn.plain{height:2.4rem;font-size:1rem;font-weight:600;opacity:.6}
    [data-ember-page] .em-btn.plain:hover{opacity:1}
    [data-ember-page] .em-panel{flex:0 0 100%;margin-top:1.25rem;padding:1.25rem .5rem 0;border-top:1px solid var(--surface-background-color)}
    [data-ember-page] .em-note{flex:0 0 100%;margin-top:.85rem;padding:0 .5rem;font-size:.9rem;opacity:.65}
    [data-ember-page] .em-empty{opacity:.55;padding:2rem .5rem}
    @media (max-width: 900px){[data-ember-page] .em-buttons{width:100%;margin-top:1rem;flex-direction:row}[data-ember-page] .em-btn{flex:1}}`;

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const view = { filter: "all", q: "", open: new Set() }; // UI state survives re-renders

  function iconPicker() {
    const wrap = el("div");
    wrap.append(el("div", "em-h", "App icon"));
    const grid = el("div", "em-icons");
    wrap.append(grid);

    // hidden file picker for "+ Custom"
    const file = el("input");
    file.type = "file";
    file.accept = "image/png,image/jpeg,image/gif,image/bmp,image/x-icon,.ico";
    file.style.display = "none";
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      file.value = "";
      if (!f) return;
      Ember.toast("Making your icon…", 2000);
      const r = await fetch(`/__ember/icon/upload?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f }).then((x) => x.json()).catch(() => ({ error: "upload failed" }));
      if (r.error) return Ember.toast("Couldn't use that image: " + r.error, 4000);
      await Ember.api("/__ember/icon", { id: r.id }); // use it right away
      Ember.toast(`App icon: ${r.name}`, 2500);
      load();
    });
    wrap.append(file);

    const load = () => Ember.api("/__ember/icons.json").then((icons) => {
      grid.replaceChildren();
      for (const ic of icons) {
        const b = el("button", "em-icon" + (ic.current ? " on" : ""));
        const img = el("img");
        img.src = `/__ember/icons/${ic.id}.png?${ic.id}`;
        img.alt = "";
        b.append(img, el("span", null, ic.name));
        b.addEventListener("click", async (e) => {
          e.preventDefault();
          grid.querySelectorAll(".em-icon").forEach((x) => x.classList.toggle("on", x === b));
          const r = await Ember.api("/__ember/icon", { id: ic.id });
          Ember.toast(r.ok ? `App icon: ${ic.name}` : "Couldn't change the icon: " + r.error, 2500);
        });
        if (ic.custom) {
          const x = el("span", "em-icon-del", "×");
          x.title = "Delete this icon";
          x.addEventListener("click", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            await Ember.api("/__ember/icon/delete", { id: ic.id });
            load();
          });
          b.append(x);
        }
        grid.append(b);
      }
      const add = el("button", "em-icon em-icon-add");
      add.append(el("div", "em-icon-plus", "+"), el("span", null, "Custom"));
      add.title = "Use your own image (PNG, JPG, GIF, BMP or ICO)";
      add.addEventListener("click", (e) => { e.preventDefault(); file.click(); });
      grid.append(add);
    });
    load();
    return wrap;
  }

  function pluginCard(m) {
    const card = el("div", "em-card");
    card.dataset.plugin = m.id;
    const logo = el("div", "em-logo");
    if (m.logo) {
      const img = el("img");
      img.src = `/__ember/plugins/${m.id}/${m.logo}`;
      img.alt = "";
      if (m.logoCredit) img.title = m.logoCredit;
      logo.append(img);
    } else {
      logo.innerHTML = LOGOS[m.id] || DEFAULT_LOGO;
    }
    const info = el("div", "em-info");
    info.append(
      el("div", "em-name", m.name),
      el("div", "em-version", "v." + (m.version || "1.0.0")),
      el("div", "em-types", [m.css && !m.js ? "Theme" : "Plugin", m.ported && m.author ? `by ${m.author}` : "Stremio Ember", m.license].filter(Boolean).join(" · ")),
      el("div", "em-desc", m.description || ""),
    );
    const buttons = el("div", "em-buttons");
    card.append(logo, info, buttons);

    const panel = el("div", "em-panel");
    const note = el("div", "em-note");

    const sync = () => {
      const on = isOn(m.id);
      buttons.replaceChildren();
      const main = el("button", "em-btn " + (on ? "disable" : "enable"), on ? "Disable" : "Enable");
      main.addEventListener("click", (e) => {
        e.preventDefault();
        localStorage.setItem(KEY(m.id), on ? "off" : "on");
        on ? disable(m) : enable(m);
        if (on) view.open.delete(m.id);
        sync();
        setTimeout(sync, 400); // js plugins need a moment to load before their settings exist
        applyFilter();
      });
      buttons.append(main);
      if (on && defs[m.id]?.settings) {
        const s = el("button", "em-btn plain", view.open.has(m.id) ? "Hide settings" : "Settings");
        s.addEventListener("click", (e) => { e.preventDefault(); view.open.has(m.id) ? view.open.delete(m.id) : view.open.add(m.id); sync(); });
        buttons.append(s);
      }
      if (m.source) {
        const src = el("button", "em-btn plain", "Source");
        src.addEventListener("click", (e) => { e.preventDefault(); window.open(m.source, "_blank"); });
        buttons.append(src);
      }

      panel.remove();
      note.remove();
      if (on && view.open.has(m.id) && defs[m.id]?.settings) {
        panel.replaceChildren();
        try { defs[m.id].settings(panel); } catch (e) { report("settings " + m.id, e); }
        card.append(panel);
      } else if (!on && needsReload(m)) {
        note.textContent = "Disabled. Restart Stremio Ember to fully unload it.";
        card.append(note);
      }
    };
    card._sync = sync;
    sync();
    return card;
  }

  function applyFilter() {
    const list = document.querySelector("[data-ember-page] .em-list");
    if (!list) return;
    let shown = 0;
    for (const card of list.querySelectorAll(".em-card")) {
      const m = manifests.find((x) => x.id === card.dataset.plugin);
      const text = `${m.name} ${m.description || ""} ${m.author || ""}`.toLowerCase();
      const ok = (view.filter === "all" || (view.filter === "on") === isOn(m.id)) && (!view.q || text.includes(view.q));
      card.style.display = ok ? "" : "none";
      shown += ok;
    }
    list.querySelector(".em-empty")?.remove();
    if (!shown) list.append(el("div", "em-empty", "No plugins match."));
  }

  function toolbar() {
    const bar = el("div", "em-toolbar");
    const seg = el("div", "em-filter");
    for (const [k, label] of [["all", "All"], ["on", "Enabled"], ["off", "Disabled"]]) {
      const b = el("button", view.filter === k ? "on" : "", label);
      b.addEventListener("click", (e) => { e.preventDefault(); view.filter = k; seg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b)); applyFilter(); });
      seg.append(b);
    }
    const search = el("label", "em-search");
    search.innerHTML = svg("M224 96a128 128 0 1 0 0 256 128 128 0 0 0 0-256ZM320 320l96 96");
    const input = el("input");
    input.placeholder = "Search plugins";
    input.value = view.q;
    for (const ev of ["keydown", "keyup", "keypress"]) input.addEventListener(ev, (e) => e.stopPropagation()); // keep Stremio hotkeys quiet
    input.addEventListener("input", () => { view.q = input.value.trim().toLowerCase(); applyFilter(); });
    search.append(input);
    bar.append(seg, search);
    return bar;
  }

  function renderPage() {
    let ours = document.querySelector("[data-ember-page]");
    if (!onRoute()) {
      ours?.remove();
      document.querySelectorAll("[data-ember-hidden]").forEach((e) => e.removeAttribute("data-ember-hidden"));
      return;
    }
    const pane = document.querySelector('[class*="settings-content-"] [class*="pane-"]');
    const stock = pane && [...pane.children].find((c) => !c.hasAttribute("data-ember-page"));
    if (!pane || !stock) return;
    if (!stock.hasAttribute("data-ember-hidden")) stock.setAttribute("data-ember-hidden", "");
    if (ours && ours.parentElement === pane && ours.dataset.count === String(manifests.length)) return;

    const head = stock.querySelector('[class*="head-"]');
    if (!head || !manifests.length) return;
    ours?.remove();

    const page = stock.cloneNode(false);
    page.removeAttribute("data-ember-hidden");
    page.dataset.emberPage = "";
    page.dataset.count = String(manifests.length);
    const h = head.cloneNode(true);
    h.querySelector("h1, [class*='title-']").textContent = "Plugins";
    const scope = h.querySelector("p");
    if (scope) scope.textContent = "Stremio Ember · saved on this device";
    const list = el("div", "em-list");
    for (const m of manifests) list.append(pluginCard(m));
    page.append(h, iconPicker(), el("div", "em-h", "Plugins"), toolbar(), list);
    pane.append(page);
    applyFilter();
  }

  function renderAll() {
    markPlayer();
    if (!location.hash.startsWith("#/settings")) return;
    try { renderNav(); } catch (e) { report("nav", e); }
    try { renderPage(); } catch (e) { report("page", e); }
  }
  // one line per distinct failure into error.log, so problems in the desktop app are visible
  const reported = new Set();
  function report(where, e) {
    const msg = `${where}: ${e?.message || e}`;
    if (reported.has(msg)) return;
    reported.add(msg);
    navigator.sendBeacon("/__ember/log", msg);
  }

  addEventListener("hashchange", renderAll);
  new MutationObserver(renderAll).observe(document.documentElement, { childList: true, subtree: true });
  // Stremio's router can switch sections without a hashchange event or DOM change, so also watch the URL
  let lastHash = location.hash;
  setInterval(() => { if (location.hash !== lastHash) { lastHash = location.hash; renderAll(); } }, 200);
  renderAll();

  fetch("/__ember/plugins.json").then((r) => r.json()).then((list) => {
    manifests = list;
    for (const m of manifests) if (isOn(m.id)) enable(m);
    renderAll();
  });
})();
