// AniSkip for Stremio Ember (written for the mpv-based desktop app).
// Skip times come from the public AniSkip database (api.aniskip.com) via the proxy,
// which also maps Kitsu -> MAL ids. Seeking goes to mpv through Ember.seek().
(() => {
  const LABELS = { op: "Skip Opening", "mixed-op": "Skip Opening", ed: "Skip Ending", "mixed-ed": "Skip Ending", recap: "Skip Recap" };
  const opt = (k, d) => (localStorage.getItem("ember.aniskip." + k) ?? d) === "on";
  const setOpt = (k, v) => localStorage.setItem("ember.aniskip." + k, v ? "on" : "off");

  let timer = null;
  let current = null; // { videoId, segments, loading }
  const skipped = new Set(); // segment keys auto-skipped this episode
  let button = null;

  function hideButton() { button?.remove(); button = null; }
  // fade out, jump, fade in (or an instant jump if "Smooth skip" is off)
  const jump = (t) => (opt("smooth", "on") ? Ember.smoothSeek(t) : Ember.seek(t));

  function showButton(seg) {
    if (button?.dataset.key === seg.key) return;
    hideButton();
    button = document.createElement("button");
    button.dataset.key = seg.key;
    button.textContent = LABELS[seg.type] || "Skip";
    Object.assign(button.style, {
      position: "fixed", right: "32px", bottom: "120px", zIndex: 99998, padding: "12px 22px",
      borderRadius: "999px", border: "1px solid rgba(255,255,255,.25)", cursor: "pointer",
      background: "rgba(15,15,18,.82)", color: "#fff", font: "600 15px PlusJakartaSans, system-ui, sans-serif",
      boxShadow: "0 6px 24px rgba(0,0,0,.45)", backdropFilter: "blur(6px)",
    });
    button.addEventListener("mouseenter", () => (button.style.background = "rgba(255,255,255,.95)", button.style.color = "#111"));
    button.addEventListener("mouseleave", () => (button.style.background = "rgba(15,15,18,.82)", button.style.color = "#fff"));
    button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideButton();
      jump(seg.end);
    });
    document.body.appendChild(button);
  }

  async function load(videoId, duration) {
    current = { videoId, segments: [], loading: true };
    skipped.clear();
    try {
      const r = await Ember.api(`/__ember/aniskip?videoId=${encodeURIComponent(videoId)}&len=${Math.round(duration)}`);
      if (current?.videoId !== videoId) return;
      current.segments = (r.segments || []).map((s, i) => ({ ...s, key: `${videoId}#${i}` }));
    } catch {}
    if (current?.videoId === videoId) current.loading = false;
  }

  // From 90s before a skippable part until it ends, ask the streaming server to download the
  // stretch of the file right after it, so the skip lands on video that's already there.
  // Position in the file is estimated from time (end / duration), with margin around it.
  const preloaded = new Set();
  function preload(t) {
    if (!opt("preload", "on")) return;
    const url = Ember.playerStreamUrl();
    if (!url) return;
    for (const s of current.segments) {
      if (preloaded.has(s.key) || t.current < s.start - 90 || t.current >= s.end) continue;
      if ((s.type === "ed" || s.type === "mixed-ed") && !opt("endings", "on")) continue;
      if (s.type === "recap" && !opt("recaps", "on")) continue;
      preloaded.add(s.key);
      const f = s.end / t.duration;
      Ember.api("/__ember/prefetch", { url, from: Math.max(0, f - 0.006), to: Math.min(1, f + 0.025) });
    }
  }

  function tick() {
    const videoId = Ember.playerVideoId();
    const t = Ember.playerTime();
    if (!videoId || !t) { hideButton(); if (!videoId) current = null; return; }
    if (current?.videoId !== videoId) return void load(videoId, t.duration);
    if (current.loading) return;

    preload(t);

    const seg = current.segments.find((s) =>
      t.current >= s.start && t.current < s.end - 1 &&
      (s.type !== "ed" && s.type !== "mixed-ed" || opt("endings", "on")) &&
      (s.type !== "recap" || opt("recaps", "on")));
    if (!seg) return hideButton();

    if (opt("auto", "off")) {
      if (skipped.has(seg.key)) return;
      skipped.add(seg.key);
      jump(seg.end);
      Ember.toast((LABELS[seg.type] || "Skip").replace("Skip", "Skipped"), 2500);
      return hideButton();
    }
    showButton(seg);
  }

  // ---------- settings ----------
  function settings(el) {
    const row = (label, key, def) => {
      const wrap = document.createElement("label");
      Object.assign(wrap.style, { display: "flex", alignItems: "center", gap: "0.6rem", marginTop: "0.5rem", cursor: "pointer", fontSize: "0.9rem" });
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = opt(key, def);
      // Stremio's CSS resets native inputs; bring the checkbox back
      Object.assign(box.style, { appearance: "auto", WebkitAppearance: "checkbox", width: "16px", height: "16px", margin: "0", accentColor: "var(--accent-color, #7b5bf5)", opacity: "1", position: "static", flex: "0 0 auto" });
      box.addEventListener("change", () => setOpt(key, box.checked));
      box.addEventListener("click", (e) => e.stopPropagation());
      wrap.append(box, document.createTextNode(label));
      return wrap;
    };
    const note = document.createElement("div");
    note.textContent = "Works for anime from Anime Kitsu and from Cinemeta (IMDb IDs). Episodes nobody has submitted times for yet won't show a button.";
    Object.assign(note.style, { fontSize: "0.85rem", opacity: "0.6", marginTop: "0.6rem" });
    el.append(
      row("Skip automatically (otherwise a Skip button appears)", "auto", "off"),
      row("Smooth skip (fade out and back in instead of a hard cut)", "smooth", "on"),
      row("Preload what comes after (so the skip doesn't wait on the torrent)", "preload", "on"),
      row("Include endings", "endings", "on"),
      row("Include recaps", "recaps", "on"),
      note,
    );
  }

  Ember.define("aniskip", {
    start() { timer = setInterval(tick, 500); },
    stop() { clearInterval(timer); timer = null; hideButton(); current = null; },
    settings,
  });
})();
