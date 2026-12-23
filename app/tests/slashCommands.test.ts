import assert from "node:assert/strict";
import { test } from "node:test";

import {
  emptyLocation,
  expandCommandBody,
  filterSlashItems,
  mergeSlashItems,
  needsArguments,
  noMatchWords,
  parseSlashBody,
  parseSlashList,
  SLASH_WORDS,
  SOURCE_LABEL,
  splitArgs,
  teamSlashItems,
  type SlashItem,
} from "../src/model/slashCommands.ts";
import { insertPrompt, parseTeamPrompts } from "../src/model/teamSetup.ts";

const P1 = "5d000000-0000-4000-a000-000000000001";
const P2 = "5d000000-0000-4000-a000-000000000002";
const OLIVE = "00000000-0000-4000-a000-0000000000a1";

test("parses slash list and body defensively, dropping malformed items", () => {
  const parsed = parseSlashList({
    truncated: true,
    items: [
      { id: "id-1", name: "frontend:audit", description: "Check tokens\tand spacing", argumentHint: "[path]", source: "project", kind: "command" },
      { id: "id-2", name: "daily", description: "Daily summary", argumentHint: null, source: "user", kind: "skill" },
      { id: "id-bad-name", name: "../escape", description: "bad", source: "project", kind: "command" },
      { id: "id-bad-space", name: "has space", description: "bad", source: "project", kind: "command" },
      { id: "", name: "no-id", description: "bad", source: "project", kind: "command" },
      { id: "id-bad-source", name: "x", description: "bad", source: "other", kind: "command" },
      null,
    ],
  });
  assert.equal(parsed.truncated, true);
  assert.deepEqual(parsed.items, [
    { id: "id-1", name: "frontend:audit", description: "Check tokens and spacing", argumentHint: "[path]", source: "project", kind: "command" },
    { id: "id-2", name: "daily", description: "Daily summary", argumentHint: null, source: "user", kind: "skill" },
  ]);
  assert.deepEqual(parseSlashList(null), { items: [], truncated: false });

  assert.deepEqual(parseSlashBody({ id: "id-1", body: "Line 1\r\nLine 2", hasShell: true, truncated: false }), {
    id: "id-1", body: "Line 1\nLine 2", hasShell: true, truncated: false,
  });
  assert.equal(parseSlashBody({ id: "id-1", body: "bad\u0000byte", hasShell: false }), null);
  assert.equal(parseSlashBody(null), null);
});

test("merges Project, Yours, and Team prompts and filters by name, nested segment, and description", () => {
  const team = parseTeamPrompts({
    prompts: [
      { id: P1, share: OLIVE, kind: "prompt", name: "Release notes", latest: 1, body: "Draft release notes for this change" },
      { id: P2, share: OLIVE, kind: "instruction", name: "Standing rule", latest: 1, body: "Never shown in slash" },
    ],
  }).prompts;
  const disk: SlashItem[] = [
    { id: "u1", name: "daily", description: "Summarize today", argumentHint: null, source: "user", kind: "command" },
    { id: "p1", name: "frontend:audit", description: "Audit UI accessibility", argumentHint: "[dir]", source: "project", kind: "command" },
    { id: "p2", name: "review", description: "Review staged diff", argumentHint: "[scope]", source: "project", kind: "command" },
    { id: "p3", name: "audit-security", description: "Check auth rules", argumentHint: null, source: "project", kind: "skill" },
  ];

  const merged = mergeSlashItems(disk, team);
  assert.deepEqual(merged.map((i) => `${i.source}:${i.name}`), [
    "project:frontend:audit",
    "project:review",
    "project:audit-security",
    "user:daily",
    "team:Release notes",
  ]);
  assert.equal(teamSlashItems(team).length, 1);

  // Prefix beats colon-segment prefix, which beats contains.
  const audit = filterSlashItems(merged, "audit");
  assert.deepEqual(audit.items.map((i) => i.name), ["audit-security", "frontend:audit"]);

  // Description match works when name doesn't match.
  const a11y = filterSlashItems(merged, "accessibility");
  assert.deepEqual(a11y.items.map((i) => i.name), ["frontend:audit"]);

  // Empty query returns items in source order.
  assert.equal(filterSlashItems(merged, "").totalMatches, 5);
});

