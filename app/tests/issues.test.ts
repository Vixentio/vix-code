import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canAssign, closesLine, issueLine, issueRequestText, parseGitHubIssues, parseIssueRef, parseLinearIssues, suggestedBranch, updatedWords, withCloses, BODY_CHARS,
  type IssueRef,
} from "../src/model/issues.ts";
import { generateDraft } from "../src/model/publication.ts";
import { newRequest } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";

const github: IssueRef = { source: "github", number: 12, title: "Login redirect loops on Safari", repo: "acme/web" };

test("Rust's GitHub answer is read again, the person's issues apart and nothing odd kept", () => {
  const parsed = parseGitHubIssues({
    repo: "acme/web",
    assigned: [{ number: 12, title: "Login\nredirect", body: "a\r\nb\u0007", labels: ["bug", 3, ""], updatedAt: "2026-12-19T10:00:00Z" }],
    open: [{ number: 12, title: "dup" }, { number: 9, title: "Theirs", truncated: true, updatedAt: "nope" }, { number: -1, title: "x" }, { number: 3 }],
    more: true,
  });
  assert.deepEqual(parsed, {
    repo: "acme/web",
    assigned: [{ number: 12, title: "Login redirect", body: "a\nb", truncated: false, labels: ["bug"], updatedAt: "2026-12-19T10:00:00Z" }],
    open: [{ number: 9, title: "Theirs", body: "", truncated: true, labels: [], updatedAt: null }],
    more: true,
    gitlab: false,
  });
  const lab = { repo: "gitlab.com/group/sub/web", assigned: [], open: [{ number: 3, title: "Ours" }], gitlab: true };
  assert.deepEqual([parseGitHubIssues(lab)?.gitlab, parseGitHubIssues(lab)?.open.length, parseGitHubIssues({ ...lab, gitlab: false })], [true, 1, null]);
  assert.equal(parseGitHubIssues({ repo: "acme/web/../x", assigned: [], open: [] }), null);
  assert.equal(parseGitHubIssues({ repo: "git.acme.com/web/shop", assigned: [], open: [] })?.repo, "git.acme.com/web/shop");
  assert.equal(parseGitHubIssues(null), null);
});

test("Linear items keep their key apart from the title", () => {
  assert.deepEqual(parseLinearIssues({ items: [
    { title: "ENG-12 Fix the login redirect", text: "It loops." },
    { title: "ENG-13: Tidy the parser" },
    { title: "No key here", text: "" },
    { text: "no title" },
  ] }), [
    { key: "ENG-12", title: "Fix the login redirect", body: "It loops." },
    { key: "ENG-13", title: "Tidy the parser", body: "" },
    { key: null, title: "No key here", body: "" },
  ]);
  assert.equal(parseLinearIssues({ items: "x" }), null);
});

test("an issue fills the request's words, bounded, and suggests Publish's branch", () => {
  assert.equal(issueLine(github), "#12 Login redirect loops on Safari");
  assert.equal(issueLine({ source: "linear", key: "ENG-4", title: "Tidy" }), "ENG-4 Tidy");
  assert.equal(issueRequestText(github, "Steps:\n1. Open"), "#12 Login redirect loops on Safari\n\nSteps:\n1. Open");
  assert.equal(issueRequestText(github, "  "), "#12 Login redirect loops on Safari");
  const long = issueRequestText(github, "y".repeat(BODY_CHARS + 50));
  assert.ok(long.endsWith("\n…"));
  assert.equal(long.length, issueLine(github).length + 2 + BODY_CHARS + 2);
  // The engine's rule: lower-case letters and digits, other runs a dash, at most 32 characters.
  assert.equal(suggestedBranch(github), "vixentio/12-login-redirect-loops-on-safar");
  assert.equal(suggestedBranch({ source: "linear", key: "ENG-4", title: "Tidy!" }), "vixentio/eng-4-tidy");
  assert.equal(suggestedBranch({ source: "linear", key: null, title: "—" }), "vixentio/task");
});

test("a GitHub issue's pull request closes it, once; Linear's never", () => {
  assert.equal(closesLine(github), "Closes #12");
  assert.equal(closesLine({ source: "linear", key: "ENG-4", title: "x" }), null);
  assert.equal(withCloses("Summary", github), "Summary\n\nCloses #12");
  assert.equal(withCloses("", github), "Closes #12");
  assert.equal(withCloses("Fixes #12 as asked", github), "Fixes #12 as asked");
  assert.equal(withCloses("Closes #120", github), "Closes #120\n\nCloses #12");
  assert.equal(withCloses("Summary", undefined), "Summary");
  const request = { ...newRequest("r1", "p1", "web", "#12 Login redirect", 1, "auto"), issue: github };
  assert.ok(generateDraft(request).body.endsWith("Closes #12"));
});

test("a saved request keeps its issue only when it reads as one", () => {
  assert.deepEqual(parseIssueRef(github), github);
  assert.deepEqual(parseIssueRef({ source: "linear", key: "bad key", title: "x" }), { source: "linear", key: null, title: "x" });
  assert.equal(parseIssueRef({ source: "github", number: 1, title: "x", repo: "nope" }), undefined);
  assert.equal(parseIssueRef({ source: "jira", title: "x" }), undefined);
  const saved = { ...newRequest("0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f", "p1", "web", "x", 1, "auto"), issue: { ...github, extra: "<b>" } };
  assert.deepEqual(parseSaved(saved, 2)?.issue, github);
  const bad = { ...saved, issue: { source: "github", number: "12" } };
  assert.equal(parseSaved(bad, 2)?.issue, undefined);
});

test("when an issue last changed, in a few words", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  assert.equal(updatedWords("2026-12-20T11:59:30Z", now), "just now");
  assert.equal(updatedWords("2026-12-20T11:20:00Z", now), "40 min ago");
  assert.equal(updatedWords("2026-12-20T07:00:00Z", now), "5 h ago");
  assert.equal(updatedWords("2026-12-19T07:00:00Z", now), "yesterday");
  assert.equal(updatedWords("2026-12-10T07:00:00Z", now), "10 days ago");
  assert.equal(updatedWords(null, now), null);
});

test("Assign me is offered only for a GitHub issue that isn't already the person's", () => {
  const list = parseGitHubIssues({ repo: "acme/web", assigned: [{ number: 12, title: "Mine" }], open: [{ number: 15, title: "Open" }] });
  assert.equal(canAssign(list, { source: "github", number: 12, title: "Mine", repo: "acme/web" }), false);
  assert.equal(canAssign(list, { source: "github", number: 15, title: "Open", repo: "acme/web" }), true);
  assert.equal(canAssign(list, { source: "linear", key: "ENG-1", title: "Linear" }), false);
  assert.equal(canAssign(null, { source: "github", number: 15, title: "Open", repo: "acme/web" }), true);
});
