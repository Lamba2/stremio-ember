/**
 * @name LibraryStats
 * @description Adds a Stats button to the Library page: total items, watched/unwatched split, movies vs series, and per-folder counts (if the Library Folders plugin is installed). Computed entirely from what's currently loaded, no network calls.
 * @updateUrl none
 * @version 1.0.9
 * @author M-1u
 */

(function () {
    const NS = "lst";
    const FOLDERS_STORAGE_KEY = "stremio-enhanced-library-folders";

    // Shared micro-kit so multiple Stremio Enhanced plugins from the same
    // author don't each spin up their own document-wide MutationObserver,
    // duplicate the same DOM helpers, or inject the same CSS fix separately
    // when several of them are installed and enabled together. Defined once
    // by whichever of these plugins loads first; every other one just reuses
    // it. Still fully self-contained if this is the only one active.
    const sek = window.__sek || (function () {
        const ITEM_SELECTOR = 'a[class*="meta-item-container-"], div[class*="meta-item-container-"]';
        const waiters = [];
        let observer = null;

        function checkWaiters() {
            for (let i = waiters.length - 1; i >= 0; i--) {
                const w = waiters[i];
                const el = w.find();
                if (el) {
                    waiters.splice(i, 1);
                    w.resolve(el);
                }
            }
        }

        function ensureObserver() {
            if (observer) return;
            observer = new MutationObserver(checkWaiters);
            observer.observe(document.body, { childList: true, subtree: true });
        }

        function waitFor(find) {
            return new Promise((resolve) => {
                const existing = find();
                if (existing) return resolve(existing);
                waiters.push({ find, resolve });
                ensureObserver();
            });
        }

        const kit = {
            ITEM_SELECTOR,
            waitForElm(selector, root) {
                root = root || document;
                return waitFor(() => root.querySelector(selector));
            },
            findScoped(wrapperSelector, innerSelector) {
                const wrapper = document.querySelector(wrapperSelector);
                return wrapper ? wrapper.querySelector(innerSelector) : null;
            },
            waitForScoped(wrapperSelector, innerSelector) {
                return waitFor(() => kit.findScoped(wrapperSelector, innerSelector));
            },
            isWatched(el) {
                return !!el.querySelector('[class*="watched-icon-layer-"]');
            },
            extractItemId(el) {
                const href = el.getAttribute("href") || "";
                const match = href.match(/#\/detail\/[^/]+\/([^/]+)/);
                if (!match) return null;
                try { return decodeURIComponent(match[1]); } catch (e) { return match[1]; }
            },
            extractType(el) {
                const href = el.getAttribute("href") || "";
                const match = href.match(/#\/detail\/([^/]+)\//);
                return match ? match[1] : "other";
            },
            escapeHtml(str) {
                const div = document.createElement("div");
                div.textContent = str == null ? "" : String(str);
                return div.innerHTML;
            },
            ensureFilterRowWrap() {
                if (document.getElementById("sek-filter-wrap-fix")) return;
                const style = document.createElement("style");
                style.id = "sek-filter-wrap-fix";
                style.textContent = '[class*="selectable-inputs-container-"] { flex-wrap: wrap; row-gap: 10px; }';
                document.head.appendChild(style);
            },
            // One shared look for every icon-only button any of these plugins
            // adds to a filter row, sized/colored to match Stremio's own
            // square icon buttons (the filter/layout icons already there)
            // instead of each plugin inventing its own smaller, bordered
            // button style.
            ensureIconButtonStyle() {
                if (document.getElementById("sek-icon-btn-style")) return;
                const style = document.createElement("style");
                style.id = "sek-icon-btn-style";
                style.textContent = `
                    .sek-icon-btn { display: inline-flex; align-items: center; justify-content: center; align-self: center; width: 40px; height: 40px; vertical-align: middle; background: rgba(255,255,255,0.08); color: #e4e4e9; border: none; border-radius: 10px; cursor: pointer; transition: background .15s ease, color .15s ease, transform .1s ease; user-select: none; flex-shrink: 0; }
                    .sek-icon-btn svg { width: 18px; height: 18px; flex-shrink: 0; }
                    .sek-icon-btn:hover { background: rgba(255,255,255,0.16); color: #fff; }
                    .sek-icon-btn:active { transform: scale(0.94); }
                    .sek-icon-btn.sek-icon-btn-active { background: rgba(123,91,245,0.35); color: #fff; }
                `;
                document.head.appendChild(style);
            },
            // On Library, the sort tabs ("A-Z", "Watched", etc.) live inside
            // one single horizontally-scrolling wrapper, not as separate flex
            // items - so appending our buttons after it always pushes them
            // onto their own wrapped line below, even when there's visible
            // room left. Inserting before that wrapper instead lets our
            // buttons share the same line as the sort tabs, since the
            // wrapper can shrink/scroll internally rather than needing fixed
            // space of its own.
            insertBeforeChips(inputsContainer, el) {
                const chips = inputsContainer.querySelector('[class*="horizontal-scroll-"]');
                if (chips) {
                    inputsContainer.insertBefore(el, chips);
                } else {
                    inputsContainer.appendChild(el);
                }
            },
            // Lets other plugins react to CollapsibleFilters' collapsed/expanded
            // state (e.g. also shrinking their own UI) without any direct
            // dependency between the plugin files - CollapsibleFilters calls
            // notifyFiltersCollapsedChanged() whenever the user toggles it,
            // and interested plugins subscribe via onFiltersCollapsedChanged().
            FILTERS_COLLAPSED_KEY: "stremio-enhanced-filters-collapsed",
            isFiltersCollapsed() {
                return localStorage.getItem(this.FILTERS_COLLAPSED_KEY) === "true";
            },
            notifyFiltersCollapsedChanged() {
                window.dispatchEvent(new CustomEvent("sek:filters-collapsed-changed"));
            },
            onFiltersCollapsedChanged(cb) {
                window.addEventListener("sek:filters-collapsed-changed", cb);
                return () => window.removeEventListener("sek:filters-collapsed-changed", cb);
            }
        };

        window.__sek = kit;
        return kit;
    })();

    const ITEM_SELECTOR = sek.ITEM_SELECTOR;

    const ICON_STATS = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M4 20V10m7 10V4m7 16v-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    const log = (msg) => {
        if (window.StremioEnhancedAPI && window.StremioEnhancedAPI.logger) {
            window.StremioEnhancedAPI.logger.info(msg);
        } else {
            console.log(`[LibraryStats] ${msg}`);
        }
    };

    function injectStyles() {
        if (document.getElementById(`${NS}-styles`)) return;
        const style = document.createElement("style");
        style.id = `${NS}-styles`;
        style.textContent = `
            .${NS}-btn { display: inline-flex; align-items: center; gap: 7px; background: rgba(255,255,255,0.06); color: #e4e4e9; border: 1px solid rgba(255,255,255,0.12); border-radius: 7px; padding: 7px 14px; font-size: 13px; font-weight: 500; cursor: pointer; user-select: none; white-space: nowrap; flex-shrink: 0; margin-left: 8px; transition: background .15s ease, border-color .15s ease, color .15s ease; }
            .${NS}-btn svg { width: 14px; height: 14px; flex-shrink: 0; }
            .${NS}-btn:hover { background: rgba(123,91,245,0.18); border-color: rgba(123,91,245,0.5); color: #fff; }

            .${NS}-overlay { position: fixed; inset: 0; z-index: 999999; background: rgba(0,0,0,0.6); display: flex; align-items: center; justify-content: center; }
            .${NS}-modal { background: #1c1c24; border: 1px solid rgba(255,255,255,0.15); border-radius: 12px; padding: 24px; width: 420px; max-width: 90vw; max-height: 80vh; overflow-y: auto; box-shadow: 0 12px 32px rgba(0,0,0,0.6); }
            .${NS}-modal h2 { margin: 0 0 4px; font-size: 16px; color: #fff; }
            .${NS}-modal .${NS}-note { font-size: 11.5px; color: #82828d; margin-bottom: 18px; }
            .${NS}-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 18px; }
            .${NS}-tile { background: rgba(123,91,245,0.1); border: 1px solid rgba(123,91,245,0.25); border-radius: 9px; padding: 12px 14px; }
            .${NS}-tile-value { font-size: 22px; font-weight: 700; color: #fff; }
            .${NS}-tile-label { font-size: 11.5px; color: #b3b3bd; margin-top: 2px; }
            .${NS}-section-title { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: #82828d; margin: 16px 0 8px; }
            .${NS}-bar-row { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: #e4e4e9; margin-bottom: 6px; }
            .${NS}-bar-label { flex: 0 0 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .${NS}-bar-track { flex: 1; height: 8px; background: rgba(255,255,255,0.08); border-radius: 4px; overflow: hidden; }
            .${NS}-bar-fill { height: 100%; background: #7B5BF5; }
            .${NS}-bar-count { flex: 0 0 34px; text-align: right; color: #b3b3bd; }
            .${NS}-close { display: flex; justify-content: flex-end; margin-top: 18px; }
            .${NS}-close-btn { background: rgba(255,255,255,0.08); color: #fff; border: 1px solid rgba(255,255,255,0.15); border-radius: 7px; padding: 7px 16px; font-size: 13px; cursor: pointer; }
            .${NS}-close-btn:hover { background: rgba(255,255,255,0.16); }
        `;
        document.head.appendChild(style);
        sek.ensureFilterRowWrap();
    }

    const waitForElm = sek.waitForElm;

    const waitForScopedInputsContainer = () =>
        sek.waitForScoped('[class*="library-container-"]', '[class*="selectable-inputs-container-"]');

    const escapeHtml = sek.escapeHtml;
    const extractType = sek.extractType;
    const extractItemId = sek.extractItemId;
    const isWatched = sek.isWatched;

    function loadFolderNames() {
        try {
            const raw = localStorage.getItem(FOLDERS_STORAGE_KEY);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed.folders) || !parsed.assignments) return null;
            const names = new Map(parsed.folders.map((f) => [f.id, f.name]));
            return { folders: parsed.folders, assignments: parsed.assignments, names };
        } catch (e) {
            return null;
        }
    }

    function computeStats(itemsContainer) {
        const items = Array.from(itemsContainer.querySelectorAll(ITEM_SELECTOR));
        const total = items.length;
        let watched = 0;
        const byType = {};

        items.forEach((el) => {
            if (isWatched(el)) watched++;
            const type = extractType(el);
            byType[type] = (byType[type] || 0) + 1;
        });

        const folderData = loadFolderNames();
        let byFolder = null;
        if (folderData) {
            const counts = new Map();
            let unfiled = 0;
            items.forEach((el) => {
                const id = extractItemId(el);
                const folderId = id ? folderData.assignments[id] : undefined;
                if (folderId && folderData.names.has(folderId)) {
                    counts.set(folderId, (counts.get(folderId) || 0) + 1);
                } else {
                    unfiled++;
                }
            });
            byFolder = Array.from(counts.entries())
                .map(([id, count]) => ({ label: folderData.names.get(id), count }))
                .sort((a, b) => b.count - a.count);
            if (unfiled > 0) byFolder.push({ label: "Unfiled", count: unfiled });
        }

        return { total, watched, unwatched: total - watched, byType, byFolder };
    }

    function renderBar(label, count, max) {
        const pct = max > 0 ? Math.round((count / max) * 100) : 0;
        return `
            <div class="${NS}-bar-row">
                <div class="${NS}-bar-label" title="${escapeHtml(label)}">${escapeHtml(label)}</div>
                <div class="${NS}-bar-track"><div class="${NS}-bar-fill" style="width:${pct}%"></div></div>
                <div class="${NS}-bar-count">${count}</div>
            </div>
        `;
    }

    function typeLabel(type) {
        if (type === "movie") return "Movies";
        if (type === "series") return "Series";
        if (type === "channel") return "Channels";
        if (type === "tv") return "TV";
        return type.charAt(0).toUpperCase() + type.slice(1);
    }

    function showStatsModal(itemsContainer) {
        const stats = computeStats(itemsContainer);

        const typeEntries = Object.entries(stats.byType).sort((a, b) => b[1] - a[1]);
        const maxType = typeEntries.length ? typeEntries[0][1] : 0;
        const typeRows = typeEntries.map(([type, count]) => renderBar(typeLabel(type), count, maxType)).join("");

        const maxFolder = stats.byFolder && stats.byFolder.length ? stats.byFolder[0].count : 0;
        const folderRows = stats.byFolder
            ? stats.byFolder.map((f) => renderBar(f.label, f.count, maxFolder)).join("")
            : "";

        const overlay = document.createElement("div");
        overlay.className = `${NS}-overlay`;
        overlay.innerHTML = `
            <div class="${NS}-modal">
                <h2>Library Stats</h2>
                <div class="${NS}-note">Based on the ${stats.total} item${stats.total === 1 ? "" : "s"} currently loaded${stats.total === 0 ? " - open the Library and let it finish loading first" : ""}.</div>
                <div class="${NS}-grid">
                    <div class="${NS}-tile"><div class="${NS}-tile-value">${stats.total}</div><div class="${NS}-tile-label">Total items</div></div>
                    <div class="${NS}-tile"><div class="${NS}-tile-value">${stats.watched}</div><div class="${NS}-tile-label">Watched</div></div>
                    <div class="${NS}-tile"><div class="${NS}-tile-value">${stats.unwatched}</div><div class="${NS}-tile-label">Unwatched</div></div>
                    <div class="${NS}-tile"><div class="${NS}-tile-value">${stats.total > 0 ? Math.round((stats.watched / stats.total) * 100) : 0}%</div><div class="${NS}-tile-label">Completion</div></div>
                </div>
                <div class="${NS}-section-title">By type</div>
                ${typeRows || `<div class="${NS}-note">Nothing loaded yet.</div>`}
                ${stats.byFolder ? `<div class="${NS}-section-title">By folder</div>${folderRows}` : ""}
                <div class="${NS}-close"><span class="${NS}-close-btn" data-action="close">Close</span></div>
            </div>
        `;
        document.body.appendChild(overlay);

        const close = () => overlay.remove();
        overlay.querySelector(`[data-action="close"]`).addEventListener("click", close);
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) close();
        });
    }

    let cleanupFns = [];

    function runCleanup() {
        cleanupFns.forEach((fn) => {
            try { fn(); } catch (e) { /* ignore */ }
        });
        cleanupFns = [];
        document.getElementById(`${NS}-btn`)?.remove();
        document.querySelector(`.${NS}-overlay`)?.remove();
    }

    let initGeneration = 0;

    async function initView(myGeneration) {
        injectStyles();

        const inputsContainer = await waitForScopedInputsContainer();
        if (myGeneration !== initGeneration || !location.hash.startsWith("#/library")) return;

        const catalogContainer = inputsContainer.parentElement;
        const itemsContainer = await waitForElm('[class*="meta-items-container-"]', catalogContainer);
        if (myGeneration !== initGeneration || !location.hash.startsWith("#/library")) return;

        let btn = document.getElementById(`${NS}-btn`);
        if (!btn) {
            btn = document.createElement("span");
            btn.id = `${NS}-btn`;
            btn.className = `${NS}-btn`;
            btn.innerHTML = `${ICON_STATS}<span>Stats</span>`;
            sek.insertBeforeChips(inputsContainer, btn);
        }

        const clickHandler = () => showStatsModal(itemsContainer);
        btn.addEventListener("click", clickHandler);
        cleanupFns.push(() => btn.removeEventListener("click", clickHandler));
    }

    let currentRouteIsLibrary = false;

    function onRouteChange() {
        const isLibrary = location.hash.startsWith("#/library");

        if (isLibrary && currentRouteIsLibrary) return;

        currentRouteIsLibrary = isLibrary;
        initGeneration++;
        runCleanup();
        if (isLibrary) {
            initView(initGeneration).catch((e) => log("Error initializing: " + e.message));
        }
    }

    window.addEventListener("hashchange", onRouteChange);
    onRouteChange();

    log("Library Stats plugin loaded.");
})();
