// Minimal Electron "browser" for the dashboard DOM check: loads the dashboard
// URL and nothing else. Run via an app's electron.exe through
// dashboard/dom-check.mjs (playwright-core _electron). Used only when an
// Electron binary is available; otherwise dom-check.mjs falls back to
// Playwright's chromium.
const { app, BrowserWindow } = require("electron");

app.whenReady().then(() => {
  const win = new BrowserWindow({ show: false, width: 1400, height: 900 });
  win.loadURL(process.env.DASH_URL ?? "http://127.0.0.1:7789");
});
app.on("window-all-closed", () => app.quit());
