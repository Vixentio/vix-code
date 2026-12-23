import assert from "node:assert/strict";
import { test } from "node:test";

import type { Environment } from "../src/model/environment.ts";
import type { Request } from "../src/model/request.ts";
import { listedOf, runningCount, runningLanes, type Listed } from "../src/model/running.ts";
import { createRunning, EMPTY_RUNNING, type RunningState } from "../src/runningStore.ts";
import type { Ports, State } from "../src/store.ts";

const request = (id: string, updatedAt: number, threads: string[]) =>
  ({ id, updatedAt, lanes: threads.map((threadId) => ({ id: threadId, threadId, name: threadId })) }) as unknown as Request;
const row = (change: Partial<Listed>): Listed => ({ lane: "t1", tab: null, title: null, process: "node", ports: [], ours: false, ...change });
const env = (state: Environment["state"], port: number): Environment => ({ state, port, configured: true });

test("each lane says its dev server, its terminals' commands and what else listens in its copy", () => {
  const lanes = runningLanes(
    { a: request("a", 1, ["t1"]), b: request("b", 2, ["t2", "t3"]) },
    { t1: env("running", 41_000), t3: env("stopped", 41_020) },
    [
      row({ ours: true, ports: [41_000, 41_001] }),
      row({ tab: "tab", title: "Storybook", ports: [6006] }),
      row({ lane: "t2", ports: [3000] }),
      row({ lane: "t3", ours: true, ports: [41_020] }),
      row({ lane: "gone", ports: [1] }),
    ],
  );
  assert.deepEqual(lanes.map((l) => [l.lane.threadId, l.items.map((i) => [i.kind, i.name, i.stoppable, i.tab])]), [
    ["t2", [["other", "node", false, null]]],
    // Its dev server is stopped, so what listens on its port is something else.
    ["t3", [["other", "node", false, null]]],
    ["t1", [["server", "Dev server", true, null], ["command", "Storybook", true, "tab"]]],
  ]);
  assert.equal(lanes[0]!.items[0]!.detail, "Not started by Vix Code");
  assert.equal(runningCount(lanes), 4);
});

test("what the core answers is checked", () => {
  assert.deepEqual(listedOf([{ lane: "t1", tab: "x", title: "Dev", process: "vite", ports: [80, 0, "1", 70_000], ours: true }, null, { lane: 1 }]),
    [{ lane: "t1", tab: "x", title: "Dev", process: "vite", ports: [80], ours: true }]);
  assert.deepEqual(listedOf("no"), []);
});

function harness(api: object) {
  const state = { running: EMPTY_RUNNING } as { running: RunningState };
  const store = createRunning({ running: api } as unknown as Ports, () => state as State, (change) => { state.running = { ...state.running, ...change }; },
    (error) => error as { reason: string; message: string });
  return { state, store };
}

test("Stop names only the tab, and is done when the list no longer has it", async () => {
  let listed = [row({ tab: "tab", title: "Dev" })];
  const stopped: string[] = [];
  const { state, store } = harness({ list: async () => listed, stop: async (tab: string) => { stopped.push(tab); listed = []; } });
  await store.load();
  await store.stop("tab");
  assert.deepEqual([stopped, state.running.listed, state.running.stopping, state.running.problem], [["tab"], [], [], null]);
});

test("a refused Stop or Open says why", async () => {
  const { state, store } = harness({ list: async () => [], stop: async () => { throw { reason: "terminalNotFound", message: "That terminal isn't open any more." }; },
    open: async () => { throw { reason: "portClosed", message: "Nothing in this lane listens on that port any more." }; } });
  await store.stop("tab");
  assert.equal(state.running.problem, "That terminal isn't open any more.");
  await store.open("t1", 80);
  assert.match(state.running.problem!, /Nothing in this lane/);
});
