import assert from "node:assert/strict";
import { test } from "node:test";

import { changeLetter, changeTotals, nextFile, type ChangedFile } from "../src/model/diff.ts";
import { laneView } from "../src/terminal/laneView.ts";
import { PANEL_KEY, panelHiddenFrom, rightPanel } from "../src/ui/rightPanel.ts";

const file = (path: string, change: ChangedFile["change"], added: number | null = null, removed: number | null = null): ChangedFile =>
  ({ path, change, from: null, added, removed });

test("a changed file's letter says what happened to it, as source control lists do", () => {
  assert.deepEqual(["created", "modified", "deleted", "renamed"].map((change) => changeLetter(change as ChangedFile["change"])), [
    { letter: "A", word: "Added" }, { letter: "M", word: "Changed" }, { letter: "D", word: "Deleted" }, { letter: "R", word: "Renamed" },
  ]);
});

test("the list's totals add what is known and say nothing when no file has counts", () => {
  assert.deepEqual(changeTotals([file("a", "modified", 7, 4), file("b", "created", 24, 0), file("c", "deleted")]), { added: 31, removed: 4 });
  assert.equal(changeTotals([file("a", "modified"), file("b", "renamed")]), null);
  assert.equal(changeTotals([]), null);
});

test("the next and previous file walk the list and stop at its ends", () => {
  const files = [file("a", "modified"), file("b", "created"), file("c", "deleted")];
  assert.equal(nextFile(files, "a", 1), "b");
  assert.equal(nextFile(files, "b", -1), "a");
  assert.equal(nextFile(files, "c", 1), null, "no wrap past the last file");
  assert.equal(nextFile(files, "a", -1), null, "no wrap before the first file");
  assert.equal(nextFile(files, "gone", 1), null, "a file no longer listed has no neighbours");
});

test("a lane remembers which changed file is open, apart from its tab", () => {
  laneView.reset();
  assert.equal(laneView.file("a"), null);
  let changes = 0;
  const stop = laneView.subscribe(() => changes++);
  laneView.openFile("a", "src/a.ts");
  assert.equal(laneView.file("a"), "src/a.ts");
  assert.equal(laneView.file("b"), null, "lanes are independent");
  laneView.openFile("a", "src/a.ts");
  assert.equal(changes, 1, "opening the open file again changes nothing");
  laneView.setTab("a", "Activity");
  assert.equal(laneView.file("a"), "src/a.ts", "another tab keeps the open file for when Changes comes back");
  laneView.openFile("a", null);
  assert.equal(laneView.file("a"), null);
  stop();
});

test("the right panel hides and shows, and asking for one of its views shows it again", () => {
  laneView.reset();
  rightPanel.set(false);
  let changes = 0;
  const stop = rightPanel.subscribe(() => changes++);
  rightPanel.toggle();
  assert.equal(rightPanel.hidden(), true);
  rightPanel.set(true);
  assert.equal(changes, 1, "hiding a hidden panel changes nothing");
  // ⌘\, the palette's Show diff, activity or terminal, and Terminal all change a lane's tab.
  laneView.toggleRaw("a", "Diff");
  assert.equal(rightPanel.hidden(), false);
  rightPanel.set(true);
  laneView.setTab("a", "Raw");
  assert.equal(rightPanel.hidden(), false, "asking for the tab already chosen still shows the panel");
  rightPanel.set(true);
  laneView.takeTheWheel("a");
  assert.equal(rightPanel.hidden(), false);
  rightPanel.toggle();
  laneView.openFile("a", "src/a.ts");
  assert.equal(rightPanel.hidden(), true, "opening a file is the panel's own choice, not a request to show it");
  rightPanel.set(false);
  stop();
});

test("a single agent's right panel shows by default; only the person's own hide, remembered, keeps it away", () => {
  // Nothing stored (a first launch, or storage the webview refuses): shown.
  assert.equal(panelHiddenFrom(null), false);
  assert.equal(panelHiddenFrom("0"), false, "shown again by the person");
  assert.equal(panelHiddenFrom("1"), true, "the person's hide wins");
  assert.equal(panelHiddenFrom("hidden"), false, "a value it doesn't know reads as shown");
  // What the switch writes is what it reads back.
  const values = new Map<string, string>();
  const before = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => void values.set(k, v) } });
  try {
    rightPanel.set(true);
    assert.equal(panelHiddenFrom(values.get(PANEL_KEY) ?? null), true);
    rightPanel.set(false);
    assert.equal(panelHiddenFrom(values.get(PANEL_KEY) ?? null), false);
  } finally {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: before });
  }
});

test("asking again for the tab a lane already has counts, so a worker pane showing its conversation shows the output", () => {
  laneView.reset();
  laneView.setTab("a", "Terminal");
  const before = laneView.asks("a");
  let changes = 0;
  const stop = laneView.subscribe(() => changes++);
  // Run again or a run action while the pane shows its conversation: the tab is Terminal already.
  laneView.setTab("a", "Terminal");
  stop();
  assert.equal(laneView.tab("a", "Diff"), "Terminal");
  assert.equal(laneView.asks("a"), before + 1);
  assert.equal(changes, 1);
  assert.equal(laneView.asks("b"), 0);
});
