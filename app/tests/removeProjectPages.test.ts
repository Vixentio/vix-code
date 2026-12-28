// Remove Project on screen: where the sidebar's menu has it, how the keyboard reaches it, and what the question says.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { after, test } from "node:test";

import { createElement, type ComponentType, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

import { THIS_HOST } from "../src/model/words.ts";
import type { State } from "../src/store.ts";
import { isMenuKey } from "../src/ui/treeKeys.ts";

const drawn = globalThis as unknown as { state: Partial<State>; menuOpen: boolean; asked: string[]; shells: Record<string, { id: string; state: string }[]> };
drawn.shells = {};
/** `useStore` reads the state a test sets, and a row's own menu is open when the test says so. */
const STORE = `export const useStore = () => [globalThis.state, new Proxy({}, { get: (_, key) => (...args) => { globalThis.asked.push([String(key), ...args].join(" ")); } })];`;
const hooks = registerHooks({
  resolve: (specifier, context, next) => next(specifier === "./style" ? "./style.ts" : specifier, context),
  load(url, context, next) {
    if (/\.(css|png|svg|jpg|webp|woff2)(\?.*)?$/.test(url)) return { shortCircuit: true, format: "module", source: "export default ''" };
    if (url.endsWith("/ui/useStore.ts")) return { shortCircuit: true, format: "module", source: STORE };
    if (url.endsWith("/terminal/live.ts")) return { shortCircuit: true, format: "module", source: "export const savedCommands = { forgetProject() {} }; export const terminalSessions = { dropProject() {}, load: async () => undefined, lane: (id) => ({ tabs: globalThis.shells[id] ?? [] }), subscribe: () => () => undefined, version: () => 0 };" };
    if (!/\.tsx?$/.test(url) || url.includes("/node_modules/") || url.includes("/tests/")) return next(url, context);
    const read = readFileSync(new URL(url), "utf8").replaceAll(/useSyncExternalStore\((terminalSessions\.subscribe), (terminalSessions\.version)\)/g, "useSyncExternalStore($1, $2, $2)");
    const source = ts.transpileModule(read, {
      fileName: url,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023, jsx: ts.JsxEmit.ReactJSX },
    }).outputText.replaceAll("import.meta.env", "({})").replaceAll("import.meta.glob", "((..._) => ({}))");
    return { shortCircuit: true, format: "module", source };
  },
});
after(() => { hooks.deregister(); });

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "’").replace(/\s+/g, " ").trim();
const request = (id: string, title: string, change: object = {}) => ({
  id, projectId: "p1", projectName: "acme", instruction: title, title, phase: "active", createdAt: 1, updatedAt: 1,
  lanes: [{ id: `l-${id}`, threadId: id, name: "Builder", started: true, dependsOn: [], thread: { task: { state: "readyForReview", status: "needsReview", files: 2 }, pending: [], items: [] } }], ...change,
});
const state = (change: object = {}): Partial<State> => ({
  projects: [{ id: "p1", name: "acme", root: "/work/acme" }], requests: {}, ships: {}, aiReviews: {}, teamProjects: [], terminalPages: [],
  environments: { lanes: {}, prompts: [] }, localBots: { list: [] }, host: { live: { tasks: [] } }, removedProjects: [],
  removingProject: { id: "p1", busy: false, error: null }, removedRequests: [], resumeAt: {}, tries: {}, engine: { state: "ready", message: null }, ...change,
}) as unknown as Partial<State>;

async function question(change: object = {}) {
  drawn.state = state(change);
  drawn.asked = [];
  const { RemoveProject } = await import("../src/ui/RemoveProject.tsx") as { RemoveProject: ComponentType };
  return renderToStaticMarkup(createElement(RemoveProject));
}

test("the question says the folder stays, and only what applies to this project", async () => {
  const bare = await question();
  assert.match(bare, /role="alertdialog" aria-modal="true" aria-labelledby="remove-project-title" aria-describedby="remove-project-body"/);
  assert.match(text(bare), /^acme Remove this project from Vix Code\? Your project files will remain on your computer\. \/work\/acme Everything is back if you add the folder again Its variables, drafts and settings stay on [Tt]his (Mac|PC|computer)\. Permissions you gave it are asked for again\. Cancel Remove Project$/);
  assert.match(bare, /<button[^>]*autofocus=""[^>]*>Cancel/i, "Cancel has the focus");

  const full = text(await question({
    requests: { a: request("a", "A tracker"), b: request("b", "A question", { lanes: [] }) },
    teamProjects: [{ share: "s1", project: "tp", name: "Atlas", teamTitle: "Acme", localProjectIds: ["p1"] }],
    terminalPages: [{ id: "t", project: "p1", title: "acme shell" }], environments: { lanes: { a: { state: "running" } }, prompts: [] },
    localBots: { list: [{ id: "b", name: "CI watch", project: { id: "p1" } }] },
  }));
  assert.ok(full.includes(`Everything is back if you add the folder again Its 2 conversations, variables, drafts and settings stay on ${THIS_HOST.inSentence}. One has changes you haven’t published, and those stay too. Permissions you gave it are asked for again.`), full);
  assert.ok(!/for good|Permanently/.test(full), full);
  assert.ok(full.includes("Acme keeps the project Only your folder leaves. Atlas stays with the team"), full);
  assert.ok(full.includes("Its dev servers stop and its terminals close. CI watch no longer reads it."), full);
});

