// MyAnimeList Sync: when you pass 80% of an episode, update your MAL list
// (watching + episode count, or completed on the last episode).
// The MAL login and API calls happen in the proxy (mal.js); this file is the in-app part.
(() => {
  const THRESHOLD = 0.8;
  const done = new Set(); // video ids already synced this session
  let timer = null;

  // per-episode evidence that you're actually watching it (guards against autoplay switching episodes)
  let watch = { id: null, sawBelow: false, aboveSince: 0 };

  async function tick() {
    const id = Ember.playerVideoId();
    const t = Ember.playerTime(); // null during the first seconds after an episode switch
    if (id !== watch.id) watch = { id, sawBelow: false, aboveSince: 0 };
    if (!id || !t || done.has(id)) return;

    if (t.current / t.duration < THRESHOLD) {
      watch.sawBelow = true;
      watch.aboveSince = 0;
      return;
    }
    // past 80%: count it if we saw you get here, or (resumed near the end) after a minute of playing
    watch.aboveSince ||= Date.now();
    if (!watch.sawBelow && Date.now() - watch.aboveSince < 60_000) return;
    done.add(id);
    const r = await Ember.api("/__ember/mal/scrobble", { videoId: id });
    if (r.updated) Ember.toast(`MAL: ${r.title} → ${r.status === "completed" ? "completed" : "episode " + r.episode}${r.total ? " / " + r.total : ""}`);
    else if (r.error) Ember.toast("MAL sync failed: " + r.error, 6000);
    // skipped (already counted) and unsupported ids stay quiet
  }

  // ---------- settings panel ----------
  const css = (el, s) => (Object.assign(el.style, s), el);
  const input = (placeholder, value = "") => {
    const i = css(document.createElement("input"), {
      width: "100%", padding: "0.6rem 0.8rem", borderRadius: "0.6rem", border: "1px solid rgba(255,255,255,.12)",
      background: "rgba(255,255,255,.05)", color: "inherit", font: "inherit", marginTop: "0.4rem", boxSizing: "border-box",
    });
    i.placeholder = placeholder;
    i.value = value;
    i.spellcheck = false;
    // keep Stremio's keyboard shortcuts from firing while typing
    for (const ev of ["keydown", "keyup", "keypress"]) i.addEventListener(ev, (e) => e.stopPropagation());
    return i;
  };
  const button = (text, onClick, primary = true) => {
    const b = css(document.createElement("button"), {
      marginTop: "0.6rem", marginRight: "0.5rem", padding: "0.55rem 1rem", borderRadius: "0.6rem", border: "0",
      cursor: "pointer", font: "inherit", fontWeight: "600",
      background: primary ? "var(--accent-color, #7b5bf5)" : "rgba(255,255,255,.08)", color: primary ? "#111" : "inherit",
    });
    b.textContent = text;
    b.addEventListener("click", (e) => (e.preventDefault(), e.stopPropagation(), onClick()));
    return b;
  };
  const text = (t, s = {}) => {
    const p = css(document.createElement("div"), { fontSize: "0.9rem", lineHeight: "1.5", opacity: "0.8", marginTop: "0.4rem", ...s });
    p.textContent = t;
    return p;
  };

  async function settings(el) {
    el.replaceChildren(text("Loading…"));
    const s = await Ember.api("/__ember/mal/status");
    el.replaceChildren();

    if (s.connected) {
      el.append(text(`Connected as ${s.user || "your MAL account"}. Episodes sync once you pass 80%.`, { opacity: "1" }));
      el.append(text("Works for anime from Anime Kitsu and from Cinemeta (IMDb IDs). Non-anime is ignored."));
      el.append(button("Disconnect", async () => { await Ember.api("/__ember/mal/logout", {}); settings(el); }, false));
      return;
    }

    el.append(
      text("1. Create an app at myanimelist.net/apiconfig (App Type: other)."),
      text("2. Set its App Redirect URL to:"),
    );
    const redirect = input("", s.redirectUri);
    redirect.readOnly = true;
    redirect.addEventListener("focus", () => redirect.select());
    el.append(redirect, text("3. Paste the Client ID below (Client Secret only if MAL gave you one), then Connect."));
    const id = input("Client ID", s.clientId);
    const secret = input("Client Secret (optional)");
    secret.type = "password";
    const status = text("");
    el.append(id, secret,
      button("Connect MyAnimeList", async () => {
        if (!id.value.trim()) return (status.textContent = "Paste your Client ID first.");
        await Ember.api("/__ember/mal/config", { clientId: id.value, clientSecret: secret.value });
        const r = await Ember.api("/__ember/mal/login", {});
        if (r.error) return (status.textContent = r.error);
        window.open(r.url, "_blank"); // the desktop app opens this in your normal browser
        status.textContent = "Approve in your browser, then come back here…";
        const poll = setInterval(async () => {
          const st = await Ember.api("/__ember/mal/status");
          if (st.connected) { clearInterval(poll); settings(el); }
        }, 2000);
        setTimeout(() => clearInterval(poll), 5 * 60 * 1000);
      }),
      status,
    );
  }

  Ember.define("mal-sync", {
    start() { timer = setInterval(tick, 3000); },
    stop() { clearInterval(timer); timer = null; },
    settings,
  });
})();