test("filters 200+ commands fast and caps rendered list cleanly", () => {
  const many: SlashItem[] = Array.from({ length: 240 }, (_, i) => ({
    id: `cmd-${i}`,
    name: `group${i % 10}:task-${String(i).padStart(3, "0")}`,
    description: `Run task number ${i}`,
    argumentHint: i % 3 === 0 ? "[target]" : null,
    source: i < 200 ? "project" : "user",
    kind: i % 2 === 0 ? "command" : "skill",
  }));
  // The best of five: a busy computer slows one run, slow code slows them all.
  let filtered = filterSlashItems(many, "task-0", 50);
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    filtered = filterSlashItems(many, "task-0", 50);
    return performance.now() - start;
  });
  assert.ok(Math.min(...times) < 50, `Expected fast filtering, took ${Math.min(...times)}ms`);
  assert.equal(filtered.totalMatches, 100);
  assert.equal(filtered.items.length, 50);
  assert.equal(filtered.items[0]!.name, "group0:task-000");
});

test("expands $ARGUMENTS, positional args, and Gemini {{args}} visibly", () => {
  assert.equal(needsArguments("Check $ARGUMENTS now", null), true);
  assert.equal(needsArguments("Check {{args}} now", null), true);
  assert.equal(needsArguments("Check $1 against $2", null), true);
  assert.equal(needsArguments("Plain body", "[file]"), true);
  assert.equal(needsArguments("Plain body", null), false);

  assert.deepEqual(splitArgs('src/auth.ts "login flow" \'edge case\''), ["src/auth.ts", "login flow", "edge case"]);

  assert.deepEqual(expandCommandBody("Review $ARGUMENTS carefully.", "src/auth.ts"), {
    text: "Review src/auth.ts carefully.",
    caret: "Review src/auth.ts carefully.".length,
  });
  assert.deepEqual(expandCommandBody("Summarize {{args}} cleanly.", "last 5 commits"), {
    text: "Summarize last 5 commits cleanly.",
    caret: "Summarize last 5 commits cleanly.".length,
  });
  assert.deepEqual(expandCommandBody("Compare $1 with $2.", 'old.ts "new file.ts"'), {
    text: "Compare old.ts with new file.ts.",
    caret: "Compare old.ts with new file.ts.".length,
  });
  // Empty arguments leave the caret right where $ARGUMENTS stood.
  assert.deepEqual(expandCommandBody("Review $ARGUMENTS carefully.", ""), {
    text: "Review  carefully.",
    caret: 7,
  });
  // No placeholder + provided args appends cleanly after a blank line.
  assert.deepEqual(expandCommandBody("Check style rules.", "app/src/ui"), {
    text: "Check style rules.\n\napp/src/ui",
    caret: 30,
  });
  // insertPrompt honors the optional caret offset.
  assert.deepEqual(
    insertPrompt("Please /rev now", { start: 7, query: "rev", caret: 7 }, "Review  carefully."),
    { value: "Please Review  carefully. now", caret: 14 },
  );
});

test("all slash UI copy uses plain words without em dashes, exclamation marks, or Orchestrator", () => {
  const lines = [
    ...Object.values(SOURCE_LABEL),
    ...Object.values(SLASH_WORDS),
    noMatchWords("audit"),
    emptyLocation("claudeCode", true).text,
    emptyLocation("codex", true).text,
    emptyLocation("gemini", true).text,
    emptyLocation("opencode", true).text,
    emptyLocation(null, false).text,
  ];
  for (const line of lines) {
    assert.doesNotMatch(line, /[!—]|Orchestrator/, line);
  }
  assert.match(emptyLocation("claudeCode", true).text, /\.claude\/commands\//);
  assert.match(emptyLocation("codex", true).text, /\.agents\/skills\//);
  assert.match(emptyLocation("gemini", true).text, /\.gemini\/commands\//);
  assert.match(emptyLocation("opencode", true).text, /\.opencode\/commands\//);
});