test("the question says what ends with its conversations: their terminals, a resume that waits; and what stays in the folder", async () => {
  drawn.shells = { a: [{ id: "s1", state: "open" }], other: [{ id: "s2", state: "open" }] };
  const open = text(await question({ requests: { a: request("a", "A tracker") } }));
  assert.ok(open.includes("Its terminals close."), "one under a conversation, with none in the strip");
  drawn.shells = { a: [{ id: "s1", state: "ended" }] };
  assert.ok(!text(await question({ requests: { a: request("a", "A tracker") } })).includes("terminals"));
  drawn.shells = {};
  const { endsWords } = await import("../src/ui/RemoveProject.tsx") as unknown as { endsWords: (goes: object, programs: string[]) => string };
  const goes = { servers: false, terminals: true, bots: [] };
  assert.equal(endsWords({ ...goes, terminals: false }, []), "");
  assert.match(endsWords(goes, ["npm"]), /Its terminals close\. “npm” is still running in a terminal and will end\.$/);
  assert.match(endsWords(goes, ["npm", "vim", "npm"]), /“npm” and “vim” are still running in a terminal and will end\.$/);

  const requests = { a: request("a", "A tracker"), b: request("b", "A glossary") };
  assert.ok(text(await question({ requests, resumeAt: { a: 9 } })).includes("“A tracker” won’t resume by itself when its usage limit resets."));
  assert.ok(text(await question({ requests, resumeAt: { a: 9, b: 9 } })).includes("“A tracker” and “A glossary” won’t resume by themselves when their usage limits reset."));

  const tried = { a: { ...requests.a, lanes: requests.a.lanes.map((lane) => ({ ...lane, writes: true })) } };
  assert.ok(text(await question({ requests: tried, tries: { p1: { on: { project: "p1", threads: ["a"], files: 2, left: [] } } } }))
    .includes("/work/acme “A tracker” is being tried in this folder. Its changes stay there until you take them out."));
});

test("permanent removal says what is deleted, that the folder and the repository aren't touched, and what a team keeps", async () => {
  const forever = { id: "p1", busy: false, error: null, forever: true };
  const html = await question({
    removingProject: forever, requests: { a: request("a", "A tracker"), b: request("b", "A question", { lanes: [] }) },
    teamProjects: [{ share: "s1", project: "tp", name: "Atlas", teamTitle: "Acme", localProjectIds: ["p1"] }],
  });
  const full = text(html);
  assert.ok(full.includes("Permanently remove this project’s data?"), full);
  assert.ok(full.includes(`Deleted from ${THIS_HOST.inSentence} for good Its 2 conversations with the agents’ copies of the project, its variables with their values, drafts, review notes, automations, terminals and settings. One conversation has changes you haven’t published. None of it can be brought back.`), full);
  assert.ok(full.includes("Your project folder isn’t touched. /work/acme Its files, its Git history and its remote repository stay as they are."), full);
  assert.ok(full.includes(`Acme keeps the project Only what’s on ${THIS_HOST.inSentence} goes. Atlas stays with the team`), full);
  assert.match(html, /<button[^>]*autofocus=""[^>]*>Cancel/i);
  assert.match(full, /Cancel Permanently Remove Data$/);
  // One removed before: its name, its folder and what's still kept of it.
  const out = text(await question({ removingProject: forever, projects: [], removedProjects: [{ id: "p1", name: "acme", root: "/work/acme" }], removedRequests: [request("a", "A tracker")] }));
  assert.ok(out.startsWith("acme Permanently remove") && out.includes("Its conversation with the agents’ copies") && out.includes("That includes changes you haven’t published."), out);
});

test("the status bar says where a change is that's tried in a folder that was removed", async () => {
  const mine = { ...request("a", "A tracker"), lanes: request("a", "A tracker").lanes.map((lane) => ({ ...lane, writes: true })) };
  const tries = { p1: { on: { project: "p1", threads: ["a"], files: 2, left: [] } } };
  const { FolderTryStatus } = await import("../src/ui/FolderTry.tsx") as { FolderTryStatus: ComponentType };
  const line = (change: object) => { drawn.state = state({ tries, ...change }); return renderToStaticMarkup(createElement(FolderTryStatus)); };
  assert.match(line({ requests: { a: mine } }), /“A tracker” is in your acme folder\..*Open the request.*Take out/s);
  const gone = line({ projects: [], removedRequests: [mine] });
  assert.match(gone, /Trying in acme.*“A tracker” is in a folder you removed from Vix Code\..*Take out/s);
  assert.doesNotMatch(gone, /Open the request/);
  assert.match(line({ projects: [] }), /Trying in a removed project.*A request’s change is in a folder you removed from Vix Code\./s);
});

