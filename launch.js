// Launcher for themed Stremio.
// 1. starts the theme proxy (server.js) in the background if it isn't running
// 2. closes any running Stremio (it's single-instance, so a new launch would be ignored)
// 3. opens Stremio pointed at the proxy
// Normal Stremio (its own shortcut) is unaffected.

const { spawn, execFileSync } = require("child_process");
const net = require("net");
const path = require("path");
const fs = require("fs");

const PORT = 11471;
const STREMIO = path.join(process.env.LOCALAPPDATA, "Programs", "Stremio", "stremio-shell-ng.exe");
const WEBUI = `http://127.0.0.1:${PORT}/#/?streamingServerUrl=${encodeURIComponent(`http://127.0.0.1:${PORT}/__ss/`)}`;

const isUp = () =>
  new Promise((resolve) => {
    const s = net.connect(PORT, "127.0.0.1", () => (s.end(), resolve(true)));
    s.on("error", () => resolve(false));
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!(await isUp())) {
    spawn(process.execPath, [path.join(__dirname, "server.js")], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    }).unref();
    for (let i = 0; i < 50 && !(await isUp()); i++) await sleep(100);
  }

  for (const exe of ["stremio-shell-ng.exe", "stremio-runtime.exe"]) {
    try {
      execFileSync("taskkill", ["/IM", exe, "/F"], { stdio: "ignore" });
    } catch {} // not running
  }
  await sleep(1500);

  spawn(STREMIO, [`--webui-url=${WEBUI}`], { detached: true, stdio: "ignore" }).unref();

  // 4. give the window your chosen icon (title bar + taskbar) once it appears
  let icon = "ring";
  try { icon = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "ember.json"), "utf8")).icon || icon; } catch {}
  spawn("powershell", [
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(__dirname, "set-icon.ps1"),
    "-Icon", path.join(__dirname, "icons", icon + ".ico"), "-WaitSeconds", "30", "-NoShortcut",
  ], { detached: true, stdio: "ignore", windowsHide: true }).unref();
})();
