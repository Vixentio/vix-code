// `?preview=review&app=…`: what becomes of four agents' work once they are done (model/finish.ts), a scene for each step.
//   joining | checking | settling | fixing: that step, and it stays there
//   ready: all of it, as it goes · settled: the same after two of them changed one file
//   asks: two changes that can't both hold · broken: a check nobody could fix · offline: no packages · stopped
//   failed: one agent failed and another waits for it · left: the person went on without it

import type { Store } from "../store.ts";

type Play = (thread: string, steps: [number, string, Record<string, unknown>][]) => void;
export const FINISH_SCENES = ["joining", "checking", "settling", "fixing", "ready", "settled", "asks", "broken", "offline", "stopped", "failed", "left"] as const;

const CONFLICT = { reason: "baseConflict", message: "The changes conflict.", files: ["src/lib/refunds.ts"] };
const LINES = ["src/orders/RefundDialog.test.tsx", "  × asks for an amount up to what is left", "    expected 48.20, received 482.00", "Tests  1 failed | 46 passed"];
let runs = 0;

export function finishRun(scene: string | null, app: string, play: Play): Promise<{ server: boolean; kept: string[] }> {
  runs += 1;
  const lane = { copy: "/preview/finished", port: 41_090, preview: "http://127.0.0.1:41090" };
  const again = runs > 1;
  if (scene === "joining" || scene === "stopped") return new Promise(() => undefined);
  if ((scene === "settling" || scene === "asks" || scene === "settled") && (!again || scene === "asks")) return Promise.reject(CONFLICT);
  const check = (name: string, role: string, state: string, seconds?: number, lines?: string[]) => ({ name, role, state, ...(seconds ? { seconds } : {}), ...(lines ? { lines } : {}) });
  if (scene === "offline") {
    play(app, [[0, "environment.state", { ...lane, state: "starting", step: "installing" }], [300, "request.checks", { app, done: true, checks: [check("npm run typecheck", "typecheck", "notRun"), check("npm test", "test", "notRun")] }],
      [320, "environment.state", { ...lane, state: "failed", lines: ["npm error code ENOTFOUND", "npm error network request to https://registry.npmjs.org/vite failed"] }]]);
    return Promise.resolve({ server: true, kept: [] });
  }
  play(app, [[0, "environment.state", { ...lane, state: "starting" }], [250, "environment.state", { ...lane, state: "running" }],
    [120, "request.checks", { app, done: false, checks: [check("npm run typecheck", "typecheck", "passed", 3.4), check("npm test", "test", "running")] }]]);
  const bad = scene === "fixing" || scene === "broken";
  if (scene !== "checking") play(app, [[600, "request.checks", { app, done: true, checks: [check("npm run typecheck", "typecheck", "passed", 3.4), bad ? check("npm test", "test", "failed", 11.2, LINES) : check("npm test", "test", "passed", 11.2), check("npm run build", "build", "passed", 6.1)] }]]);
  return Promise.resolve({ server: true, kept: [] });
}

/** What the final pass does in these scenes: it works on, or ends with or without a change. */
export function finalPassPlays(scene: string | null, thread: string, task: (status: string, more?: Record<string, unknown>) => Record<string, unknown>, play: Play) {
  const says = scene === "asks" ? "Two agents disagree about what a refund may be. The dialog stops at **what is left to refund**; the API also takes more, as goodwill.\n\nWhich should it be?"
    : scene === "broken" ? "The test expects cents and the dialog sends euros. Changing either would change what the other agents agreed on, so I left both."
      : "Both additions to `src/lib/refunds.ts` stay: the API’s rounding and the dialog’s limit now use the same helper.";
  const ends = scene === "asks" || scene === "broken" || scene === "settled";
  play(thread, [[0, "thread.task", task("applying")], [30, "thread.activity", { kind: "narration", text: "I’ll look at what the agents changed in the same place." }],
    ...(ends ? [[400, "thread.activity", { kind: "narration", text: says }], [420, "thread.task", task("needsReview", { task: thread, state: "readyForReview", ...(scene === "settled" ? { files: 1, added: 9, removed: 4 } : { files: 0, added: 0, removed: 0 }) })]] as [number, string, Record<string, unknown>][] : [])]);
}

/** `failed` and `left`: the first agent fails, the two that don't need it are done, and the last waits for it (`left`: it starts, and is
 *  done after a few seconds). */
export async function oneFailed(store: Store, id: string, scene: string | null, task: (status: string, more?: Record<string, unknown>) => Record<string, unknown>): Promise<boolean> {
  if (scene !== "failed" && scene !== "left") return false;
  const [first, ...others] = store.get().requests[id]!.lanes;
  const done = (thread: string, text: string) => {
    store.notification("thread.activity", { thread, kind: "narration", text });
    store.notification("thread.task", { thread, ...task("needsReview", { task: thread, state: "readyForReview", files: 1, added: 18, removed: 4 }) });
  };
  done(others[0]!.threadId, "Support can pick items or type an amount.");
  done(others[1]!.threadId, "Rounding is covered for every EU rate we charge.");
  store.notification("thread.activity", { thread: first!.threadId, kind: "narration", text: "I’ll extend the refund endpoint." });
  // Vix Code tries it once more by itself, and it fails the same way.
  for (const status of ["failed", "applying", "failed"]) {
    store.notification("thread.task", { thread: first!.threadId, ...task(status, status === "failed" ? { state: "failed", failure: { code: "agentExited", message: "The agent stopped before it was done." } } : {}) });
  }
  if (scene === "failed") return true;
  store.goOnWithout(id, first!.id);
  setTimeout(() => done(others[2]!.threadId, "The email shows the refunded items and the new total."), 8000);
  return true;
}
