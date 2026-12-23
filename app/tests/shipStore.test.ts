import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore, type Ports } from "../src/store.ts";
import { HEAD, page, thread } from "./pullFixtures.ts";
import type { Snapshot } from "../src/model/restore.ts";

const project = { id: "p1", name: "web", root: "/work/web" };
const pull = { number: 128, url: page().url, branch: page().head!, head: HEAD };
const next = "c".repeat(40);
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

async function fixture(options: { auto?: boolean; moved?: boolean; manual?: boolean; blocked?: boolean } = {}) {
  let calls = 0, reads = 0, saved: Snapshot | undefined;
  const ports = {
    now: () => 100, newID: () => "t1", start: async () => ({}), steer: async () => ({}),
    saveRequests: async (snapshot: Snapshot) => { saved = snapshot; },
    restoreRequests: async () => ({ saved, lanes: {} }),
    publishing: {
      preflight: async () => ({ gitHubStatus: "ready", branch: pull.branch, requiredChecks: ["unit"],
        blocker: calls && options.blocked ? "signed_out" : null, pullRequest: calls ? pull : undefined,
        files: [{ path: "x.ts", change: "modified", added: 1, removed: 0 }] }),
      publish: async (...args: unknown[]) => {
        if (calls++) {
          assert.deepEqual(args[3], { url: pull.url, head: HEAD });
          return { ...pull, head: next };
        }
        return pull;
      },
    },
    github: {
      writers: async (_url: string, logins: string[]) => logins,
      page: async () => {
        reads++;
        return page({ headSha: calls > 1 ? next : options.moved && reads > 1 ? "d".repeat(40) : HEAD, threads: calls > 1 ? [] : [thread()] });
      },
    },
  } as unknown as Ports;
  const store = createStore(ports);
  await store.restore();
  store.engineStatus({ state: "ready", message: null, features: { publishFollowUp: "available" } });
  const id = await store.startThread(project, "Refund", "auto");
  const task = (status: string) => store.notification("thread.task", { thread: id, status, files: 1, state: status === "complete" ? "accepted" : "readyForReview" });
  task("needsReview");
  await store.review(id);
  await store.publish(id);
  task("complete");
  store.ships.start(pull.url, id, { method: "squash", mergeWhenReady: false, publishRounds: options.auto }, HEAD);
  await flush();
  assert.equal(store.get().ships[pull.url]?.rounds, 1);
  if (options.manual) await store.steer(id, "Make another change");
  task("needsReview");
  return { store, ports, calls: () => calls, reads: () => reads };
}

test("Ship it publishes its own fix with consent and continues from the new head", async () => {
  for (const options of [{}, { auto: true, manual: true }, { auto: true, blocked: true }, { auto: true, moved: true }, { auto: true }]) {
    const { store, calls } = await fixture(options);
    try {
      store.ships.check(pull.url);
      await flush();
      const ship = store.get().ships[pull.url]!;
      if (options.moved) assert.equal(ship.phase, "stopped");
      const allowed = options.auto && !options.manual && !options.blocked && !options.moved;
      assert.equal(calls(), allowed ? 2 : 1);
      if (allowed) {
        assert.equal(ship.expectedHead, next);
        store.ships.check(pull.url);
        await flush();
        assert.equal(store.get().ships[pull.url]?.phase, "ready");
      }
    } finally {
      store.dispose();
    }
  }
});

test("a saved round is inert until Resume and keeps its head, consent and round limit", async () => {
  const { store, ports, reads } = await fixture({ auto: true });
  await new Promise(resolve => setTimeout(resolve, 350));
  store.dispose();
  const reopened = createStore(ports);
  try {
    await reopened.restore();
    const ship = reopened.get().ships[pull.url];
    assert.equal(ship?.phase, "paused");
    assert.equal(ship?.rounds, 1);
    assert.equal(ship?.expectedHead, HEAD);
    assert.equal(ship?.settings.publishRounds, true);
    reopened.ships.check(pull.url);
    assert.equal(reads(), 1);
    reopened.ships.resume(pull.url);
    await flush();
    assert.ok(reads() > 1);
  } finally {
    reopened.dispose();
  }
});

