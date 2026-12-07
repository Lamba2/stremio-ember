// Custom Avatar: shows your own picture wherever Stremio shows your profile avatar.
// Only inside Stremio Ember on this PC; your account still has the preset avatar.
// How: read which picture Stremio shows for you (top-right avatar), then swap every
// image with that same picture for your uploaded one. Pick another preset and it follows.
(() => {
  const ATTR = "data-ember-avatar"; // holds the original preset src on swapped images
  let mine = null; // src of your current preset avatar
  let version = 0; // cache-buster, 0 = no custom avatar
  let observer = null;

  const customSrc = () => `/__ember/avatar?v=${version}`;

  function currentPreset() {
    // the account avatar in the top bar's profile menu
    const img = document.querySelector('[class*="horizontal-nav-bar-container-"] [class*="avatar-"] img, [class*="horizontal-nav-bar-container-"] img[class*="img-"]');
    if (!img) return mine;
    return img.getAttribute(ATTR) || img.getAttribute("src");
  }

  function swap() {
    if (!version) return;
    mine = currentPreset() || mine;
    if (!mine) return;
    for (const img of document.querySelectorAll("img")) {
      const orig = img.getAttribute(ATTR);
      const src = img.getAttribute("src");
      if (orig && orig !== mine) { img.src = orig; img.removeAttribute(ATTR); img.style.objectFit = ""; continue; } // preset changed
      if (src === mine || (orig === mine && src !== customSrc())) {
        img.setAttribute(ATTR, mine);
        img.src = customSrc();
        img.style.objectFit = "cover";
      }
    }
  }

  function restoreAll() {
    for (const img of document.querySelectorAll(`img[${ATTR}]`)) {
      img.src = img.getAttribute(ATTR);
      img.removeAttribute(ATTR);
      img.style.objectFit = "";
    }
  }

  async function refresh() {
    const r = await fetch("/__ember/avatar", { method: "HEAD" }).catch(() => null);
    version = r?.ok ? Date.now() : 0;
    restoreAll();
    swap();
  }

  // ---------- settings ----------
  function settings(el) {
    el.replaceChildren();
    const row = document.createElement("div");
    Object.assign(row.style, { display: "flex", alignItems: "center", gap: "1.25rem", flexWrap: "wrap" });

    const preview = document.createElement("div");
    Object.assign(preview.style, {
      width: "5rem", height: "5rem", borderRadius: "50%", flex: "0 0 auto", backgroundSize: "cover", backgroundPosition: "center",
      background: version ? `center / cover url("${customSrc()}")` : "var(--surface-background-color)",
      border: "2px solid var(--accent-color, #7b5bf5)",
    });

    const file = document.createElement("input");
    file.type = "file";
    file.accept = "image/png,image/jpeg,image/gif,image/bmp";
    file.style.display = "none";
    file.addEventListener("change", async () => {
      const f = file.files?.[0];
      file.value = "";
      if (!f) return;
      const r = await fetch("/__ember/avatar/upload", { method: "POST", body: f }).then((x) => x.json()).catch(() => ({ error: "upload failed" }));
      if (r.error) return Ember.toast("Couldn't use that image: " + r.error, 4000);
      await refresh();
      Ember.toast("Avatar updated", 2000);
      settings(el);
    });

    const btn = (label, primary, fn) => {
      const b = document.createElement("button");
      b.textContent = label;
      Object.assign(b.style, {
        height: "2.8rem", padding: "0 1.3rem", borderRadius: "2.8rem", border: "0", cursor: "pointer", font: "inherit", fontWeight: "700",
        color: "var(--foreground-color-primary)", background: primary ? "var(--action-background-color)" : "transparent",
        outline: primary ? "none" : "2px solid var(--foreground-color-primary)", opacity: primary ? "1" : ".5",
      });
      b.addEventListener("click", (e) => (e.preventDefault(), fn()));
      return b;
    };

    const text = document.createElement("div");
    text.textContent = version ? "Your picture replaces your profile avatar here." : "Pick a picture to use as your profile avatar.";
    Object.assign(text.style, { flex: "1 1 14rem", fontSize: "0.9rem", opacity: "0.75", lineHeight: "1.45" });

    const buttons = document.createElement("div");
    Object.assign(buttons.style, { display: "flex", gap: "0.75rem" });
    buttons.append(btn(version ? "Change picture" : "Choose picture", true, () => file.click()));
    if (version) buttons.append(btn("Remove", false, async () => { await Ember.api("/__ember/avatar/delete", {}); await refresh(); settings(el); }));

    const note = document.createElement("div");
    note.textContent = "Only visible in Stremio Ember on this PC. Normal Stremio and your other devices still show the preset avatar.";
    Object.assign(note.style, { flex: "0 0 100%", fontSize: "0.85rem", opacity: "0.55" });

    row.append(preview, text, buttons, file, note);
    el.append(row);
  }

  Ember.define("custom-avatar", {
    async start() {
      await refresh();
      observer = new MutationObserver(swap);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
    },
    stop() { observer?.disconnect(); observer = null; restoreAll(); version = 0; },
    settings,
  });
})();
