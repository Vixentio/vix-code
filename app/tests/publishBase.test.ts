import assert from "node:assert/strict";
import { test } from "node:test";

import type { EngineStatus } from "../src/ipc.ts";
import { NOT_ON_WINDOWS, publishBaseHere, unavailable } from "../src/model/engineFeatures.ts";
import { checkedPublication } from "../src/model/publication.ts";
import {
  baseLine, baseSentence, baseToSend, chosenBase, isBranchName, keptBase, offersBaseChoice, parseBases,
} from "../src/model/publishBase.ts";
import type { StartPoint } from "../src/model/startPoint.ts";
import { createStore, type Ports } from "../src/store.ts";

const pull: StartPoint = { kind: "pull", number: 412, oid: "a".repeat(40) };
const branch: StartPoint = { kind: "branch", reference: "refs/remotes/origin/release-2" };

test("a branch name is plain data the engine takes, nothing else", () => {
  for (const good of ["main", "feature/stack-2", "release-1.4", "ü/ünïcode", "a+b_c", "x".repeat(244)]) {
    assert.equal(isBranchName(good), true, good);
  }
  for (const bad of [
    "", "-main", "HEAD", "@", "a..b", "a@{1}", "a b", "a\tb", "a\nb", "a\0", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b",
    "a/", "/a", "a//b", ".a", "a/.b", "a.lock", "a/b.lock/c", "a.", "a\u200Bb", "a\u202Eb", "a\u007F", "a\u0085",
    "x".repeat(245), "é".repeat(123),
  ]) {
    assert.equal(isBranchName(bad), false, JSON.stringify(bad));
  }
});

test("the engine's list keeps its order, drops what isn't a branch and repeats, and is bounded", () => {
  assert.deepEqual(parseBases(["feature/refunds", "main"]), ["feature/refunds", "main"]);
  assert.deepEqual(parseBases(["main", 7, "main", "a b", null, "dev"]), ["main", "dev"]);
  assert.equal(parseBases(Array.from({ length: 20 }, (_, i) => `b${i}`))?.length, 8);
  for (const nothing of [undefined, null, "main", {}, [], [1, "a b"]]) assert.equal(parseBases(nothing), undefined);
});

test("the choice is the person's pick while offered, else the engine's first", () => {
  const bases = ["feature/refunds", "main"];
  assert.equal(chosenBase(bases, undefined), "feature/refunds");
  assert.equal(chosenBase(bases, "main"), "main");
  assert.equal(chosenBase(bases, "dev"), "feature/refunds", "never a value the list doesn't offer");
  assert.equal(chosenBase(undefined, "main"), undefined);
  assert.equal(keptBase("main", bases), "main");
  assert.equal(keptBase("main", ["release-2"]), undefined, "a new list without the pick resets it");
  assert.equal(keptBase("main", undefined), undefined);
  assert.equal(keptBase(undefined, bases), undefined);
});

test("only an engine that takes a base is sent one, and is offered a choice only between two or more", () => {
  const bases = ["feature/refunds", "main"];
  assert.equal(baseToSend(bases, "main", true), "main");
  assert.equal(baseToSend(bases, undefined, true), "feature/refunds");
  assert.equal(baseToSend(["release-2"], undefined, true), "release-2");
  assert.equal(baseToSend(bases, "main", false), undefined);
  assert.equal(baseToSend(undefined, undefined, true), undefined);
  assert.equal(offersBaseChoice(bases, true), true);
  assert.equal(offersBaseChoice(bases, false), false);
  assert.equal(offersBaseChoice(["release-2"], true), false);
  assert.equal(offersBaseChoice(undefined, true), false);
});

test("the line names where it goes, and the pull request it stacks on only for its head branch", () => {
  const bases = ["feature/refunds", "main"];
  const stacked = baseLine(bases, undefined, pull, true)!;
  assert.deepEqual(stacked, { into: "feature/refunds", stackedOn: 412 });
  assert.equal(baseSentence(stacked), "Opens a pull request into feature/refunds (stacked on #412)");
  assert.equal(baseSentence(baseLine(bases, "main", pull, true)!), "Opens a pull request into main");
  // A pull request the person doesn't own offers only its base: no stack.
  assert.equal(baseSentence(baseLine(["main"], undefined, pull, true)!), "Opens a pull request into main");
  assert.equal(baseSentence(baseLine(["release-2"], undefined, branch, true)!), "Opens a pull request into release-2");
  assert.equal(baseSentence(baseLine(bases, undefined, branch, true)!), "Opens a pull request into feature/refunds");
  // One branch and no start point of its own (or the default): nothing to explain.
  assert.equal(baseLine(["main"], undefined, undefined, true), null);
  assert.equal(baseLine(["main"], undefined, { kind: "default" }, true), null);
  // Two offered still say where it goes, whatever the stored start.
  assert.equal(baseSentence(baseLine(bases, "main", undefined, true)!), "Opens a pull request into main");
  assert.equal(baseLine(bases, undefined, pull, false), null, "an older engine shows nothing");
  assert.equal(baseLine(undefined, undefined, pull, true), null);
  for (const line of [stacked, baseLine(bases, "main", pull, true)!]) assert.ok(!/[—!]/.test(baseSentence(line)));
});

test("the preflight's list rides on the publication, and its absence clears the last one", () => {
  const ready = { gitHubStatus: "ready", branch: "vixentio/x" };
  assert.deepEqual(checkedPublication({ ...ready, pullRequestBases: ["feature/refunds", "main"] }).bases, ["feature/refunds", "main"]);
  const without = checkedPublication(ready);
  assert.ok("bases" in without);
  assert.equal(without.bases, undefined);
});

