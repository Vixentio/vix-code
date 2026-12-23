import assert from "node:assert/strict";
import { test } from "node:test";

import { workerTask } from "../src/model/worker.ts";

const lane = (id: string, brief: string, areas: string[] = []) => ({ id, brief, areas });

test("each agent of a planned request is headed by its brief; a one-agent request has none", () => {
  const api = lane("api", "Support partial refunds.\n\nKeep full refunds working.", ["payments", " "]);
  const request = { lanes: [api, lane("dialog", "Add a refund dialog.")] } as never;
  assert.deepEqual(workerTask(request, api), {
    line: "Support partial refunds. Keep full refunds working.", brief: "Support partial refunds.\n\nKeep full refunds working.", areas: ["payments"],
  });
  assert.equal(workerTask({ lanes: [api] } as never, api), null);
  assert.equal(workerTask({ lanes: [lane("main", "x"), api] } as never, lane("main", "x")), null);
  assert.equal(workerTask(request, lane("x", "  ")), null);
  assert.equal(workerTask(undefined, api), null);
});

test("a coordinator's lane is headed by what the coordinator gave it, as its only lane too", () => {
  const thread = { items: [{ kind: "you", id: "t:you:0", text: "Add the routes.", from: "coordinator" }] };
  const routes = { ...lane("t", "Add the routes."), thread } as never;
  assert.deepEqual(workerTask({ lanes: [routes] } as never, routes), { line: "Add the routes.", brief: "Add the routes.", areas: [], from: "coordinator" });
});

test("a race's lanes have no plan to quote: each ran the request itself, so no header", () => {
  const one = lane("race-1", "Fix the hover.");
  const two = lane("race-2", "Fix the hover.");
  assert.equal(workerTask({ lanes: [one, two], race: { lanes: 2 } } as never, one), null);
  assert.equal(workerTask({ lanes: [one, two], race: { lanes: 2, winner: "race-1" } } as never, one), null);
});
