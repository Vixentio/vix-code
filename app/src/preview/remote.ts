// The preview's other Mac (&remote=…): what remote.rs would answer, for RemotePages.tsx. studio.local is the Mac; build-box
// is a Linux machine, which gets its one sentence.

import { emit } from "@tauri-apps/api/event";

import type { RemoteAsk } from "../remote/remotes.ts";
import type { Store } from "../store.ts";

/** &remote=linux|setup|sheet|copying|empty|noagent|start|running|plan|review|changes|stopped|away|gone|remove|menu */
const scene = () => new URLSearchParams(location.search).get("remote");
const BOX = "00000000-0000-4000-8000-0000000000c1", STUDIO = "00000000-0000-4000-8000-0000000000c2";
const id = (n: number) => `00000000-0000-4000-8000-0000000000d${n}`;
const FOLDER = "~/.vix-code/engine/3f9ac41d07e2b85c";
let ready = false, connected = false;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const at = (minutes: number) => Date.now() - minutes * 60_000;
const hear = (method: string, params: object) => void emit("remote://event", { machine: STUDIO, method, params });

const task = (state: string, status: string, title: string, minutes: number, more = {}) =>
  ({ task: "t", state, status, title, files: 2, added: 14, removed: 3, agent: "claudeCode", at: at(minutes), ...more });
const lane = (n: number, state: object, more = {}) =>
  ({ thread: id(n), name: "acme-web", branch: "vix/csv-export-dates", copy: "~/.vix-code/data/copies/csv-export-dates", agent: "claudeCode", mode: "alwaysAsk", task: state, missing: null, stopped: false, question: null, ...more });
const PLAN = { id: "plan-there", goals: ["Exports carry the dates the person chose"], changes: [
  { description: "Pass the range to `exportRows`", files: ["src/reports/export.ts"] }, { description: "Cover an empty range", files: ["tests/export.test.ts"] }] };

function lanes() {
  if (["setup", "sheet", "copying", "empty", "noagent", "start", "linux", "menu"].includes(scene() ?? "")) return [];
  const others = [lane(2, task("readyForReview", "needsReview", "Round money before it’s added up", 42, { agent: "codex" }), { agent: "codex", mode: "auto" })];
  if (scene() === "review" || scene() === "changes") return [lane(1, task("readyForReview", "needsReview", "Keep the chosen dates in CSV exports", 3)), ...others];
  if (scene() === "stopped") return [lane(1, task("interrupted", "stopped", "Keep the chosen dates in CSV exports", 3), { stopped: true }), ...others];
  if (scene() === "plan") return [lane(1, task("awaitingPlanApproval", "working", "Keep the chosen dates in CSV exports", 3, { attention: "planApproval", plan: PLAN })), ...others];
  return [lane(1, task("running", "working", "Keep the chosen dates in CSV exports", 3)), ...others];
}

const SAID = [
  { kind: "you", id: "y1", text: "The CSV export ignores the dates I picked. Keep them, and add a test for an empty range." },
  { kind: "agent", id: "a1", text: "The range is read in `ReportFilters`, but `exportRows` never gets it. I’ll pass it through and cover the empty case." },
  { kind: "tool", id: "t1", summary: "Read src/reports/export.ts", allowed: true, succeeded: true },
  { kind: "tool", id: "t2", summary: "Edit src/reports/export.ts", allowed: true, succeeded: true },
];
function known() {
  if (!lanes().length) return null;
  const thread = { id: id(1), cwd: "", projectName: "acme-web", instruction: SAID[0]!.text, items: SAID, earlier: 0, written: [], task: null, stopping: false, createdAt: Date.now() - 480_000, updatedAt: Date.now(), agent: "claudeCode", branch: "vix/csv-export-dates" };
  const requests = [{ folder: "~/code/acme-web", mode: "alwaysAsk", copy: null, thread: scene() === "away" ? { ...thread, task: { ...task("running", "working", "Keep the chosen dates in CSV exports", 6), isDraft: false, failure: null, model: null, plan: null, attention: null } } : thread }];
  if (scene() === "gone") requests.push({ ...requests[0]!, thread: { ...thread, id: id(3), instruction: "Try the new date picker" } });
  return { seen: Date.now() - 360_000, requests };
}

const DIFF = `--- a/src/reports/export.ts
+++ b/src/reports/export.ts
@@ -12,9 +12,13 @@ export interface ExportOptions {
 
-export async function exportRows(filters: Filters) {
-  const rows = await query(filters.account);
+export async function exportRows(filters: Filters, range: DateRange | null) {
+  const rows = await query(filters.account, range);
+  if (range && !rows.length) {
+    return emptyFile(range);
+  }
   return toCSV(rows);
 }
`;
const TEST = `--- /dev/null
+++ b/tests/export.test.ts
@@ -0,0 +1,5 @@
+import { exportRows } from "../src/reports/export";
+
+test("an empty range still says its dates", async () => {
+  expect(await exportRows(filters, june)).toContain("2026-06-01");
+});
`;
const FILES = { files: [{ path: "src/reports/export.ts", change: "modified", added: 6, removed: 2 }, { path: "tests/export.test.ts", change: "created", added: 5, removed: 0 }], truncated: false };

