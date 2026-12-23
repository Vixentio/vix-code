import assert from "node:assert/strict";
import { test } from "node:test";

import { parseProjectPulls, pullsProblem } from "../src/model/projectPulls.ts";
import { newRequest, type Request } from "../src/model/request.ts";
import { filterTasks, projectPullRows } from "../src/ui/taskRows.ts";

const status = (extra = {}) => ({ state: "open", review: "waiting", conflicts: false, passing: 2, running: 0, skipped: 0, unknown: false, failures: [], ...extra });
const pull = (number: number, title: string, hour: number, extra = {}) => ({
  number, url: `https://github.com/acme/web/pull/${number}`, title, author: "ada", branch: "ada/x", updatedAt: `2026-12-21T${hour}:00:00Z`, status: status(), ...extra,
});
const answer = (extra = {}) => ({
  repo: "acme/web", pulls: [pull(7, "Older", 10), pull(9, "Newer", 12, { status: status({ failures: [{ name: "Test", url: null }] }) }), pull(8, "Draft", 11, { status: status({ state: "draft" }) })],
  all: [7, 9, 8], mine: [9], review: [8, 55], more: { all: true, mine: false, review: false }, ...extra,
});

test("a project's lists are read field by field, and a list names only pull requests that came with it", () => {
  const read = parseProjectPulls(answer())!;
  assert.deepEqual(read.lists, { all: [7, 9, 8], mine: [9], review: [8] });
  assert.deepEqual(read.more, { all: true, mine: false, review: false });
  assert.equal(parseProjectPulls(null), null);
  assert.equal(parseProjectPulls({ repo: "acme/web" }), null);
  const odd = parseProjectPulls(answer({ pulls: [
    pull(1, "Elsewhere", 10, { url: "https://evil.example/acme/web/pull/1" }), pull(2, "Another number", 10, { url: "https://github.com/acme/web/pull/3" }),
    pull(4, "Merged", 10, { status: status({ state: "merged" }) }), pull(5, "", 10, { author: 5, branch: null, updatedAt: "never", status: status({ passing: -1, review: "x" }) }), "text",
  ], all: [1, 2, 4, 5] }))!;
  assert.deepEqual(odd.pulls, [{ number: 5, url: "https://github.com/acme/web/pull/5", title: "Pull request #5", author: null, branch: null, updatedAt: 0, status: status({ passing: 0 }) }]);
  assert.deepEqual(odd.lists.all, [5]);
  // On a company's own GitHub every address is on that host.
  const there = parseProjectPulls(answer({ repo: "git.acme.com/web/shop", pulls: [pull(1, "Here", 10, { url: "https://git.acme.com/web/shop/pull/1" }), pull(2, "Elsewhere", 10)], all: [1, 2] }))!;
  assert.deepEqual(there.lists.all, [1]);
});

test("rows are the chosen list, newest first, and only a pull request published here keeps its request", () => {
  const published: Request = {
    ...newRequest("00000001-2222-4222-8222-222222222222", "p1", "acme-web", "Refunds", 1), phase: "active",
    publication: { title: "Refunds", body: "", draft: false, status: "published", requiredChecks: [], pullRequest: { number: 9, url: "https://github.com/acme/web/pull/9", branch: "vixentio/refunds" } },
  };
  const read = parseProjectPulls(answer())!;
  const rows = projectPullRows(read, "all", [published]);
  assert.deepEqual(rows.map((row) => [row.number, row.title, row.state.word, row.by]), [[9, "Newer", "Open", "ada"], [8, "Draft", "Draft", "ada"], [7, "Older", "Open", "ada"]]);
  assert.deepEqual(rows[0]!.open, { kind: "pull", url: "https://github.com/acme/web/pull/9", request: published.id });
  assert.deepEqual(rows[1]!.open, { kind: "pull", url: "https://github.com/acme/web/pull/8", request: null });
  assert.equal(rows[0]!.live?.failures.length, 1);
  assert.equal(rows[1]!.live, undefined);
  assert.deepEqual(projectPullRows(read, "mine", []).map((row) => row.number), [9]);
  assert.deepEqual(projectPullRows(read, "review", []).map((row) => row.number), [8]);
  // The page's search and state filter work on them.
  assert.deepEqual(filterTasks(rows, { query: "#7", state: "all", project: null }).map((row) => row.number), [7]);
  assert.deepEqual(filterTasks(rows, { query: "", state: "needs-you", project: null }).map((row) => row.number), [9]);
});

test("a list that can't be read says what to do", () => {
  assert.match(pullsProblem({ reason: "ghSignedOut", message: "" }, false), /Sign in to GitHub with gh/);
  assert.match(pullsProblem({ reason: "noGitHub", message: "" }, false), /isn’t on GitHub/);
  const elsewhere = "This project’s origin is on git.acme.com. If that’s GitHub Enterprise, run gh auth login --hostname git.acme.com in Terminal, then try again.";
  assert.equal(pullsProblem({ reason: "ghSignedOut", message: elsewhere }, false), elsewhere);
  assert.match(pullsProblem({ reason: "ghUnavailable", message: "" }, true), /said last/);
});
