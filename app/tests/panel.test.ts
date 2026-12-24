import assert from "node:assert/strict";
import { test } from "node:test";

import { changeLetter, changeTotals, nextFile, type ChangedFile } from "../src/model/diff.ts";
import { laneView } from "../src/terminal/laneView.ts";
import { rightPanel } from "../src/ui/rightPanel.ts";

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

test("an agent's page on the right is closed until it's asked for, and asking for one of its views opens it", () => {
  laneView.reset();
  const request = [{ threadId: "p" }, { threadId: "b" }];
  assert.equal(rightPanel.isOpen(request), false, "closed by default");
  let changes = 0;
  const stop = rightPanel.subscribe(() => changes++);
  rightPanel.open("p");
  rightPanel.open("p");
  assert.equal(rightPanel.isOpen(request), true);
  assert.equal(rightPanel.isOpen([{ threadId: "c" }]), false, "another request's stays closed");
  assert.equal(changes, 1, "opening an open one changes nothing");
  rightPanel.close(request);
  rightPanel.close(request);
  assert.equal(changes, 2);
  // ⌘\, the palette's Show diff, activity or terminal, and Terminal all change an agent's view.
  for (const ask of [() => laneView.toggleRaw("p", "Diff"), () => laneView.setTab("p", "Raw"), () => laneView.setTab("p", "Raw"), () => laneView.takeTheWheel("p")]) {
    ask();
    assert.equal(rightPanel.isOpen(request), true, "asking for the view already chosen opens it too");
    rightPanel.close(request);
  }
  laneView.openFile("p", "src/a.ts");
  assert.equal(rightPanel.isOpen(request), false, "opening a file is the panel's own choice, not a request to show it");
  stop();
});

test("a row chosen follows its agent and opens it; one agent of a request is on the right at a time", () => {
  laneView.reset();
  const followed: string[] = [];
  const store = { follow: (request: string, agent: string) => { followed.push(`${request}:${agent}`); } };
  const request = [{ threadId: "p" }, { threadId: "b" }];
  rightPanel.openAgent(store, "r", "p");
  rightPanel.openAgent(store, "r", "b");
  assert.deepEqual(followed, ["r:p", "r:b"]);
  rightPanel.close(request);
  assert.equal(rightPanel.isOpen(request), false, "Close puts the request's panel away, whichever agent it shows");
});

test("asking again for the view an agent already has shows it over its conversation", () => {
  laneView.reset();
  laneView.setTab("a", "Terminal");
  laneView.talk("a");
  assert.equal(laneView.talking("a"), true);
  let changes = 0;
  const stop = laneView.subscribe(() => changes++);
  // Run again or a run action while the panel shows the conversation: the view is Terminal already.
  laneView.setTab("a", "Terminal");
  stop();
  assert.equal(laneView.tab("a", "Diff"), "Terminal");
  assert.equal(laneView.talking("a"), false);
  assert.equal(changes, 1);
  assert.equal(laneView.talking("b"), true, "an agent opens on its conversation");
});
