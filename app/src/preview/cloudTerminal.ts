// Development only: a cloud run's Terminal over `?preview=cloud&terminal=…`, answering its commands as Rust would
// (src-tauri/src/cloud_terminal.rs):
//   offered     nothing open yet: Open terminal
//   yours       open, the keyboard this person's, a teammate watching; typing echoes
//   watching    open, a teammate has the keyboard (Take the keyboard takes it)
//   free        open, whoever had the keyboard left
//   ended       the shell ended; lost: the connection was lost
//   asleep | starting | publishing   why it can't open now
//   refused     the person may not steer the run any more
// Without `&terminal=` the server offers none. Nothing here runs anything.

import { emit } from "@tauri-apps/api/event";

import { laneView } from "../terminal/laneView.ts";
import type { Store } from "../store.ts";

const scene = () => new URLSearchParams(location.search).get("terminal");
const ID = "70000000-0000-4000-a000-0000000000cc";
const PROMPT = "\x1b[2macme-api $\x1b[0m ";
const SESSION = `${PROMPT}npm test -- refunds\r\n\r\n\x1b[2m> acme-api@2.4.0 test\x1b[0m\r\n\r\n \x1b[32m✓\x1b[0m refunds/create.test.ts (6)\r\n \x1b[32m✓\x1b[0m refunds/partial.test.ts (4)\r\n \x1b[31m✗\x1b[0m refunds/webhook.test.ts (1 of 5 failed)\r\n     retries a delivery that timed out\r\n     \x1b[31mexpected 3 deliveries, got 2\x1b[0m\r\n\r\n\x1b[1mTests\x1b[0m  \x1b[31m1 failed\x1b[0m, \x1b[32m14 passed\x1b[0m\r\n${PROMPT}`;

let size = { cols: 80, rows: 24 };
const tell = (kind: string, event: object = {}) => void emit("cloud-terminal://event", { id: ID, kind, ...event });
const who = (holder: "me" | "jun" | null) => tell("state", {
  yours: holder === "me", keyboard: holder === "me" ? "Maya Chen" : holder === "jun" ? "Jun Ortiz" : null,
  people: [{ name: "Jun Ortiz", you: false }, { name: "Maya Chen", you: true }], ...size,
});

/** Rust's answers to the cloud terminal's commands; undefined for any other command. */
export function previewCloudTerminal(command: string, args: Record<string, unknown>): unknown {
  if (!command.startsWith("cloud_terminal_")) return undefined;
  const now = scene();
  switch (command) {
    case "cloud_terminal_read":
      return { offered: now !== null, state: ["asleep", "starting", "publishing"].includes(now ?? "") ? now : now ? "awake" : "server" };
    case "cloud_terminal_open":
      if (now === "refused") throw { reason: "team_role_not_allowed", message: "Your role in this team can't do that." };
      if (["asleep", "starting", "publishing"].includes(now ?? "")) return { state: now };
      size = { cols: Number(args.cols), rows: Number(args.rows) };
      setTimeout(() => {
        if (now === "watching") size = { cols: 72, rows: 22 };
        tell("output", { data: SESSION });
        who(now === "watching" ? "jun" : now === "free" ? null : "me");
        if (now === "ended") tell("ended", { reason: "exit", code: 0 });
        if (now === "lost") tell("ended", { reason: "lost", code: null });
      }, 30);
      return { state: "open", id: ID };
    case "cloud_terminal_write":
      tell("output", { data: String(args.data) === "\r" ? `\r\n${PROMPT}` : String(args.data) });
      return null;
    case "cloud_terminal_resize":
      size = { cols: Number(args.cols), rows: Number(args.rows) };
      who("me");
      return null;
    case "cloud_terminal_take":
      who("me");
      return null;
    default:
      return null;
  }
}

/** Shows the followed lane's Terminal, and opens it unless the scene is about not having one open. */
export function playCloudTerminal(store: Store) {
  const now = scene();
  if (!now) return;
  setTimeout(() => {
    const state = store.get();
    const lane = Object.values(state.threads).find((thread) => thread.cloud && !thread.cloud.ended);
    if (!lane) return;
    laneView.setTab(lane.id, "Terminal");
    if (now !== "offered") setTimeout(() => {
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Open terminal")?.click();
    }, 700);
  }, 900);
}