test("while something of it works the question names it and can't go on; a refusal is said out loud", async () => {
  const works = await question({ requests: { a: request("a", "A tracker", { phase: "planning", lanes: [] }) } });
  assert.match(works, /role="status"[^>]*>.*Stop the plan of “A tracker”\./);
  assert.match(works, /<button[^>]*disabled=""[^>]*>Remove Project/);
  const refused = await question({ removingProject: { id: "p1", busy: false, error: "The list couldn’t be saved." } });
  assert.match(refused, /role="alert"[^>]*>The list couldn’t be saved\./);
  assert.doesNotMatch(refused, /<button[^>]*disabled=""[^>]*>Remove Project/);
  assert.match(await question({ removingProject: { id: "p1", busy: true, error: null } }), /<button[^>]*disabled=""[^>]*>Removing…/);
  assert.equal(await question({ removingProject: null }), "");
});

test("a row's menu opens with a right click, and with Shift+F10 or the Menu key where the row is", async () => {
  assert.ok(isMenuKey({ key: "ContextMenu", shiftKey: false }));
  assert.ok(isMenuKey({ key: "F10", shiftKey: true }));
  assert.ok(!isMenuKey({ key: "F10", shiftKey: false }));

  const { TreeItem } = await import("../src/ui/Tree.tsx") as unknown as { TreeItem: (props: object) => ReactElement<Record<string, unknown>> };
  const opened: { x: number; y: number }[] = [];
  let item: ReactElement<Record<string, unknown>> | null = null;
  const Read = (props: object): ReactNode => (item = TreeItem(props));
  const read = (props: object) => {
    renderToStaticMarkup(createElement(Read as ComponentType<object>, { level: 1, name: "acme", row: "acme", ...props } as object));
    return item!.props as { "aria-haspopup"?: string; onKeyDown?: (event: object) => void; children: unknown };
  };
  assert.equal(read({})["aria-haspopup"], undefined);
  const row = read({ onMenu: (at: { x: number; y: number }) => opened.push(at) });
  assert.equal(row["aria-haspopup"], "menu");
  const self = { querySelector: () => ({ getBoundingClientRect: () => ({ left: 10, bottom: 40 }) }) };
  const calls: string[] = [];
  const press = (key: string, shiftKey = false, target: object = self) =>
    row.onKeyDown!({ key, shiftKey, target, currentTarget: self, preventDefault: () => calls.push("prevented"), stopPropagation: () => calls.push("stopped") });
  press("F10", true);
  press("ContextMenu");
  press("Enter");
  press("ContextMenu", false, {});
  assert.deepEqual(opened, [{ x: 26, y: 40 }, { x: 26, y: 40 }], "at the row, and never for a control inside it");
  assert.deepEqual(calls, ["prevented", "stopped", "prevented", "stopped"]);
});

test("the sidebar has it last, after a line, on this computer's projects only", () => {
  const sidebar = readFileSync(new URL("../src/ui/Sidebar.tsx", import.meta.url), "utf8");
  assert.match(sidebar, /\{here && <div role="separator"[^>]*\/>\}\s*\{here && <MenuItem aria-haspopup="dialog" onClick=\{\(\) => store\.askRemoveProject\(folder\.id\)\}>Remove Project…<\/MenuItem>\}\s*\{here && <MenuItem aria-haspopup="dialog" onClick=\{\(\) => store\.askRemoveProject\(folder\.id, true\)\}>Permanently Remove Project Data…<\/MenuItem>\}\s*<\/ContextMenu>/);
  assert.match(sidebar, /const here = !cloud && state\.projects\.some/);
  assert.match(sidebar, /onMenu=\{cloud \? undefined : setMenu\}/, "a team's heading has no menu");
  const settings = readFileSync(new URL("../src/ui/Settings.tsx", import.meta.url), "utf8");
  assert.match(settings, /store\.askRemoveProject\(project\.id\)/, "Settings asks the same question");
});

test("a right-click menu gives the focus back before its item acts, so a sheet it opens can give it back to the row", () => {
  const menu = readFileSync(new URL("../../packages/ui/src/Menu.tsx", import.meta.url), "utf8");
  assert.match(menu, /onClickCapture=\{\(event\) => \{ if \(\(event\.target as Element\)\.closest\("button"\)\) opener\.current\?\.focus/);
});