function answer(ask: RemoteAsk): unknown {
  switch (ask.ask) {
    case "diff": case "turnDiff": return FILES;
    case "fileDiff": case "turnFileDiff": return { diff: ask.path.startsWith("tests") ? TEST : DIFF };
    case "turns": return { turns: [{ number: 1, base: 0, atMs: at(6), files: FILES.files, filesChanged: 2, added: 11, removed: 2 }], current: 1 };
    case "rewind": return { turn: ask.turn, preview: ask.preview, restored: ["src/reports/export.ts"], kept: [], restoredCount: 1, keptCount: 0 };
    case "answer": hear("thread.questionResolved", { thread: id(1), question: ask.question }); return {};
    case "stop": setTimeout(() => hear("thread.task", { thread: id(1), ...task("cancelled", "stopped", "Keep the chosen dates in CSV exports", 0) }), 700); return {};
    default: return {};
  }
}

export function previewRemote(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "remote_connected": return connected ? [STUDIO] : [];
    case "remote_known": return args.machine === STUDIO ? known() : null;
    case "remote_check":
      if (args.machine === BOX) return { refused: "Agents run on Macs with Apple silicon that you own. build-box is another kind of machine, so it has terminals only.", ready: false, size: 0, folder: "" };
      return pause(150).then(() => ({ refused: null, ready: ready || !["setup", "sheet", "copying"].includes(scene() ?? ""), size: 31_400_000, folder: FOLDER }));
    case "remote_set_up": return (async () => {
      for (let percent = 0; percent < 100; percent += 4) {
        hear("remote.copying", { percent });
        await pause(scene() === "copying" ? (percent >= 60 ? 60_000 : 20) : 90);
      }
      ready = true;
      return { refused: null, ready, size: 31_400_000, folder: FOLDER };
    })();
    case "remote_connect":
      if (scene() === "away" && !connected) { connected = true; throw { reason: "remoteAway", message: "studio.local didn’t answer. Check that it’s awake and on the network." }; }
      connected = true;
      return { agents: scene() === "noagent" ? [] : [{ kind: "claudeCode", name: "Claude Code", version: "2.1.0", asksFirst: true }, { kind: "codex", name: "Codex", version: "0.90.0", asksFirst: true }], lanes: lanes() };
    case "remote_start": {
      const thread = String(args.thread);
      setTimeout(() => hear("thread.task", { thread, ...task("running", "working", String(args.instruction).slice(0, 60), 0, { files: 0, added: 0, removed: 0 }) }), 900);
      setTimeout(() => hear("thread.activity", { thread, kind: "narration", id: "n1", text: "I’ll look at the export first." }), 1600);
      return { branch: "vix/new", copy: "~/.vix-code/data/copies/new" };
    }
    case "remote_ask": return answer(args.ask as RemoteAsk);
    case "remote_disconnect": connected = false; return null;
    default: return null;
  }
}

export async function playRemote(store: Store) {
  const name = scene();
  if (!name) return;
  const [{ remoteStore }, { machineStore }] = await Promise.all([import("../remote/live.ts"), import("../terminal/live.ts")]);
  while (!document.querySelector("main")) await pause(50);
  await machineStore.load();
  if (name === "menu") { store.show({ kind: "new" }); return; }
  if (name === "linux") { store.show({ kind: "machine", id: BOX }); return; }
  store.show({ kind: "machine", id: STUDIO });
  await pause(500);
  if (name === "sheet") remoteStore.showSheet({ machine: STUDIO, what: "setUp" });
  if (name === "remove") remoteStore.showSheet({ machine: STUDIO, what: "remove" });
  if (name === "copying") void remoteStore.setUp(STUDIO);
  if (name === "start") remoteStore.setDraft(STUDIO, { folder: "~/code/acme-web", text: "Keep the chosen dates in CSV exports" });
  if (!["running", "plan", "review", "changes", "stopped", "away"].includes(name) || new URLSearchParams(location.search).has("list")) return;
  store.show({ kind: "remote", machine: STUDIO, thread: id(1) });
  if (name === "running") hear("thread.question", { thread: id(1), question: "00000000-0000-4000-8000-0000000000e1", summary: "Run `npm test -- export`", reason: "A command that isn’t in this project’s usual ones.", offersAlwaysAllow: true });
  if (name === "changes") {
    await pause(200);
    [...document.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((button) => button.textContent?.startsWith("Changes"))?.click();
  }
}
