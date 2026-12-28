import assert from "node:assert/strict";
import { test } from "node:test";

import {
  forgetPrompt, HISTORY_KEY, HISTORY_LIMITS, looksSecret, parseHistory, promptsOf, rememberPrompt, searchPrompts, stepHistory, type PromptHistory,
} from "../src/model/promptHistory.ts";
import { createStore, type Ports } from "../src/store.ts";
import type { Project } from "../src/ipc.ts";

const texts = (history: PromptHistory, project = "p1") => promptsOf(history, project).map((entry) => entry.text);

test("sent words are kept per project, newest first, once each", () => {
  let history: PromptHistory = {};
  history = rememberPrompt(history, "p1", "  Fix the login page \n", 1);
  history = rememberPrompt(history, "p1", "Add a test", 2);
  history = rememberPrompt(history, "p2", "Elsewhere", 3);
  history = rememberPrompt(history, "p1", "Fix the login page", 4);
  assert.deepEqual(texts(history), ["Fix the login page", "Add a test"]);
  assert.deepEqual(texts(history, "p2"), ["Elsewhere"]);
  assert.equal(rememberPrompt(history, "p1", "   ", 5), history, "blank words are nothing to bring back");
});

test("words that hold a password or key are never kept", () => {
  const history: PromptHistory = {};
  // Put together here, so no scanner of this repository reads a key in it.
  for (const secret of [
    ["sk", "ant", "api03", "a".repeat(40)].join("-"), "ghp_" + "A1b2".repeat(9), "AKIA" + "ABCDEFGHIJ234567", "xoxb-" + "1234567890-abcdefghij",
    "-----BEGIN RSA PRIVATE " + "KEY-----", "eyJ" + "hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0." + "x".repeat(24), "DB_PASSWORD=" + "hunter2hunter2",
    "Authorization: Bearer " + "abcdef0123456789abcdef", "postgres://admin:" + "s3cretpw@db.example.test/app", "sk_live_" + "a1B2c3D4e5F6g7H8",
  ]) {
    assert.equal(looksSecret(`Use ${secret} for staging`), true, secret.slice(0, 12));
    assert.equal(rememberPrompt(history, "p1", `Use ${secret} for staging`, 1), history);
  }
  for (const plain of ["Rename the password field to passphrase", "Why does the token expire?", "Read config/app.yaml and fix the api_key lookup",
    "Set PASSWORD=$PASSWORD in the script", "The password: field needs a label", "Look at https://example.test/docs?x=1"]) {
    assert.equal(looksSecret(plain), false, plain);
  }
});

test("history is bounded: per project, by length and in all", () => {
  let history: PromptHistory = {};
  for (let i = 0; i < HISTORY_LIMITS.perProject + 20; i += 1) history = rememberPrompt(history, "p1", `Request ${i}`, i);
  assert.equal(texts(history).length, HISTORY_LIMITS.perProject);
  assert.equal(texts(history)[0], `Request ${HISTORY_LIMITS.perProject + 19}`);
  assert.equal(rememberPrompt(history, "p1", "x".repeat(HISTORY_LIMITS.length + 1), 1), history);
  const long = "y".repeat(HISTORY_LIMITS.length - 10);
  let big: PromptHistory = {};
  for (let i = 0; i < 40; i += 1) big = rememberPrompt(big, `p${i % 4}`, `${i} ${long}`, i);
  const total = Object.values(big).flat().reduce((sum, entry) => sum + entry.text.length, 0);
  assert.ok(total <= HISTORY_LIMITS.total, `${total}`);
  assert.equal(texts(big, "p3")[0]!.startsWith("39 "), true, "the newest stay");
});

test("what's read back is checked, and anything else is no history", () => {
  const history = rememberPrompt({}, "p1", "Fix it", 1);
  assert.deepEqual(parseHistory(JSON.stringify(history)), history);
  for (const bad of [null, "", "{", "[]", "3", JSON.stringify({ p1: "x" }), JSON.stringify({ p1: [{ text: 3, at: 1 }, { text: "", at: 1 }] })]) {
    assert.deepEqual(parseHistory(bad), {});
  }
});

