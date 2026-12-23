// Vix Code's lane browser: the console recorder (src-tauri/src/browser.rs). Added at document start to each tab's main
// frame, in the page's own world (console calls are the page's own), so the person and the lane's agent can read what
// the page logged. It keeps the newest 300 lines in memory; the page can see and change it, so everything read from
// it is the page's words and Rust bounds and cleans it. JavaScript dialogs never wait for anyone: alert is answered,
// confirm with Cancel, prompt with nothing, and each is recorded. It sends nothing anywhere.
(() => {
  const KEY = Symbol.for("vixcode.console");
  if (window[KEY]) return;
  const KEEP = 300;
  const entries = [];
  let seq = 0;
  let dropped = 0;
  const words = (args) => {
    try {
      return Array.from(args, (item) => {
        if (typeof item === "string") return item;
        if (item instanceof Error) return `${item.name}: ${item.message}`;
        try { return JSON.stringify(item) ?? String(item); } catch { return String(item); }
      }).join(" ").slice(0, 1000);
    } catch {
      return "";
    }
  };
  const add = (level, text) => {
    seq += 1;
    entries.push({ seq, level, text: String(text).slice(0, 1000), at: Date.now() });
    if (entries.length > KEEP) { entries.shift(); dropped += 1; }
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level];
    console[level] = function (...args) {
      add(level, words(args));
      return original.apply(this, args);
    };
  }
  addEventListener("error", (event) => add("error", `${event.message || "Error"}${event.filename ? ` (${event.filename}:${event.lineno})` : ""}`));
  addEventListener("unhandledrejection", (event) => add("error", `Unhandled rejection: ${words([event.reason])}`));
  window.alert = (message) => { add("dialog", `alert: ${String(message ?? "")}`); };
  window.confirm = (message) => { add("dialog", `confirm, answered Cancel: ${String(message ?? "")}`); return false; };
  window.prompt = (message) => { add("dialog", `prompt, answered nothing: ${String(message ?? "")}`); return null; };
  Object.defineProperty(window, KEY, {
    value: Object.freeze({ read: (after) => JSON.stringify({ entries: entries.filter((entry) => entry.seq > after).slice(-200), next: seq, dropped }) }),
  });
})();
