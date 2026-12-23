import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fileReference, insertMention, lanePath, mentionAt, MENTION_TOO_LONG, otherOptions, parseLaneFiles, terminalMention,
  type TerminalOutput,
} from "../src/model/mentions.ts";

test("an @ opens at the start or after a space, and closes at a space", () => {
  assert.deepEqual(mentionAt("@", 1), { start: 0, query: "" });
  assert.deepEqual(mentionAt("look at @src/Car", 16), { start: 8, query: "src/Car" });
  assert.deepEqual(mentionAt("(@pri", 5), { start: 1, query: "pri" });
  assert.equal(mentionAt("mail me@example.com", 19), null);
  assert.equal(mentionAt("@src done", 9), null);
  assert.deepEqual(mentionAt("@src done", 4), { start: 0, query: "src" });
  assert.equal(mentionAt("@" + "a".repeat(201), 202), null);
});

test("only paths inside the copy are ever offered", () => {
  for (const good of ["src/App.tsx", "README.md", ".github/workflows/ci.yml", "a b/c d.ts"]) assert.equal(lanePath(good), good);
  for (const bad of ["/etc/passwd", "../outside", "src/../../x", "./x", "a//b", "C:/x", "a\\b", ".git/config", ".GIT/HEAD", "x\u0000y", "", 4, null])
    assert.equal(lanePath(bad), null, String(bad));
  assert.deepEqual(parseLaneFiles({ files: ["src/a.ts", "../b", "/c", "d.ts"], truncated: true }), { files: ["src/a.ts", "d.ts"], truncated: true });
  assert.deepEqual(parseLaneFiles(null), { files: [], truncated: false });
});

test("a file goes in as its path, quoted when it has spaces", () => {
  assert.equal(fileReference("src/App.tsx"), "@src/App.tsx");
  assert.equal(fileReference("docs/my notes.md"), "@`docs/my notes.md`");
  assert.deepEqual(insertMention("look at @Ap please", { start: 8, query: "Ap" }, { kind: "file", path: "src/App.tsx" }, 4000),
    { value: "look at @src/App.tsx please", caret: 20 });
  assert.deepEqual(insertMention("@Ap", { start: 0, query: "Ap" }, { kind: "file", path: "src/App.tsx" }, 4000),
    { value: "@src/App.tsx ", caret: 13 });
  assert.deepEqual(insertMention("@x", { start: 0, query: "x" }, { kind: "file", path: "../x" }, 4000), { error: "There’s nothing to add from it yet." });
});

const terminal = (text: string): TerminalOutput => ({ id: "t", title: "dev", text });

test("a terminal's last output and the to-do list go in as blocks of their own, bounded", () => {
  const lines = Array.from({ length: 100 }, (_, n) => `\x1b[32mline ${n}\x1b[0m`).join("\r\n");
  const quote = terminalMention(terminal(lines))!;
  assert.match(quote, /^Output from the terminal “dev” \(its last lines\):\n```text\nline 60\n/);
  assert.ok(quote.endsWith("line 99\n```"));
  assert.equal(terminalMention(terminal("\x1b[0m  \r\n")), null);
  const made = insertMention("Fix this @term", { start: 9, query: "term" }, { kind: "terminal", terminal: terminal("boom\n") }, 4000);
  assert.ok("value" in made);
  assert.equal(made.value, "Fix this \nOutput from the terminal “dev”:\n```text\nboom\n```\n\n");
  const todos = insertMention("@to", { start: 0, query: "to" }, { kind: "todos", items: [{ text: "Read", status: "completed" }, { text: "Fix", status: "pending" }] }, 4000);
  assert.deepEqual(todos, { value: "The agent’s to-do list:\n- [x] Read\n- [ ] Fix\n\n", caret: 46 });
  assert.deepEqual(insertMention("a".repeat(3990) + " @to", { start: 3991, query: "to" }, { kind: "todos", items: [{ text: "Read", status: "pending" }] }, 4000),
    { error: MENTION_TOO_LONG });
});

test("terminals with output and the list are offered for what's typed after @", () => {
  const terminals = [terminal("ready\n"), { id: "e", title: "empty", text: "" }, { id: "w", title: "watch", text: "ok" }];
  const todos = [{ text: "Fix", status: "pending" as const }];
  assert.deepEqual(otherOptions("", terminals, todos).map((o) => o.kind === "terminal" ? o.terminal.id : o.kind), ["t", "w", "todos"]);
  assert.deepEqual(otherOptions("wat", terminals, todos).map((o) => o.kind === "terminal" ? o.terminal.id : o.kind), ["w"]);
  assert.deepEqual(otherOptions("pl", terminals, todos).map((o) => o.kind), ["todos"]);
  assert.deepEqual(otherOptions("", [], null), []);
});