test("Up walks back from an empty box and Down comes forward again", () => {
  const list = [{ text: "newest", at: 3 }, { text: "older", at: 2 }, { text: "oldest", at: 1 }];
  const at = (text: string) => ({ text, start: text.length, end: text.length });
  const first = stepHistory(list, null, at(""), -1);
  assert.deepEqual(first, { index: 0, text: "newest" });
  assert.deepEqual(stepHistory(list, 0, at("newest"), -1), { index: 1, text: "older" });
  assert.deepEqual(stepHistory(list, 2, at("oldest"), -1), { index: 2, text: "oldest" }, "it stops at the oldest");
  assert.deepEqual(stepHistory(list, 1, at("older"), 1), { index: 0, text: "newest" });
  assert.deepEqual(stepHistory(list, 0, at("newest"), 1), { index: null, text: "" }, "and back to the empty box");
  // Words of one's own, an edited line, or a caret moved into it: the arrow is the field's.
  assert.equal(stepHistory(list, null, at("draft"), -1), null);
  assert.equal(stepHistory(list, 0, at("newest!"), -1), null);
  assert.equal(stepHistory(list, 0, { text: "newest", start: 2, end: 2 }, -1), null);
  assert.equal(stepHistory(list, null, at(""), 1), null);
  assert.equal(stepHistory([], null, at(""), -1), null);
});

test("the list finds every word, in any order and case", () => {
  const list = [{ text: "Fix the Login page", at: 3 }, { text: "Add a login test", at: 2 }, { text: "Bump React", at: 1 }];
  assert.deepEqual(searchPrompts(list, "login").map((e) => e.at), [3, 2]);
  assert.deepEqual(searchPrompts(list, "test LOGIN").map((e) => e.at), [2]);
  assert.deepEqual(searchPrompts(list, "  ").map((e) => e.at), [3, 2, 1]);
  assert.deepEqual(searchPrompts(list, "nothing"), []);
});

test("one prompt can be forgotten, or a project's all", () => {
  let history = rememberPrompt(rememberPrompt({}, "p1", "One", 1), "p1", "Two", 2);
  assert.deepEqual(texts(forgetPrompt(history, "p1", "One")), ["Two"]);
  history = forgetPrompt(history, "p1");
  assert.deepEqual(history, {});
});

const project: Project = { id: "p1", name: "Shop", root: "/shop" };

function ports(change: Partial<Ports> = {}): Ports & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  let id = 0, projects = [project];
  return {
    kept,
    preferences: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); } },
    accountState: async () => ({ signedIn: true, userId: "u1", email: null }), signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => projects,
    removeProject: async (gone: string) => { projects = projects.filter((each) => each.id !== gone); }, workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "i", model: null, promptVersion: null, redactedSecrets: 0, proposal: { status: "one_agent", summary: "One.", agents: [] } }),
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}),
    newID: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`, now: () => ++id, ...change,
  } as Ports & { kept: Map<string, string> };
}

test("the store keeps history on this computer and reads it at launch", () => {
  const fake = ports();
  const store = createStore(fake);
  store.prompts.remember("p1", "Fix the login page");
  assert.deepEqual(texts(store.get().prompts), ["Fix the login page"]);
  assert.deepEqual(parseHistory(fake.kept.get(HISTORY_KEY) ?? null), store.get().prompts);
  assert.deepEqual(texts(createStore(fake).get().prompts), ["Fix the login page"]);
  store.prompts.forget("p1");
  assert.deepEqual(store.get().prompts, {});
});

test("a request the secret check stopped, here or at the planner, is forgotten", async () => {
  const stopped = createStore(ports({ start: async () => { throw { reason: "attachmentSecrets", message: "A file looks like it holds a key." }; } }));
  await stopped.load();
  stopped.prompts.remember("p1", "Use the attached config");
  await stopped.startRequest(project, "Use the attached config", "auto");
  assert.deepEqual(stopped.get().prompts, {});

  const redacted = createStore(ports({
    planRequest: async () => ({ interactionId: "i", model: null, promptVersion: null, redactedSecrets: 1, proposal: { status: "one_agent", summary: "One.", agents: [] } }),
  }));
  await redacted.load();
  redacted.prompts.remember("p1", "Log in with that thing");
  await redacted.startRequest(project, "Log in with that thing", "auto");
  assert.deepEqual(redacted.get().prompts, {});
});

test("a removed project's history stays for when it's back", async () => {
  const store = createStore(ports());
  await store.load();
  store.prompts.remember("p1", "Fix it");
  store.askRemoveProject("p1");
  assert.equal(await store.confirmRemoveProject(), true);
  assert.deepEqual(Object.keys(store.get().prompts), ["p1"]);
});
