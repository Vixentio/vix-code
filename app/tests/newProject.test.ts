// New project: its three ways in, what each failure leaves, where it lands, and Publish for a project with no remote.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { cloneName, joined, looksLikeAddress, matching, repositoryName } from "../src/model/newProject.ts";
import type { NewProjectPort } from "../src/newProjectStore.ts";
import { createStore, type Ports } from "../src/store.ts";

const hooks = registerHooks({
  // One of the kit's files names its neighbour without the extension, as Vite allows.
  resolve: (specifier, context, next) => next(specifier === "./style" ? "./style.ts" : specifier, context),
  load(url, context, next) {
    if (url.endsWith(".css")) return { shortCircuit: true, format: "module", source: "" };
    if (!url.endsWith(".tsx")) return next(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: url,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => hooks.deregister());

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const settled = async () => { for (let n = 0; n < 6; n += 1) await new Promise((resolve) => setTimeout(resolve, 1)); };
const shop = { id: "p-shop", name: "Shop", root: "/work/Shop" };
const old = { id: "p-old", name: "Old", root: "/work/Old" };

function harness(port: Partial<NewProjectPort> = {}, more: Partial<Ports> = {}) {
  const calls: unknown[][] = [];
  const say = <T,>(name: string, answer: T) => async (...args: unknown[]) => { calls.push([name, ...args]); return answer; };
  let progress: Parameters<NewProjectPort["onProgress"]>[0] = () => {};
  const store = createStore({
    accountState: async () => ({ signedIn: false }), engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [old],
    signOut: async () => {}, workList: async () => ({ work: [] }), newID: () => "c1", now: () => 0,
    newProject: {
      place: async () => "/work", choosePlace: say("choosePlace", "/other"), create: say("create", shop), open: say("open", { kind: "added", project: shop }),
      setUp: say("setUp", { kind: "added", project: shop }), clone: say("clone", shop), stopClone: say("stopClone", undefined),
      onProgress: async (handler: typeof progress) => { progress = handler; return () => {}; },
      owners: say("owners", ["ada", "acme"]), repositories: say("repositories", { repositories: [{ name: "ada/shop", private: true, pushedAt: null }, { name: "acme/site", private: false, pushedAt: null }], more: false }),
      branch: async () => "trunk", putOnGitHub: say("putOnGitHub", { repository: "ada/Shop", branch: "main" }), ...port,
    },
    ...more,
  } as unknown as Ports);
  const landed = () => { const { view, composerProject, newProject } = store.get(); return [view.kind, composerProject?.id, newProject]; };
  return { store, calls, landed, sheet: () => store.get().newProject!, named: (name: string) => calls.filter(([each]) => each === name), progress: (...args: Parameters<typeof progress>) => progress(...args) };
}

async function drawn(store: ReturnType<typeof createStore>) {
  const { NewProjectSheet } = await import("../src/ui/NewProjectSheet.tsx");
  const { StoreContext } = await import("../src/ui/useStore.ts");
  return renderToStaticMarkup(createElement(StoreContext, { value: store }, createElement(NewProjectSheet)));
}

test("Create new makes the project and lands in New request with it picked; GitHub isn't asked anything", async () => {
  const { store, calls, landed, sheet } = harness();
  await store.load();
  store.newProject.open();
  await settled();
  assert.deepEqual([sheet().way, sheet().place, sheet().onGitHub, sheet().isPrivate], ["create", "/work", false, true]);
  store.newProject.edit({ name: "Shop" });
  assert.match(text(await drawn(store)), /\/work\/Shop/);
  await store.newProject.create();
  assert.deepEqual(landed(), ["new", "p-shop", null]);
  assert.deepEqual(store.get().projects.map((each) => each.id), ["p-old", "p-shop"]);
  assert.deepEqual(calls, [["create", "Shop"]]);
});

test("a name that can't be used and a missing git identity stay in the sheet, with the commands to run", async () => {
  const { store, sheet } = harness({ create: async () => { throw { reason: "gitIdentityMissing", message: "Git needs your name.", lines: ["git config --global user.name \"Your Name\""] }; } });
  await store.load();
  store.newProject.open();
  store.newProject.edit({ name: "Shop" });
  await store.newProject.create();
  assert.deepEqual([sheet().busy, sheet().problem?.reason, store.get().projects.length], [null, "gitIdentityMissing", 1]);
  const words = text(await drawn(store));
  assert.match(words, /Git needs your name\./);
  assert.match(words, /git config --global user\.name/);
  store.newProject.edit({ name: "Shop 2" });
  assert.equal(sheet().problem, null, "the words go once the name changes");
});

test("Also create it on GitHub is private unless chosen, and says name, owner and visibility beside the button", async () => {
  const { store, named, landed } = harness();
  await store.load();
  store.newProject.open();
  store.newProject.edit({ name: "Café shop", onGitHub: true });
  await settled();
  assert.match(text(await drawn(store)), /Creates ada\/Cafe-shop on GitHub, private/);
  store.newProject.edit({ owner: "acme", repository: "store", isPrivate: false });
  assert.match(text(await drawn(store)), /Creates acme\/store on GitHub, public/);
  assert.equal(named("putOnGitHub").length, 0, "nothing before the press");
  await store.newProject.create();
  assert.deepEqual(named("putOnGitHub"), [["putOnGitHub", "p-shop", "acme", "store", false]]);
  assert.deepEqual(landed(), ["new", "p-shop", null]);
});

test("GitHub failing keeps the project; trying again sends the same name and makes no second project", async () => {
  let fail = true;
  const sent: unknown[][] = [];
  const { store, named, landed, sheet } = harness({ putOnGitHub: async (...args) => {
    sent.push(args);
    if (fail) throw { reason: "githubUnavailable", message: "GitHub didn’t answer." };
    return { repository: "ada/Shop", branch: "main" };
  } });
  await store.load();
  store.newProject.open();
  store.newProject.edit({ name: "Shop", onGitHub: true });
  await settled();
  await store.newProject.create();
  assert.equal(store.get().projects.length, 2);
  assert.equal(sheet().github?.project.id, "p-shop");
  const words = text(await drawn(store));
  assert.match(words, /ready to use/);
  assert.match(words, /GitHub didn’t answer\./);
  assert.match(words, /Not now Try again/);
  fail = false;
  await store.newProject.putOnGitHub();
  assert.deepEqual(sent, [["p-shop", "ada", "Shop", true], ["p-shop", "ada", "Shop", true]]);
  assert.equal(named("create").length, 1);
  assert.deepEqual(landed(), ["new", "p-shop", null]);
});

test("Not now, and Escape, still land in New request with the project that was made", async () => {
  const { store, landed } = harness({ putOnGitHub: async () => { throw { reason: "repositoryTaken", message: "Taken." }; } });
  await store.load();
  store.newProject.open();
  store.newProject.edit({ name: "Shop", onGitHub: true });
  await settled();
  await store.newProject.create();
  store.newProject.close();
  assert.deepEqual(landed(), ["new", "p-shop", null]);
});

test("signed out of gh: the way there is offered, the project is still made, and nothing is sent to GitHub", async () => {
  let ready = false;
  const asked: string[] = [];
  const { store, named, sheet } = harness(
    { owners: async () => { if (!ready) throw { reason: "ghSignedOut", message: "x" }; return ["ada"]; } },
    { diagnostics: { githubRecover: async (action: string) => { asked.push(action); ready = true; return "ready"; } } } as unknown as Partial<Ports>);
  await store.load();
  store.newProject.open();
  store.newProject.edit({ name: "Shop", onGitHub: true });
  await settled();
  const words = text(await drawn(store));
  assert.match(words, /Sign in to GitHub in Terminal/);
  assert.match(words, /The project is still made/);
  await store.newProject.create();
  assert.deepEqual([store.get().projects.length, named("putOnGitHub").length, sheet().github?.project.id], [2, 0, "p-shop"]);
  await store.newProject.setUpGitHub("signIn");
  assert.deepEqual([asked, sheet().owner, sheet().githubProblem], [["signIn"], "ada", null]);
});

test("Clone takes an address or one of the person's repositories, shows how far it is, and lands", async () => {
  let finish: (project: typeof shop) => void = () => {};
  const asked: unknown[][] = [];
  const { store, landed, sheet, progress } = harness({ clone: (...args) => { asked.push(args); return new Promise((resolve) => { finish = resolve; }); } });
  await store.load();
  store.newProject.open({ way: "clone" });
  await settled();
  store.newProject.edit({ source: "SITE" });
  const list = text(await drawn(store));
  assert.match(list, /acme\/site/);
  assert.doesNotMatch(list, /ada\/shop/);
  await store.newProject.clone();
  assert.equal(asked.length, 0, "a search isn't something to clone");
  store.newProject.edit({ picked: "acme/site" });
  const cloning = store.newProject.clone();
  progress({ id: "another", step: "receiving", percent: 90 });
  assert.equal(sheet().progress, null, "another window's clone");
  progress({ id: "c1", step: "receiving", percent: 40 });
  assert.match(text(await drawn(store)), /Receiving the files, 40%/);
  store.newProject.close();
  assert.ok(store.get().newProject, "it stays while it works");
  finish(shop);
  await cloning;
  assert.deepEqual(asked, [["c1", { kind: "repository", repository: "acme/site" }]]);
  assert.deepEqual(landed(), ["new", "p-shop", null]);
});

test("stopping a clone adds nothing and says nothing went wrong; a refused address says why", async () => {
  let stop: (reason: unknown) => void = () => {};
  const { store, sheet, named } = harness({ clone: () => new Promise((_, reject) => { stop = reject; }) });
  await store.load();
  store.newProject.open({ way: "clone" });
  store.newProject.edit({ source: "https://example.com/shop.git" });
  const cloning = store.newProject.clone();
  await store.newProject.stopClone();
  assert.deepEqual(named("stopClone"), [["stopClone", "c1"]]);
  stop({ reason: "cancelled", message: "Stopped." });
  await cloning;
  assert.deepEqual([sheet().busy, sheet().problem, store.get().projects.length], [null, null, 1]);
  const again = store.newProject.clone();
  stop({ reason: "cloneAddress", message: "That address can’t be cloned." });
  await again;
  assert.match(text(await drawn(store)), /That address can’t be cloned\./);
});

test("both of GitHub's lists are read when the person moves on while one is being read", async () => {
  const { store, named, sheet } = harness();
  await store.load();
  store.newProject.open();
  store.newProject.edit({ onGitHub: true });
  store.newProject.choose("clone");
  await settled();
  assert.deepEqual([named("owners").length, named("repositories").length, sheet().repositories?.list.length], [1, 1, 2]);
});

test("Open a folder adds a repository as it is, and closing the dialog changes nothing", async () => {
  const { store, landed } = harness();
  await store.load();
  store.newProject.open({ way: "open" });
  await store.newProject.openFolder();
  assert.deepEqual(landed(), ["new", "p-shop", null]);
  const dismissed = harness({ open: async () => null });
  await dismissed.store.load();
  dismissed.store.newProject.open({ way: "open" });
  await dismissed.store.newProject.openFolder();
  assert.deepEqual([dismissed.sheet().busy, dismissed.store.get().projects.length], [null, 1]);
});

test("a folder with no git shows what goes in and stays out, and is set up on a yes", async () => {
  const setup = { kind: "setup" as const, id: "s1", name: "recipes", folder: "/docs/recipes", files: 1204, bytes: 3_000_000, leftOut: [".env", "node_modules/"], leftOutMore: 3 };
  const { store, landed, named, sheet } = harness({ open: async () => setup });
  await store.load();
  store.newProject.open({ way: "open" });
  await store.newProject.openFolder();
  const words = text(await drawn(store));
  assert.match(words, /recipes isn’t a git repository yet/);
  assert.match(words, /1,204 files/);
  assert.match(words, /\.env, node_modules\/ and 3 more/);
  assert.deepEqual([named("setUp").length, store.get().projects.length], [0, 1]);
  await store.newProject.setUp();
  assert.deepEqual(named("setUp"), [["setUp", "s1"]]);
  assert.deepEqual(landed(), ["new", "p-shop", null]);

  const changed = harness({ open: async () => setup, setUp: async () => ({ ...setup, files: 1205 }) });
  await changed.store.load();
  changed.store.newProject.open({ way: "open" });
  await changed.store.newProject.openFolder();
  await changed.store.newProject.setUp();
  assert.deepEqual([changed.sheet().setup?.files, changed.sheet().problem?.reason, changed.store.get().projects.length], [1205, "filesChanged", 1], "asked again when the folder changed");
  assert.equal(sheet(), null);
});

test("Publish with no remote offers Create on GitHub for this computer's project, and keeps its old words elsewhere", async () => {
  const { PublishRecoveryCard } = await import("../src/ui/HostRequestCard.tsx");
  const card = (more: object) => text(renderToStaticMarkup(createElement(PublishRecoveryCard, { quiet: true, holdup: "no_remote", busy: false, onCheck() {}, onRecover() {}, ...more } as never)));
  assert.match(card({ onCreate() {} }), /This project isn’t on GitHub yet .*Create on GitHub… Check again/);
  assert.doesNotMatch(card({}), /Create on GitHub/);
  assert.doesNotMatch(card({ holdup: "signed_out", onCreate() {} }), /Create on GitHub/);
});

test("from Publish the sheet names the branch that goes up, sends once, and leaves the person where they were", async () => {
  const { store, named, sheet } = harness();
  await store.load();
  const view = store.get().view;
  store.newProject.openForGitHub(old, "r1");
  await settled();
  const words = text(await drawn(store));
  assert.match(words, /Create Old on GitHub/);
  assert.match(words, /Its branch trunk goes up/);
  assert.match(words, /Creates ada\/Old on GitHub, private/);
  assert.equal(sheet().github?.request, "r1");
  await store.newProject.putOnGitHub();
  assert.deepEqual(named("putOnGitHub"), [["putOnGitHub", "p-old", "ada", "Old", true]]);
  assert.deepEqual([store.get().newProject, store.get().view], [null, view]);
});

test("names, addresses and the search", () => {
  assert.deepEqual(["Recipe box", "Café", "..x/y..", "日本"].map(repositoryName), ["Recipe-box", "Cafe", "x-y", ""]);
  assert.deepEqual(["https://github.com/a/b", "git@github.com:a/b.git", "ext::sh", "file:///x", "--upload-pack=x", "/tmp/x", "acme/site", "shop"].map(looksLikeAddress), [true, true, true, true, true, true, false, false]);
  assert.deepEqual([cloneName({ kind: "address", address: "git@github.com:a/b.git" }), cloneName({ kind: "address", address: "https://x.y/a/c.git/" }), cloneName({ kind: "repository", repository: "a/d" })], ["b", "c", "d"]);
  assert.deepEqual([joined("/work/", "a"), joined("C:\\Users\\Ada", "a")], ["/work/a", "C:\\Users\\Ada\\a"]);
  const list = [{ name: "acme/shop-web", private: true, pushedAt: null }, { name: "ada/shop", private: true, pushedAt: null }];
  assert.deepEqual(matching(list, " web  acme").map((each) => each.name), ["acme/shop-web"]);
});
