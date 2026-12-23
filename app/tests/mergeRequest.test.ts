import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePublishPreflight, publishHoldupInfo } from "../src/model/host.ts";
import { closesLine, withCloses } from "../src/model/issues.ts";
import { mayMerge, mergePlace, parseMergePage, pullName, pullTitle } from "../src/model/mergeRequest.ts";
import { parseProjectPulls, pullsProblem } from "../src/model/projectPulls.ts";
import { checkedPublication, followUpWords } from "../src/model/publication.ts";
import type { Request } from "../src/model/request.ts";
import { projectPullRows, pullRequestRows } from "../src/ui/taskRows.ts";
import { windowTitle } from "../src/ui/useWindows.ts";

const url = "https://gitlab.com/acme/shop/web/-/merge_requests/7";
const page = (extra = {}) => ({
  url, number: 7, title: "Refunds", body: "Words.", state: "open", author: "ada.l", base: "main", head: "ada/refunds", headSha: "a".repeat(40), blocked: null,
  pipeline: "passing", jobs: [{ name: "test", result: "passing", note: null }, { name: "x", result: "new word" }],
  discussions: [{ path: "a.ts", line: 4, resolved: true, comments: [{ author: "grace", body: "Rounding?", at: null }] }, { comments: [] }], moreDiscussions: false, ...extra,
});

test("only GitLab's own form of a merge request's address is one", () => {
  assert.deepEqual(mergePlace(url), { host: "gitlab.com", number: 7 });
  for (const bad of [null, "https://github.com/a/b/-/merge_requests/7", "http://gitlab.com/a/b/-/merge_requests/7", "https://gitlab.com/a/-/merge_requests/7", "https://localhost/a/b/-/merge_requests/7",
    "https://gitlab.com/a/../b/-/merge_requests/7", "https://gitlab.com/a/b/-/merge_requests/07", "https://gitlab.com/a/b/-/merge_requests/7?x", "https://gitlab.com/a/b/pull/7"]) {
    assert.equal(mergePlace(bad), null, String(bad));
  }
});

test("a page is read field by field, and merging needs GitLab's yes and a commit", () => {
  const read = parseMergePage(page())!;
  assert.deepEqual([read.jobs?.length, read.discussions?.length, mayMerge(read)], [1, 1, true]);
  for (const no of [{ blocked: "It needs an approval first." }, { blocked: undefined }, { state: "draft" }, { headSha: null }, { base: null }]) assert.equal(mayMerge(parseMergePage(page(no))!), false);
  assert.equal(parseMergePage(page({ jobs: null }))!.jobs, null, "unread isn't none");
  for (const bad of [null, page({ number: 8 }), page({ state: "locked" }), page({ url: "https://gitlab.com/a" })]) assert.equal(parseMergePage(bad), null);
});

test("a GitLab project's list shows no checks or review it wasn't told", () => {
  const status = { state: "open", review: "waiting", conflicts: true, passing: 0, running: 0, skipped: 0, unknown: true, failures: [] };
  const raw = { gitlab: true, repo: "gitlab.com/acme/shop/web", pulls: [{ number: 7, url, title: "Refunds", author: "ada.l", branch: "x", updatedAt: "2026-12-21T10:00:00Z", status }], all: [7], mine: [], review: [], more: {} };
  const [row] = projectPullRows(parseProjectPulls(raw)!, "all", []);
  assert.deepEqual([row!.merge, row!.words?.checks, row!.words?.review, row!.words?.conflict?.word], [true, [], null, "Conflicts"]);
  assert.deepEqual(row!.open, { kind: "pull", url, request: null });
  assert.equal(parseProjectPulls({ ...raw, gitlab: false })!.pulls.length, 0);
  const out = "Sign in to gitlab.com with glab: run glab auth login --hostname gitlab.com in Terminal, then try again.";
  assert.equal(pullsProblem({ reason: "glabSignedOut", message: out }, false), out);
  assert.equal(windowTitle({ kind: "pull", url, request: null }, { requests: {}, terminalPages: [] }, () => ""), "Merge request !7");
});

test("who was asked to review is read, and nothing that isn't a name", () => {
  assert.deepEqual(parseMergePage(page({ reviewers: ["mira", 4, ""] }))!.reviewers, ["mira"]);
  assert.deepEqual(parseMergePage(page())!.reviewers, []);
});

test("Publish on GitLab says merge request, and how to set glab up", () => {
  const raw = { branch: "vixentio/x", requiredChecks: [], remoteHost: "gitlab.acme.com", gitHubStatus: "notSignedIn", blocker: "signed_out", codeHost: "gitlab" };
  const preflight = parsePublishPreflight(raw);
  const out = publishHoldupInfo("signed_out", preflight.remoteHost, preflight.codeHost);
  assert.deepEqual([out.title, out.recovery], ["Sign in to gitlab.acme.com to finish publishing", null]);
  assert.match(out.detail, /glab auth login --hostname gitlab\.acme\.com/);
  assert.equal(publishHoldupInfo("github_cli_missing", "gitlab.com", "gitlab").recovery, null);
  assert.equal(publishHoldupInfo("signed_out", "gitlab.com").title, "Publish doesn’t work with GitLab", "an engine without it");
  assert.equal(parsePublishPreflight({ ...raw, codeHost: "other" }).codeHost, undefined);
  assert.equal(checkedPublication({ ...raw, blocker: null, gitHubStatus: "ready" }).status, "ready");
  assert.equal(checkedPublication({ ...raw, blocker: null }).error, "Couldn’t confirm that GitLab is ready.");

  const pull = { number: 7, url, branch: "vixentio/x" };
  assert.deepEqual([pullName(pull), pullTitle(pull)], ["merge request !7", "Merge request !7"]);
  assert.equal(pullTitle({ number: 7, url: "https://github.com/a/b/pull/7" }), "Pull request #7");
  const published = { status: "ready", title: "T", body: "", draft: false, followUp: true, pullRequest: pull, files: [{ path: "a", change: "modified" }] };
  assert.equal(followUpWords(published as never), "Adds 1 changed file to merge request !7 as one commit.");
  const request = { id: "r", projectName: "Web", title: "T", instruction: "T", lanes: [], updatedAt: 1, publication: { ...published, status: "published", followUp: undefined } } as unknown as Request;
  const [row] = pullRequestRows([request], []);
  assert.deepEqual([row!.merge, row!.url, row!.open], [true, undefined, { kind: "pull", url, request: "r" }], "gh is never asked about it");
});

test("a merge request closes the GitLab issue it came from", () => {
  const issue = { source: "gitlab" as const, number: 4, title: "x", repo: "acme/shop/web" };
  assert.equal(closesLine(issue), "Closes #4");
  assert.equal(withCloses("Summary", issue), "Summary\n\nCloses #4");
});

test("a reply goes only where GitLab gave a discussion's own id", () => {
  const id = "6a9c1750b37d513a43987b574953fceb50b03ce7";
  const comments = [{ author: "grace", body: "Rounding?", at: null }];
  const read = parseMergePage(page({ discussions: [{ id, comments }, { id: "../notes", comments }, { id: null, comments }] }))!;
  assert.deepEqual(read.discussions!.map((each) => each.id), [id, null, null]);
});