test("Resume continues an interrupted round once and checks the head before restarting the lane", async () => {
  for (const moved of [false, true]) {
    const { store, ports } = await fixture({ auto: true, moved });
    const resumed: string[] = [];
    ports.resume = async thread => { resumed.push(thread); return {}; };
    store.notification("thread.task", { thread: "t1", files: 1, status: "stopped", state: "interrupted" });
    await new Promise(resolve => setTimeout(resolve, 350));
    store.dispose();
    const reopened = createStore(ports);
    try {
      await reopened.restore();
      assert.deepEqual(resumed, []);
      reopened.ships.resume(pull.url);
      await flush();
      reopened.ships.check(pull.url);
      await flush();
      assert.deepEqual(resumed, moved ? [] : ["t1"]);
      assert.equal(reopened.get().ships[pull.url]?.rounds, 1);
    } finally {
      reopened.dispose();
    }
  }
});

test("turning off automatic publishing during preflight keeps the change in Review", async () => {
  const { store, calls, ports } = await fixture({ auto: true });
  try {
    const preflight = ports.publishing!.preflight;
    ports.publishing!.preflight = async threads => {
      store.ships.settings(pull.url, { mergeWhenReady: false, method: "squash", publishRounds: false });
      return preflight(threads);
    };
    store.ships.check(pull.url);
    await flush();
    assert.equal(calls(), 1);
    assert.equal(store.get().ships[pull.url]?.phase, "waiting");
  } finally {
    store.dispose();
  }
});

test("the team must explicitly allow publishing without teammate review", async () => {
  const project = "b87ef012-d640-42cd-ba15-1c7b59d57217";
  for (const required of [undefined, true, false]) {
    const { store, calls, ports } = await fixture({ auto: true });
    try {
      store.get().requests.t1!.localTeam = { share: "share", project, teamTitle: "Acme", name: "web", status: "shared" };
      store.get().account = { signedIn: true, userId: "u1", email: null };
      ports.sharing = async action => {
        if (action === "agentChangeSettings") return { settings: { project } };
        if (action === "reviewRuleRead" && required !== undefined) return { rule: { project, teammateReviewRequired: required } };
        throw new Error("Unavailable");
      };
      store.ships.check(pull.url);
      await flush();
      assert.equal(calls(), required === false ? 2 : 1);
    } finally {
      store.dispose();
    }
  }
});

test("Keep it moving asks the engine for the team's review of the very result it would push", async () => {
  const project = "b87ef012-d640-42cd-ba15-1c7b59d57217";
  for (const [state, pushes] of [["approved", true], ["notRequired", true], ["waiting", false], ["changes", false], ["offline", false]] as const) {
    const { store, calls, ports } = await fixture({ auto: true });
    try {
      store.engineStatus({ state: "ready", message: null, features: { publishFollowUp: "available", macReview: "available" } });
      store.get().requests.t1!.localTeam = { share: "share", project, teamTitle: "Acme", name: "web", status: "shared" };
      store.get().account = { signedIn: true, userId: "u1", email: null };
      const asked: string[] = [];
      ports.publishing!.review = async (thread) => {
        asked.push(thread);
        if (state === "offline") throw { reason: "reviewOffline", message: "Vix Code can’t reach Vixentio." };
        return { thread, state };
      };
      // The project's switch says review is required: the engine's answer about this result decides instead.
      ports.sharing = async () => { throw new Error("Not asked"); };
      store.ships.check(pull.url);
      await flush();
      assert.equal(calls(), pushes ? 2 : 1, state);
      assert.deepEqual([...new Set(asked)], ["t1"]);
      if (!pushes) assert.equal(store.get().ships[pull.url]?.phase, "stopped");
      if (state === "changes") assert.match(store.get().ships[pull.url]?.words ?? "", /asked for changes/);
    } finally {
      store.dispose();
    }
  }
});
