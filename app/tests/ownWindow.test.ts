import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

// An extra window is drawn from the main window's page (docs/architecture.md › More than one window), so the global
// `document` and `window` are always the main window's. What can be drawn in an extra window asks for its own
// (@vixentio/ui/window). This reads the sources, because a slip shows only with two windows open.

const src = fileURLToPath(new URL("../src", import.meta.url));
const ui = fileURLToPath(new URL("../../packages/ui/src", import.meta.url));

/** Files that may use the main window's own page, and why. */
const MAIN_ONLY: Record<string, string> = {
  "main.tsx": "starts the main window",
  "startFailure.ts": "starts the main window",
  "startup.ts": "starts the main window",
  "installer.tsx": "a page of its own, in a process that is only the installer",
  "comfortStore.ts": "sets the theme on the main window's page; extra windows copy it (windowPage.tsx)",
  "windowPage.tsx": "copies the main window's page into an extra window",
  "store.ts": "the store is the main window's; a bot's page is only shown there",
  "ui/Diagram.tsx": "reads the theme from the main window's page, which every window follows",
  "ui/TerminalViews.tsx": "reads the theme from the main window's page, which every window follows",
  "ui/pictureEncode.ts": "a canvas that is never shown",
  "ui/useAttachments.ts": "a canvas that is never shown",
  "ui/ErrorBoundary.tsx": "reloads the page every window is drawn from",
  "ui/Bots.tsx": "a page of the main window",
  "ui/BotHome.tsx": "a page of the main window",
  "ui/NewRequest.tsx": "a page of the main window",
  "ui/BeforeStart.tsx": "New request, a page of the main window",
  "ui/NeedsYou.tsx": "a page of the main window",
  "ui/SessionSearch.tsx": "a page of the main window",
  "ui/SessionPage.tsx": "a page of the main window",
  "ui/SessionIndex.tsx": "Settings and Search sessions, pages of the main window",
  "ui/Settings.tsx": "a page of the main window",
  "ui/Licences.tsx": "Settings, a page of the main window",
  "ui/AiAccounts.tsx": "Settings, a page of the main window",
  "ui/AccountControls.tsx": "Settings, a page of the main window",
  "ui/ShortcutsSettings.tsx": "Settings, a page of the main window",
  "ui/LaunchAtLogin.tsx": "Settings, a page of the main window",
  "ui/KeepAwake.tsx": "Settings, a page of the main window",
  "ui/GettingStarted.tsx": "the sidebar",
  "ui/Sidebar.tsx": "the sidebar",
  "ui/Tree.tsx": "the sidebar",
  "ui/BotsTree.tsx": "the sidebar",
  "ui/ActivityList.tsx": "the sidebar",
  "ui/Running.tsx": "the status bar, which only the main window has",
};

/** Of the affect components, the app draws these; the rest aren't used. */
const AFFECT = new Set(["breadcrumb-clean.tsx", "checkbox-clean.tsx", "code-block-clean.tsx", "resizable-clean.tsx", "segmented-control-clean.tsx", "skeleton-clean.tsx", "style.ts", "tooltip-clean.tsx"]);

const NAMES = /(?<![\w.$])(?:document\s*[.?]|window\s*\.\s*(?!setTimeout|clearTimeout|setInterval|clearInterval|localStorage|matchMedia|location)|(?:getComputedStyle|requestAnimationFrame|cancelAnimationFrame|getSelection)\s*\(|new\s+(?:Resize|Mutation|Intersection)Observer\b|navigator\s*\.\s*clipboard)|instanceof\s+(?:HTML\w*Element|Element|Node)\b/;

/** The words in comments and strings aren't code. */
const code = (text: string) => text
  .replace(/\/\*[\s\S]*?\*\//g, (found) => found.replace(/[^\n]/g, " "))
  .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""')
  .replace(/(^|\s)\/\/.*$/gm, "$1");

function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((each) =>
    each.isDirectory() ? files(join(folder, each.name)) : /\.tsx?$/.test(each.name) ? [join(folder, each.name)] : []);
}

/** A name the file takes from its own window first (`const { document } = win`) or declares itself. */
const declares = (text: string, name: string) =>
  new RegExp(`(?:const|let)\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*(?:=|of)|\\b(?:const|let|for \\(const)\\s+${name}\\b|\\(${name}[,):]|\\b${name}\\s*=>|[{,(]\\s*${name}\\s*[,:}].*\\}`).test(text);

function slips(path: string): string[] {
  const text = code(readFileSync(path, "utf8"));
  return text.split("\n").flatMap((line, at) => {
    const found = NAMES.exec(line);
    if (!found) return [];
    const name = /(?:HTML\w*Element|\w+Observer|document|window|Element|Node)/.exec(found[0])?.[0];
    return name && declares(text, name) ? [] : [`${at + 1}: ${line.trim()}`];
  });
}

test("what an extra window can draw uses its own window", () => {
  const wrong: string[] = [];
  for (const path of files(src)) {
    const name = relative(src, path);
    if (name.startsWith("preview/") || name in MAIN_ONLY) continue;
    wrong.push(...slips(path).map((line) => `${name}:${line}`));
  }
  for (const path of files(ui)) {
    const name = relative(ui, path);
    if (name === "window.ts" || (name.startsWith("affect/") && !AFFECT.has(name.slice(7)))) continue;
    wrong.push(...slips(path).map((line) => `packages/ui/${name}:${line}`));
  }
  assert.deepEqual(wrong, []);
});

test("the guard sees the slips it is for", () => {
  for (const line of ["document.querySelector('x')", "window.addEventListener(\"focus\", back)", "requestAnimationFrame(run)",
    "new ResizeObserver(measure)", "if (target instanceof HTMLElement) return", "getComputedStyle(node)", "void navigator.clipboard.writeText(text)"])
    assert.ok(NAMES.test(code(line)), line);
  for (const line of ["win.document.activeElement", "node.ownerDocument.body", "win.requestAnimationFrame(run)", "new win.ResizeObserver(measure)",
    "target instanceof win.HTMLElement", "window.setInterval(tick, 1000)", "windowOf(el).getComputedStyle(el)"])
    assert.ok(!NAMES.test(code(line)), line);
});
