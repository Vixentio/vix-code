import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { BUTTON_ASKS } from "../src/model/buttonAsks.ts";
import { TOOLKITS } from "../src/model/connectedAccounts.ts";
import { THIS_HOST } from "../src/model/words.ts";
import { nameOf, SETTINGS_INDEX } from "../src/ui/settingsIndex.ts";
import { findSettings, matchParts, SETTINGS_PLACES } from "../src/ui/settingsNav.ts";

const UI = new URL("../src/ui/", import.meta.url);
/** Pages of their own that borrow Settings' rows: nothing on them is a setting to search for. */
const BORROWS = new Set(["NightShift.tsx", "PullRequestPage.tsx", "MergeRequestPage.tsx"]);
/** Every file that draws Settings' rows. */
const PAGES = readdirSync(UI).filter((file) => file.endsWith(".tsx") && !BORROWS.has(file) && file !== "SettingsRows.tsx")
  .map((file) => ({ file, source: readFileSync(new URL(file, UI), "utf8") }))
  .filter(({ source }) => source.includes("./SettingsRows.tsx"));

/** The names a page's source shows: its groups' titles, its rows' labels and the headings of rows written out by hand.
 *  Only plain words: a name made of data (a project's, a team's) is found through what the page lists today. */
function shown(source: string): string[] {
  return [
    ...source.matchAll(/<SettingsGroup\b[^>]*?\btitle="([^"]+)"/g),
    ...source.matchAll(/<(?:Setting|SettingFold|Row|Step)\b[^>]*?\blabel="([^"]+)"/g),
    ...source.matchAll(/\bdata-setting="([^"]+)"/g),
    ...source.matchAll(/<h3\b[^>]*>([^<{]+)<\/h3>/g),
  ].map((match) => match[1]!.trim());
}

/** A heading that isn’t a setting: a step of a form that opens inside one. */
const NOT_SETTINGS = new Set(["Give this project from your shell"]);

test("every setting a page names is in the search's list", () => {
  assert.ok(PAGES.length >= 15, "the pages are read");
  let names = 0;
  for (const { file, source } of PAGES) for (const name of shown(source)) {
    names += 1;
    if (NOT_SETTINGS.has(name)) continue;
    assert.ok(findSettings(name).some((found) => found.label === name), `${file} shows “${name}”: add it to settingsIndex.ts`);
  }
  assert.ok(names > 50, `${names} names read`);
});

test("the list has no setting that no page shows", () => {
  const all = PAGES.map(({ source }) => source).join("\n");
  const made = new Set([...BUTTON_ASKS.map((ask) => ask.label), ...TOOLKITS.map((app) => app.name), THIS_HOST.name]);
  for (const groups of Object.values(SETTINGS_INDEX)) for (const { group, rows } of groups) for (const setting of [group, ...rows]) {
    const name = nameOf(setting).replace(THIS_HOST.inSentence, "");
    assert.ok(made.has(name) || all.includes(name.trim()) || name === "Connected accounts", `no page shows “${nameOf(setting)}”`);
  }
});

test("a setting is listed with its page under it, and knows its group for when it isn't on the page", () => {
  assert.deepEqual(findSettings("lid closed"), [{ place: "hosting", label: "Keep awake with the lid closed", under: "Hosting", name: "Keep awake with the lid closed", group: THIS_HOST.name }]);
  assert.deepEqual(findSettings("backup").map(({ label, under }) => [label, under]), [["Export your data", "General"]], "another word for it finds it too");
  assert.deepEqual(findSettings(""), []);
  assert.deepEqual(findSettings("nothing like this"), []);
});

test("names that start with the words come first, then names that hold them, then the rest", () => {
  const labels = findSettings("archive").map((found) => found.label);
  assert.deepEqual(labels.slice(0, 3), ["Archived requests", "Archive", "Archive after merge"]);
  assert.ok(labels.indexOf("Keep archived copies") > 2);
});

test("a page is listed itself when its name matches, or when no setting on it does", () => {
  assert.deepEqual(findSettings("hosting")[0], { place: "hosting", label: "Hosting", under: "Connections", name: null, group: null });
  assert.deepEqual(findSettings("composio").map((found) => found.place), ["connectors"]);
  assert.deepEqual(findSettings("third party"), [{ place: "licences", label: "Licences", under: "App", name: null, group: null }]);
  for (const item of SETTINGS_PLACES) assert.ok(findSettings(item.label).some((found) => found.place === item.id && found.name === null), item.label);
});

test("what a page lists today is listed too, by its name, whatever word found it", () => {
  const extra = { projects: [["acme-web", "/Users/ada/code/acme-web"], "Acme"] } as const;
  assert.deepEqual(findSettings("ada/code", extra).map((found) => found.label), ["acme-web"]);
  assert.deepEqual(findSettings("acme", extra).map(({ label, under }) => [label, under]), [["acme-web", "Projects"], ["Acme", "Projects"]]);
});

test("the matching part of a name is marked, and only when the name has it", () => {
  assert.deepEqual(matchParts("AWAKE", "Keep awake with the lid closed"), ["Keep ", "awake", " with the lid closed"]);
  assert.equal(matchParts("backup", "Export your data"), null);
  assert.equal(matchParts(" ", "Theme"), null);
});

test("a project is removed only by the question that says its folder isn't touched", () => {
  const callers = readdirSync(UI, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && readFileSync(new URL(file, UI), "utf8").includes("confirmRemoveProject("));
  assert.deepEqual(callers, ["RemoveProject.tsx"]);
  assert.match(readFileSync(new URL("RemoveProject.tsx", UI), "utf8"), /role="alertdialog"[\s\S]*Remove this project from Vix Code\?[\s\S]*Your project files will remain on your computer\.[\s\S]*autoFocus[^}]*\}[^}]*store\.cancelRemoveProject\(\)/);
});
