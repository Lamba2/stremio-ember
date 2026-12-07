// Stremio Ember loader, injected into Stremio's web UI by server.js.
// - keeps the streaming server pointed at the proxy
// - keeps the page see-through on the player (mpv draws video behind it)
// - adds a "Plugins" tab to the main sidebar (#/addons?ember=plugins) and "Settings > Ember > App icon"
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

  // ===================================================================================
  // UI. Everything here is cloned from Stremio's own markup at runtime, so it looks exactly
  // like the current build (class names carry build hashes, so they're never hard-coded).
  //   - main sidebar: a "Plugins" tab under Addons  ->  #/addons?ember=plugins
  //     (Stremio renders its Addons page there; we hide its list and show plugin cards)
  //   - Settings: an "Ember > App icon" section    ->  #/settings/ember
  // ===================================================================================
  const PLUGINS_ROUTE = "#/addons?ember=plugins";
  const SETTINGS_ROUTE = "#/settings/ember";
  const onPlugins = () => location.hash === PLUGINS_ROUTE;
  const onSettings = () => location.hash.split("?")[0] === SETTINGS_ROUTE;

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const svgIcon = (d, cls, stroke = true) =>
    `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 512 512"><path d="${d}" style="${stroke ? "fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px" : "fill:currentcolor"}"/></svg>`;
  const PLUG = "M176 64v96M336 64v96M128 160h256v72a128 128 0 0 1-256 0v-72ZM256 360v88";
  const GEAR = "M256 176a80 80 0 1 0 0 160 80 80 0 0 0 0-160ZM416 256a160 160 0 0 0-2-24l46-36-44-76-54 22a158 158 0 0 0-42-24l-8-58h-88l-8 58a158 158 0 0 0-42 24l-54-22-44 76 46 36a160 160 0 0 0 0 48l-46 36 44 76 54-22a158 158 0 0 0 42 24l8 58h88l8-58a158 158 0 0 0 42-24l54 22 44-76-46-36a160 160 0 0 0 2-24Z";
  const LINK = "M208 352h-64a96 96 0 0 1 0-192h64M304 160h64a96 96 0 0 1 0 192h-64M163 256h186";
  const FOLDER = "M64 192v-72a40 40 0 0 1 40-40h75a40 40 0 0 1 28 12l29 28h172a40 40 0 0 1 40 40v32M64 192h384v200a40 40 0 0 1-40 40H104a40 40 0 0 1-40-40Z";
  const IMAGE = "M112 96h288a48 48 0 0 1 48 48v224a48 48 0 0 1-48 48H112a48 48 0 0 1-48-48V144a48 48 0 0 1 48-48ZM64 336l112-96 112 96 64-48 96 80M336 208a1 1 0 1 0 0-2";

  style.textContent += `
    [data-ember-page] .em-icons{display:flex;gap:.85rem;flex-wrap:wrap;margin-top:1rem}
    [data-ember-page] .em-icon{position:relative;width:6.5rem;display:flex;flex-direction:column;align-items:center;gap:.55rem;padding:.85rem .5rem;border-radius:var(--border-radius);background:var(--surface-background-color);border:2px solid transparent;cursor:pointer;font-size:.85rem;color:var(--foreground-color-primary);transition:border-color .15s}
    [data-ember-page] .em-icon img{width:3.75rem;height:3.75rem;display:block}
    [data-ember-page] .em-icon:hover{border-color:var(--surface-background-color)}
    [data-ember-page] .em-icon.on{border-color:var(--accent-color)}
    [data-ember-page] .em-icon-del{position:absolute;top:.3rem;right:.45rem;width:1.4rem;height:1.4rem;border-radius:50%;display:grid;place-items:center;font-size:1rem;line-height:1;opacity:0;background:rgba(0,0,0,.55);transition:opacity .15s}
    [data-ember-page] .em-icon:hover .em-icon-del{opacity:.85}
    [data-ember-page] .em-icon-del:hover{opacity:1;background:var(--danger-color, #dc2626)}
    [data-ember-page] .em-icon-add{opacity:.6}
    [data-ember-page] .em-icon-add:hover{opacity:1}
    [data-ember-page] .em-icon-plus{width:3.75rem;height:3.75rem;display:grid;place-items:center;font-size:2rem;border:2px dashed currentColor;border-radius:var(--border-radius);opacity:.7}
    [data-ember-page] .em-logo-img{display:block;width:100%;height:100%;object-fit:contain;padding:.75rem}
    [data-ember-page] .em-panel{flex:0 0 100%;margin-top:1.25rem;padding:1.25rem .5rem 0;border-top:1px solid var(--surface-background-color);cursor:default}
    [data-ember-page] .em-note{flex:0 0 100%;margin-top:.85rem;padding:0 .5rem;font-size:.9rem;opacity:.65}
    [data-ember-page] .em-empty{opacity:.55;padding:2rem 1.5rem}
    .em-menu{position:fixed;z-index:99990;min-width:12rem;padding:.4rem;border-radius:var(--border-radius);background:var(--modal-background-color, #15131f);box-shadow:0 12px 40px rgba(0,0,0,.55)}
    .em-menu button{display:block;width:100%;text-align:left;padding:.7rem 1rem;border:0;border-radius:calc(var(--border-radius) * .7);background:none;color:var(--foreground-color-primary);font:inherit;cursor:pointer;opacity:.8}
    .em-menu button:hover,.em-menu button.on{background:var(--surface-background-color);opacity:1}`;

  const view = { filter: "all", q: "", open: new Set() }; // UI state survives re-renders
  const FILTERS = { all: "All plugins", on: "Enabled", off: "Disabled" };

  // ---------- main sidebar: "Plugins" under "Addons" ----------
  function renderMainNav() {
    const nav = document.querySelector('[class*="vertical-nav-bar-container-"]');
    const addons = nav?.querySelector('a[href="#/addons"]');
    if (!nav || !addons) return;
    let item = nav.querySelector("[data-ember-nav]");
    if (!item) {
      item = addons.cloneNode(true);
      item.dataset.emberNav = "";
      item.classList.remove("selected");
      item.setAttribute("href", PLUGINS_ROUTE);
      item.title = "Plugins";
      const label = item.querySelector('[class*="label-"]');
      if (label) label.textContent = "Plugins";
      const icon = item.querySelector("svg");
      if (icon) { icon.setAttribute("viewBox", "0 0 512 512"); icon.innerHTML = `<path d="${PLUG}" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:36px"/>`; }
      addons.after(item);
    }
    const on = onPlugins();
    item.classList.toggle("selected", on);
    // while on Plugins, make Stremio's own (still "selected") Addons tab look like any other tab
    if (on && !addons.hasAttribute("data-ember-unselected")) {
      const plain = [...nav.querySelectorAll("a")].find((a) => !a.classList.contains("selected") && a !== item);
      if (plain) {
        addons.setAttribute("data-ember-unselected", "");
        copyLook(plain, addons);
        copyLook(plain.querySelector("svg"), addons.querySelector("svg"));
        copyLook(plain.querySelector('[class*="label-"]'), addons.querySelector('[class*="label-"]'));
      }
    } else if (!on && addons.hasAttribute("data-ember-unselected")) {
      addons.removeAttribute("data-ember-unselected");
      for (const n of [addons, addons.querySelector("svg"), addons.querySelector('[class*="label-"]')]) n?.removeAttribute("style");
    }
  }
  function copyLook(from, to) {
    if (!from || !to) return;
    const cs = getComputedStyle(from);
    for (const p of ["color", "background-color", "opacity", "fill", "font-weight"]) to.style.setProperty(p, cs.getPropertyValue(p), "important");
  }

  // ---------- Plugins page (inside Stremio's Addons page) ----------
  // class names of Stremio's addon card parts, read from a real card / its stylesheet
  function addonKit(container) {
    const card = container.querySelector('[class*="addons-list-container-"] [class*="addon-container-"]');
    if (!card) return null;
    let installClass = null, logoImgClass = null;
    for (const ss of document.styleSheets) {
      try {
        for (const r of ss.cssRules) {
          installClass ||= /\.(install-button-container-[\w-]+)/.exec(r.selectorText || "")?.[1];
          logoImgClass ||= /logo-container-[\w-]+ \.(logo-[\w-]+)/.exec(r.selectorText || "")?.[1];
        }
      } catch {}
    }
    return { card, installClass, logoImgClass };
  }

  function pluginCard(m, kit) {
    const card = kit.card.cloneNode(true);
    card.dataset.plugin = m.id;
    card.removeAttribute("tabindex");
    card.style.flexWrap = "wrap";
    card.style.cursor = "default";
    const q = (s) => card.querySelector(`[class*="${s}"]`);

    const logoBox = q("logo-container-");
    logoBox.replaceChildren();
    if (m.logo) {
      const img = el("img", kit.logoImgClass || "em-logo-img");
      img.src = `/__ember/plugins/${m.id}/${m.logo}`;
      img.alt = "";
      if (m.logoCredit) img.title = m.logoCredit;
      logoBox.append(img);
    } else {
      logoBox.innerHTML = svgIcon(PLUG);
      logoBox.firstElementChild.style.cssText = "width:100%;height:100%;padding:1rem;color:var(--foreground-color-primary)";
    }
    const set = (s, text) => { const n = q(s); if (n) { n.textContent = text; n.title = text; } };
    set("name-container-", m.name);
    set("version-container-", "v." + (m.version || "1.0.0"));
    set("types-container-", [m.css && !m.js ? "Theme" : "Plugin", m.ported && m.author ? `by ${m.author}` : "Stremio Ember", m.license].filter(Boolean).join(" · "));
    set("description-container-", m.description || "");

    // buttons: [Enable|Disable] like Install/Uninstall, then Settings / Source like "Share addon"
    const buttons = q("buttons-container-");
    const action = q("action-buttons-container-");
    const uninstallTpl = q("uninstall-button-container-");
    const shareTpl = q("share-button-container-");
    const actionBtn = uninstallTpl.cloneNode(true);
    const extra = [];
    const mkShare = (label, iconPath, onClick) => {
      const b = shareTpl.cloneNode(true);
      b.title = label;
      b.querySelector('[class*="label-"]').textContent = label;
      const ico = b.querySelector("svg");
      if (ico) { ico.setAttribute("viewBox", "0 0 512 512"); ico.innerHTML = `<path d="${iconPath}" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/>`; }
      b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); onClick(); });
      return b;
    };
    const panel = el("div", "em-panel");
    const note = el("div", "em-note");

    const sync = () => {
      const on = isOn(m.id);
      actionBtn.className = uninstallTpl.className;
      if (!on && kit.installClass) actionBtn.className = actionBtn.className.replace(/uninstall-button-container-[\w-]+/, kit.installClass);
      actionBtn.title = on ? "Disable" : "Enable";
      actionBtn.querySelector('[class*="label-"]').textContent = on ? "Disable" : "Enable";
      action.replaceChildren(actionBtn);

      extra.forEach((b) => b.remove());
      extra.length = 0;
      if (on && defs[m.id]?.settings) extra.push(mkShare(view.open.has(m.id) ? "Hide settings" : "Settings", GEAR, () => { view.open.has(m.id) ? view.open.delete(m.id) : view.open.add(m.id); sync(); }));
      if (m.source) extra.push(mkShare("Source", LINK, () => window.open(m.source, "_blank")));
      buttons.append(...extra);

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
    shareTpl.remove();
    actionBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const on = isOn(m.id);
      localStorage.setItem(KEY(m.id), on ? "off" : "on");
      on ? disable(m) : enable(m);
      if (on) view.open.delete(m.id);
      sync();
      setTimeout(sync, 400); // js plugins need a moment to load before their settings exist
      applyFilter();
    });
    card._sync = sync;
    sync();
    return card;
  }

  function applyFilter() {
    const list = document.querySelector("[data-ember-page] [data-ember-list]");
    if (!list) return;
    let shown = 0;
    for (const card of list.querySelectorAll("[data-plugin]")) {
      const m = manifests.find((x) => x.id === card.dataset.plugin);
      const text = `${m.name} ${m.description || ""} ${m.author || ""}`.toLowerCase();
      const ok = (view.filter === "all" || (view.filter === "on") === isOn(m.id)) && (!view.q || text.includes(view.q));
      card.style.display = ok ? "" : "none";
      shown += ok;
    }
    list.querySelector(".em-empty")?.remove();
    if (!shown) list.append(el("div", "em-empty", "No plugins match."));
  }

  function openMenu(anchor, items, onPick) {
    document.querySelector(".em-menu")?.remove();
    const menu = el("div", "em-menu");
    for (const [k, label, on] of items) {
      const b = el("button", on ? "on" : "", label);
      b.addEventListener("click", (e) => { e.preventDefault(); menu.remove(); onPick(k); });
      menu.append(b);
    }
    const r = anchor.getBoundingClientRect();
    Object.assign(menu.style, { left: r.left + "px", top: r.bottom + 6 + "px", minWidth: r.width + "px" });
    document.body.append(menu);
    setTimeout(() => addEventListener("click", function close(ev) { if (!menu.contains(ev.target)) { menu.remove(); removeEventListener("click", close); } }), 0);
  }

  // Stremio's top bar (filters, "Add addon", search) cloned and rewired for plugins
  function topBar(stockBar) {
    const bar = stockBar.cloneNode(true);
    const selects = bar.querySelectorAll('[class*="multiselect-menu-"]');
    selects.forEach((s, i) => i > 0 && s.remove());
    const filterBtn = selects[0]?.querySelector('[role="button"]');
    if (filterBtn) {
      const text = filterBtn.querySelector('[class*="text-"]');
      if (text) text.textContent = FILTERS[view.filter];
      filterBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openMenu(filterBtn, Object.entries(FILTERS).map(([k, l]) => [k, l, k === view.filter]), (k) => {
          view.filter = k;
          if (text) text.textContent = FILTERS[k];
          applyFilter();
        });
      });
    }
    const add = bar.querySelector('[class*="add-button-container-"]');
    if (add) {
      add.title = "Open plugins folder";
      const lbl = add.querySelector('[class*="label-"]');
      if (lbl) lbl.textContent = "Plugins folder";
      const ico = add.querySelector("svg");
      if (ico) { ico.setAttribute("viewBox", "0 0 512 512"); ico.innerHTML = `<path d="${FOLDER}" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:36px"/>`; }
      add.addEventListener("click", (e) => { e.preventDefault(); Ember.api("/__ember/plugins/open-folder", {}); });
    }
    const oldInput = bar.querySelector("input");
    if (oldInput) {
      const input = oldInput.cloneNode(false);
      input.placeholder = "Search plugins";
      input.value = view.q;
      for (const ev of ["keydown", "keyup", "keypress"]) input.addEventListener(ev, (e) => e.stopPropagation()); // keep Stremio hotkeys quiet
      input.addEventListener("input", () => { view.q = input.value.trim().toLowerCase(); applyFilter(); });
      oldInput.replaceWith(input);
      input.closest("label")?.setAttribute("title", "Search plugins");
    }
    return bar;
  }

  function renderPluginsPage() {
    let ours = document.querySelector("[data-ember-page='plugins']");
    const container = document.querySelector('[class*="addons-container-"]');
    const stock = container?.querySelector('[class*="addons-content-"]:not([data-ember-page])');
    if (!onPlugins()) {
      ours?.remove();
      document.querySelectorAll('[data-ember-hidden="plugins"]').forEach((e) => e.removeAttribute("data-ember-hidden"));
      document.querySelector(".em-menu")?.remove();
      return;
    }
    if (!stock || !manifests.length) return;
    if (!stock.hasAttribute("data-ember-hidden")) stock.setAttribute("data-ember-hidden", "plugins");
    if (ours?.isConnected && ours.dataset.count === String(manifests.length)) return;
    const kit = addonKit(stock);
    const stockBar = stock.querySelector('[class*="selectable-inputs-container-"]');
    const stockList = stock.querySelector('[class*="addons-list-container-"]');
    if (!kit || !stockBar || !stockList) return; // Stremio still loading its addon list
    ours?.remove();

    const page = stock.cloneNode(false);
    page.removeAttribute("data-ember-hidden");
    page.dataset.emberPage = "plugins";
    page.dataset.count = String(manifests.length);
    const list = stockList.cloneNode(false);
    list.dataset.emberList = "";
    for (const m of manifests) list.append(pluginCard(m, kit));
    page.append(topBar(stockBar), list);
    stock.after(page);
    applyFilter();
  }

  // ---------- Settings > Ember > App icon ----------
  let selClass = null; // Stremio's hashed "selected" class for settings menu items
  function renderSettingsNav() {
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
      item.setAttribute("href", SETTINGS_ROUTE);
      item.title = "App icon";
      if (selClass) item.classList.remove(selClass);
      const l = item.querySelector('[class*="item-label-"]');
      if (l) l.textContent = "App icon";
      const s = item.querySelector("svg");
      if (s) { s.setAttribute("viewBox", "0 0 512 512"); s.innerHTML = `<path d="${IMAGE}" style="fill:none;stroke:currentcolor;stroke-linecap:round;stroke-linejoin:round;stroke-width:32px"/>`; }
      group.append(label, item);
      group0.after(group);
    }
    const on = onSettings();
    if (selClass) item.classList.toggle(selClass, on);
    for (const a of nav.querySelectorAll("a:not([data-ember-nav])")) {
      const mark = on && selClass && a.classList.contains(selClass);
      if (mark !== a.hasAttribute("data-ember-unselected")) a.toggleAttribute("data-ember-unselected", !!mark);
    }
  }

  function iconPicker() {
    const grid = el("div", "em-icons");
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
    const wrap = el("div");
    wrap.append(grid, file);
    return wrap;
  }

  function renderSettingsPage() {
    let ours = document.querySelector("[data-ember-page='settings']");
    if (!onSettings()) {
      ours?.remove();
      document.querySelectorAll('[data-ember-hidden="settings"]').forEach((e) => e.removeAttribute("data-ember-hidden"));
      return;
    }
    const pane = document.querySelector('[class*="settings-content-"] [class*="pane-"]');
    const stock = pane && [...pane.children].find((c) => !c.hasAttribute("data-ember-page"));
    if (!pane || !stock) return;
    if (!stock.hasAttribute("data-ember-hidden")) stock.setAttribute("data-ember-hidden", "settings");
    if (ours?.isConnected) return;
    const head = stock.querySelector('[class*="head-"]');
    if (!head) return;
    const page = stock.cloneNode(false);
    page.removeAttribute("data-ember-hidden");
    page.dataset.emberPage = "settings";
    const h = head.cloneNode(true);
    h.querySelector("h1, [class*='title-']").textContent = "App icon";
    const scope = h.querySelector("p");
    if (scope) scope.textContent = "Stremio Ember · shortcut, title bar and taskbar";
    page.append(h, iconPicker());
    pane.append(page);
  }

  function renderAll() {
    markPlayer();
    try { renderMainNav(); } catch (e) { report("main nav", e); }
    try { renderPluginsPage(); } catch (e) { report("plugins page", e); }
    if (location.hash.startsWith("#/settings")) {
      try { renderSettingsNav(); } catch (e) { report("settings nav", e); }
    }
    try { renderSettingsPage(); } catch (e) { report("settings page", e); }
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

  // Desktop app: (re)apply the chosen app icon now that the real window definitely exists.
  // (The launcher also tries, but Stremio can still reset its icon while it starts up.)
  if (window.chrome?.webview) setTimeout(() => Ember.api("/__ember/icon/apply", {}).catch(() => {}), 1500);

  fetch("/__ember/plugins.json").then((r) => r.json()).then((list) => {
    manifests = list;
    for (const m of manifests) if (isOn(m.id)) enable(m);
    renderAll();
  });
})();