test("Rust's word decides, and Windows withholds it with the rest of Publish", () => {
  const status = (word?: string) => ({ state: "ready", message: null, features: word ? { publishBaseRef: word } : {} }) as EngineStatus;
  assert.equal(publishBaseHere(status("available")), true);
  for (const word of ["platform", "engine", undefined]) assert.equal(publishBaseHere(status(word)), false);
  assert.equal(publishBaseHere(null), false);
  assert.equal(unavailable(status("platform"), "publishBaseRef"), "platform");
  assert.equal(NOT_ON_WINDOWS.publishBaseRef, "Choosing where a pull request goes isn’t available on Windows yet.");
});

// The store: what Publish sends, and when the pick resets.

const project = { id: "p1", name: "acme", root: "/work/acme" };
const planned = {
  status: "planned", title: "Refunds", summary: "Two agents.",
  agents: [
    { name: "API", responsibility: "implement", brief: "Support partial refunds.", depends_on: [], areas: ["payments"] },
    { name: "Dialog", responsibility: "implement", brief: "Add the dialog.", depends_on: [], areas: ["ui"] },
  ],
};

function harness(word: string | null, lists: (string[] | undefined)[]) {
  const sent: { base: string | undefined; args: number }[] = [];
  let preflights = 0;
  let id = 0;
  const engine = { state: "ready", message: null, reaper: "running", restart: null,
    features: { hosting: "available", publish: "available", move: "available", publishFollowUp: "available",
      ...(word ? { publishBaseRef: word } : {}) } } as EngineStatus;
  const ports: Ports = {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => engine,
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "plan-1", model: null, promptVersion: null, redactedSecrets: 0, proposal: planned }),
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `t${++id}`,
    now: () => 1000,
    publishing: {
      preflight: async () => {
        const list = lists[Math.min(preflights++, lists.length - 1)];
        return { gitHubStatus: "ready", branch: "vixentio/x", ...(list ? { pullRequestBases: list } : {}) };
      },
      recover: async () => {},
      publish: async (...args: unknown[]) => {
        sent.push({ base: args[2] as string | undefined, args: args.length });
        return { number: 7, url: "https://github.com/example/app/pull/7", branch: "vixentio/x" };
      },
      fileDiff: async (_, path) => ({ path, diff: "+x", added: 1, removed: 0 }),
      open: async () => {},
    },
  };
  return { ports, sent };
}

async function ready(word: string | null, lists: (string[] | undefined)[], start?: StartPoint) {
  const { ports, sent } = harness(word, lists);
  const store = createStore(ports);
  await store.load();
  const id = await store.startRequest(project, "Refund part of an order", "auto", true, undefined, undefined, start);
  await store.approveRequest(id);
  for (const thread of ["t2", "t3"]) store.notification("thread.task", { thread, status: "needsReview", files: 1 });
  await store.review(id);
  return { store, id, sent };
}

test("Publish sends the engine's first branch, or the person's pick, and nothing the list doesn't offer", async () => {
  const first = await ready("available", [["feature/refunds", "main"]], pull);
  assert.equal(first.store.get().requests[first.id]?.publication?.status, "ready");
  assert.deepEqual(first.store.get().requests[first.id]?.publication?.bases, ["feature/refunds", "main"]);
  first.store.choosePublishBase(first.id, "dev");
  assert.equal(first.store.get().requests[first.id]?.publication?.base, undefined, "a branch the engine didn't offer is ignored");
  await first.store.publish(first.id);
  assert.deepEqual(first.sent, [{ base: "feature/refunds", args: 3 }]);

  const picked = await ready("available", [["feature/refunds", "main"]], pull);
  picked.store.choosePublishBase(picked.id, "main");
  assert.equal(picked.store.get().requests[picked.id]?.publication?.base, "main");
  await picked.store.publish(picked.id);
  assert.equal(picked.sent[0]?.base, "main");
  // Once published, the pick is fixed.
  picked.store.choosePublishBase(picked.id, "feature/refunds");
  assert.equal(picked.store.get().requests[picked.id]?.publication?.base, "main");
});

test("a new preflight keeps the pick while it's offered and resets it when it isn't", async () => {
  const { store, id } = await ready("available", [["feature/refunds", "main"], ["feature/refunds", "main"], ["main"]], pull);
  store.choosePublishBase(id, "main");
  await store.checkPublish(id);
  assert.equal(store.get().requests[id]?.publication?.base, "main", "still offered");
  store.choosePublishBase(id, "feature/refunds");
  await store.checkPublish(id);
  const publication = store.get().requests[id]!.publication!;
  assert.deepEqual(publication.bases, ["main"]);
  assert.equal(publication.base, undefined, "no longer offered: back to the engine's first");
});

test("an older engine, or lanes started from HEAD, are sent no base and change nothing", async () => {
  const older = await ready(null, [["feature/refunds", "main"]], pull);
  older.store.choosePublishBase(older.id, "main");
  await older.store.publish(older.id);
  assert.deepEqual(older.sent, [{ base: undefined, args: 2 }], "the call is the one it always was");

  const head = await ready("available", [undefined]);
  assert.equal(head.store.get().requests[head.id]?.publication?.bases, undefined);
  await head.store.publish(head.id);
  assert.deepEqual(head.sent, [{ base: undefined, args: 2 }]);
});
