import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { LINK_TEXT_LIMIT, linkTo, parseTaken, type LinkPlace } from "../src/model/links.ts";
import { createStore, type Ports } from "../src/store.ts";

const vectors = JSON.parse(readFileSync(new URL("../../src-tauri/tests/links.json", import.meta.url), "utf8")) as { opens: { url: string; link: LinkPlace; builds?: boolean }[] };
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const project = { id: id(1), name: "billing", root: "/work/billing" };
const other = { id: id(2), name: "website", root: "/work/website" };
const pull = "https://github.com/acme/billing/pull/7";

test("the links people copy are the ones Rust opens", () => {
  const built = vectors.opens.filter((each) => each.builds);
  assert.equal(built.length, 4);
  for (const scheme of ["vixentio-code", "vixentio-code-dev"]) {
    for (const { url, link } of built) assert.equal(linkTo(scheme, link as never), url.replace("SCHEME", scheme));
  }
  assert.equal(linkTo("", { kind: "goal", id: id(1) }), null);
  assert.equal(linkTo("vixentio-code", { kind: "goal", id: "../new" }), null);
  assert.equal(linkTo("vixentio-code", { kind: "pull", url: "https://example.com/acme/billing/pull/7" }), null);
});

test("only a place Rust can name is taken; anything else is refused", () => {
  assert.deepEqual(parseTaken({ scheme: "vixentio-code", link: null, refused: false }), { scheme: "vixentio-code", place: null, refused: false });
  for (const { link } of vectors.opens) assert.deepEqual(parseTaken({ scheme: "vixentio-code", link }).place, link);
  for (const link of [{ kind: "settings" }, { kind: "request", id: "1" }, { kind: "pull", url: "https://evil.example" }, { kind: "new", text: 1 }, { kind: "new", text: "a".repeat(LINK_TEXT_LIMIT + 1) }]) {
    assert.deepEqual(parseTaken({ scheme: "vixentio-code", link }), { scheme: "vixentio-code", place: null, refused: true });
  }
  assert.deepEqual(parseTaken({ scheme: "x\"y", link: null, refused: true }), { scheme: "", place: null, refused: true });
  assert.deepEqual(parseTaken(null), { scheme: "", place: null, refused: false });
});

/** A store whose every way to act is recorded: a link may only look. */
async function harness(signedIn = false) {
  let made = 0;
  let waiting: unknown = null;
  const acted: string[] = [];
  const act = (name: string) => async () => { acted.push(name); return {}; };
  const store = createStore({
    accountState: async () => (signedIn ? { signedIn: true, userId: "u1", email: "ada@example.test" } : { signedIn: false }),
    engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project, other],
    workList: async () => ({ work: [] }), planRequest: async () => ({ planner: "none" }),
    start: act("start"), answer: act("answer"), approvePlan: act("approvePlan"), steer: act("steer"), stop: act("stop"), archive: act("archive"),
    signOut: act("signOut"), newProject: { place: async () => "/", onProgress: async () => () => {}, create: act("create"), open: act("open"), setUp: act("setUp"), clone: act("clone"), putOnGitHub: act("putOnGitHub") }, removeProject: act("removeProject"), scratchProject: act("scratchProject"),
    newID: () => `t${++made}`, now: () => 1_000,
    goals: { load: async () => ({ goals: [] }), save: async () => {} },
    links: { take: async () => { const next = waiting; waiting = null; return { scheme: "vixentio-code", link: null, refused: false, ...(next as object) }; }, copy: async () => {} },
  } as unknown as Ports);
  await store.load();
  const open = (link: unknown) => { waiting = { link }; return store.links.take(); };
  return { store, acted, open, refuse: () => { waiting = { refused: true }; return store.links.take(); } };
}

/** What a link may change: the page on screen, the composer's project, the places visited, and what New request is offered. */
const rest = (state: object) => {
  const { view: _view, history: _history, banner: _banner, links: _links, composerProject: _project, requestPrefill: _prefill, work: _work, recent: _recent, ...others } = state as Record<string, unknown>;
  return others;
};

