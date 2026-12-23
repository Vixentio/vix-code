// Shared by the pull request page and Keep it moving tests.
import type { PullPage, ReviewThread } from "../src/model/pullPage.ts";

export const HEAD = "0123456789abcdef0123456789abcdef01234567";

export function page(change: Partial<PullPage> = {}): PullPage {
  return {
    url: "https://github.com/acme/web/pull/128", number: 128, title: "Partial refunds", body: "Adds refunds.", state: "open",
    author: "ada", base: "main", head: "vixentio/refunds-0001", headSha: HEAD, mergeable: "mergeable", mergeState: "clean",
    review: "approved", checks: [{ name: "unit", result: "passing", url: null, job: null }], checksUnknown: false,
    conversation: [], threads: [], reviewers: [], methods: { squash: true, merge: false, rebase: true }, autoMergeAllowed: true,
    autoMerge: null, conflictFiles: null, ...change,
  };
}

export const thread = (change: Partial<ReviewThread> = {}): ReviewThread => ({
  path: "src/refund.ts", line: 42, side: "new", resolved: false, outdated: false,
  comments: [{ id: 501, author: "linus", body: "Round half to even.", at: null }], ...change,
});
