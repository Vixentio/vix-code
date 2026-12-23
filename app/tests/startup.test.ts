import assert from "node:assert/strict";
import { test } from "node:test";

import { runStartup, type Startup } from "../src/startup.ts";

function setup() {
  const states: Startup[] = [];
  let fire: (() => void) | undefined;
  const clock = {
    setTimeout(callback: TimerHandler, delay?: number) {
      assert.equal(delay, 10_000);
      if (typeof callback === "function") fire = () => callback();
      return 1;
    },
    clearTimeout() { fire = undefined; },
  };
  return { clock, states, show: (state: Startup) => states.push(state), expire: () => fire?.() };
}

test("one deadline follows the pending call, and a slow startup can still finish", async () => {
  const { clock, show, states, expire } = setup();
  let finishEngine!: () => void;
  let finishCore!: () => void;
  const engine = new Promise<void>((resolve) => { finishEngine = resolve; });
  const core = new Promise<void>((resolve) => { finishCore = resolve; });
  const done = runStartup(async (wait) => {
    await wait("engine", () => engine);
    await wait("core", () => core);
  }, show, clock);
  assert.equal(states.length, 0);
  expire();
  assert.equal(states[0]?.kind === "waiting" && states[0].message, "Waiting for the engine…");
  finishEngine();
  await engine;
  assert.equal(states[1]?.kind === "waiting" && states[1].message, "Waiting for the core…");
  finishCore();
  await done;
  expire();
  assert.deepEqual(states.at(-1), { kind: "ready" });
});

test("a rejected start-up call stops the sequence and cancels the deadline", async () => {
  const { clock, show, states, expire } = setup();
  const error = new Error("Unavailable");
  await runStartup(async (wait) => {
    await wait("core", () => Promise.reject(error));
    assert.fail("ran the next call");
  }, show, clock);
  expire();
  assert.deepEqual(states, [{ kind: "failed", error }]);
});