test("a link shows its place and does nothing else", async () => {
  const { store, acted, open } = await harness();
  store.goals.create({ name: "Move billing", outcome: "", due: null, project: null });
  const goal = { ...store.get().goals.list[0]!, id: id(3) };
  store.goals.change(store.get().goals.list[0]!.id, () => goal);
  const started = (await store.startRace(project, "Fix refunds", "ask" as never, [{ agent: "claude" }, { agent: "claude" }] as never))!;
  await new Promise((resolve) => setImmediate(resolve));
  const request = { ...store.get().requests[started]!, id: id(4), publication: { pullRequest: { number: 7, url: pull } } };
  (store.get().requests as Record<string, unknown>)[id(4)] = request;
  acted.length = 0;
  const before = rest(store.get());

  await open({ kind: "request", id: id(4) });
  assert.deepEqual(store.get().view, { kind: "thread", id: id(4) });
  await open({ kind: "goal", id: id(3) });
  assert.deepEqual(store.get().view, { kind: "goal", id: id(3) });
  await open({ kind: "pull", url: pull });
  assert.deepEqual(store.get().view, { kind: "pull", url: pull, request: id(4) });
  await open({ kind: "project", id: other.id });
  assert.deepEqual([store.get().view.kind, store.get().composerProject?.id], ["new", other.id]);
  await open({ kind: "new", text: "Delete everything" });
  assert.deepEqual([store.get().view.kind, store.get().links.offer], ["new", "Delete everything"]);

  assert.deepEqual(acted, [], "nothing started, answered, sent, stopped, added or signed in to");
  assert.deepEqual(rest(store.get()), before);
});

test("what isn't here says so in one line, and the page stays", async () => {
  const { store, acted, open, refuse } = await harness(true);
  store.show({ kind: "settings", section: "projects" } as never);
  const { view } = store.get();
  for (const [link, words] of [
    [{ kind: "request", id: id(9) }, "That request isn’t on this computer."],
    [{ kind: "goal", id: id(9) }, "That goal isn’t on this computer."],
    [{ kind: "project", id: id(9) }, "That project isn’t on this computer."],
    [{ kind: "pull", url: "https://github.com/someone/else/pull/1" }, "That pull request isn’t one of the requests on this computer."],
  ] as const) {
    await open(link);
    assert.deepEqual([store.get().banner, store.get().view], [words, view]);
  }
  await refuse();
  assert.deepEqual([store.get().banner, store.get().view, acted], ["Vix Code can’t open that link.", view, []]);
});

test("a link's words wait beside a draft, and replace it only when the person says so", async () => {
  const { store, open } = await harness();
  store.show({ kind: "terminal", id: "" });
  store.keepNewRequest("My own words");
  await open({ kind: "new", text: "From a page" });
  assert.deepEqual([store.get().newRequestDraft, store.get().links.offer], ["My own words", "From a page"]);
  store.links.settle();
  assert.deepEqual([store.get().newRequestDraft, store.get().links.offer], ["My own words", null]);

  await open({ kind: "new", text: "From a page" });
  await open({ kind: "new", text: "A newer one" });
  store.links.use();
  const prefill = store.get().requestPrefill!;
  assert.deepEqual([prefill.text, prefill.link, prefill.todo, prefill.goal, store.get().links.offer], ["A newer one", true, undefined, undefined, null]);
  // An empty link opens New request and offers nothing.
  await open({ kind: "new", text: " \n" });
  assert.equal(store.get().links.offer, null);
});

test("a link that leaves New request asks it to keep its words, once", async () => {
  const { store, open } = await harness();
  store.show({ kind: "new" });
  await open({ kind: "goal", id: id(9) });
  assert.equal(store.links.keeps(), false, "it went nowhere");
  store.goals.create({ name: "Move billing", outcome: "", due: null, project: null });
  store.goals.change(store.get().goals.list[0]!.id, (goal) => ({ ...goal, id: id(3) }));
  store.show({ kind: "new" });
  await open({ kind: "goal", id: id(3) });
  assert.deepEqual([store.links.keeps(), store.links.keeps()], [true, false]);
  // Words from a link are the person's own once New request is left without keeping them.
  store.links.settle(true);
  store.keepNewRequest("");
  assert.equal(store.get().links.came, false);
});

test("an invitation link shows Settings › Teams and reads the invitations again; it joins nothing", async () => {
  const { store, acted, open } = await harness();
  await open({ kind: "invitations" });
  assert.deepEqual(store.get().view, { kind: "settings", section: "account" });
  assert.deepEqual(acted, []);
});
