// An open agent's row of icons fits: at every window width from 1024 up, no icon is drawn past the end of its panel,
// its Close button is whole, and every view is reachable, in the row or in its "More views" menu. The arithmetic is `stripFit.test.ts`; this
// measures what a browser really draws. Start the preview first, from app/:
//   npx vite --port 5197 --strictPort
//   node scripts/check-icon-row.mjs http://127.0.0.1:5197
// Needs Google Chrome (or CHROME_PATH). It starts its own headless copy with an empty profile and ends it.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.argv[2] ?? "http://127.0.0.1:5197";
const VIEWS = ["Conversation", "Changes", "Files", "Git", "Activity", "Terminal", "Browser", "Raw"];
const profile = mkdtempSync(join(tmpdir(), "vix-icon-row-"));
const chrome = spawn(process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });

const measure = `(() => {
  const list = [...document.querySelectorAll("[role=tablist]")].find((each) => / views$/.test(each.getAttribute("aria-label") ?? ""));
  const close = document.querySelector("[data-agent-close]");
  if (!list || !close) return null;
  const end = close.closest("section").getBoundingClientRect().right;
  const more = document.querySelector("summary[aria-label='More views']");
  const row = [...list.querySelectorAll("[role=tab]"), ...(more ? [more] : [])];
  const hidden = [...(more?.parentElement.querySelectorAll("[role=menuitem]") ?? [])].map((each) => each.textContent);
  return { end, right: Math.max(...[...row, close].map((each) => each.getBoundingClientRect().right)),
    small: row.some((each) => each.getBoundingClientRect().width < 28),
    shown: [...list.querySelectorAll("[role=tab]")].map((each) => each.textContent), hidden };
})()`;

let problems = 0;
try {
  const address = await new Promise((resolve, reject) => {
    let text = "";
    chrome.stderr.on("data", (data) => { text += data; const found = text.match(/ws:\/\/\S+/); if (found) resolve(found[0]); });
    chrome.once("error", reject);
    setTimeout(() => reject(new Error("Chrome didn't start.")), 20_000).unref();
  });
  const socket = new WebSocket(address);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map();
  let last = 0;
  socket.onmessage = ({ data }) => { const answer = JSON.parse(data); waiting.get(answer.id)?.(answer); waiting.delete(answer.id); };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, (answer) => answer.error ? reject(new Error(answer.error.message)) : resolve(answer.result));
    socket.send(JSON.stringify({ id: last, method, params, sessionId }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const size = (width) => send("Emulation.setDeviceMetricsOverride", { width, height: 700, deviceScaleFactor: 1, mobile: false }, sessionId);
  await size(1024);
  await send("Page.navigate", { url: `${base}/?preview=lanes&open=lane` }, sessionId);
  const read = async () => (await send("Runtime.evaluate", { expression: measure, returnByValue: true }, sessionId)).result.value;
  for (let tries = 0; tries < 60 && !(await read()); tries++) await new Promise((resolve) => setTimeout(resolve, 250));
  for (const width of [1024, 1060, 1100, 1180, 1280, 1366, 1440, 1680]) {
    await size(width);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const row = await read();
    const wrong = !row ? "the agent's panel didn't open"
      : row.right > row.end ? `an icon or Close ends at ${row.right} px, past the panel's end at ${row.end} px`
      : row.small ? "an icon was squeezed under 28 px"
      : [...row.shown, ...row.hidden].sort().join() !== [...VIEWS].sort().join() ? `the views are ${[...row.shown, ...row.hidden].join(", ")}` : null;
    if (wrong) problems += 1;
    console.log(`${width} px: ${wrong ?? `${row.shown.length} icons${row.hidden.length ? `, ${row.hidden.join(", ")} in the menu` : ""}`}`);
  }
  socket.close();
} finally {
  const ended = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.kill();
  await ended;
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(problems ? 1 : 0);
