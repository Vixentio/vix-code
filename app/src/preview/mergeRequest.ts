// Development only: a merge request on GitLab (`?preview=tasks&open=merge`), with Rust's answer made here.
//   &mr=blocked|merged|unread   a failing pipeline, merged, jobs and comments that couldn't be read
//   &mr=onereviewer            GitLab kept one reviewer of those asked
//   &merge=ask                  the merge sheet open
//   &list=gitlab|glabout        in Tasks: the project's merge requests, or glab signed out
import type { Store } from "../store.ts";

const URL_ = "https://gitlab.com/acme/shop/web/-/merge_requests/";
const params = () => new URLSearchParams(location.search);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function row(number: number, title: string, author: string, branch: string, minutes: number, status = {}) {
  return { number, url: `${URL_}${number}`, title, author, branch, updatedAt: ago(minutes),
    status: { state: "open", review: "waiting", conflicts: false, passing: 0, running: 0, skipped: 0, unknown: true, failures: [], ...status } };
}

export const previewMergeList = () => ({
  gitlab: true, repo: "gitlab.com/acme/shop/web", pulls: [
    row(52, "Partial refunds for EU orders", "ada", "ada/partial-refunds", 40), row(49, "Search matches SKUs as well as names", "grace", "grace/search-skus", 300),
    row(47, "Remove the old pricing page", "grace", "grace/drop-old-pricing", 1500, { conflicts: true }), row(44, "Audit log export as CSV", "mira", "mira/audit-export", 5200, { state: "draft" }),
  ], all: [52, 49, 47, 44], mine: [52], review: [49], more: { all: false, mine: false, review: false },
});

export function previewMergeCommand(command: string, args: Record<string, unknown>): unknown {
  const word = params().get("mr");
  if (command === "merge_request_request_reviewers" && word === "onereviewer") {
    throw { reason: "reviewersNotKept", message: "GitLab didn’t keep every reviewer. Some GitLab plans take only one. Check the list here before you ask again." };
  }
  if (command !== "merge_request_page") return null;
  const job = (name: string, result = "passing", note: string | null = null) => ({ name, result, note, url: null });
  return {
    url: args.url, number: 52, title: "Partial refunds for EU orders", state: word === "merged" ? "merged" : "open", author: "ada", base: "main", head: "ada/partial-refunds",
    headSha: "4f2a9c1e".repeat(5), body: "Support can refund part of an EU order by line item or amount.\n\n- The refund endpoint takes line items or an amount\n- Full refunds work as before",
    blocked: word === "blocked" ? "Its pipeline isn’t passing. Vix Code merges only when it passes." : word === "merged" ? "This merge request isn’t open." : null,
    pipeline: word === "blocked" ? "failing" : "passing",
    jobs: word === "unread" ? null : [job("lint"), job("unit tests", word === "blocked" ? "failing" : "passing"), job("browser tests", "skipped", "failed, but may fail"), job("deploy to staging", "skipped", "started by hand")],
    discussions: word === "unread" ? null : [
      { id: "1a".repeat(20), path: null, line: null, resolved: false, comments: [{ author: "grace", body: "Tried it on staging with two line items. The credit note is right.", at: ago(90) }] },
      { id: "2b".repeat(20), path: "src/orders/refund.ts", line: 31, resolved: false, comments: [
        { author: "mira", body: "Does this round per line or on the total?", at: ago(70) }, { author: "ada", body: "Per line, like `invoice.ts`.", at: ago(62) }] },
      { id: "3c".repeat(20), path: "src/orders/refund.ts", line: 12, resolved: true, comments: [{ author: "mira", body: "This name is hard to read.", at: ago(75) }] },
    ],
    moreDiscussions: false, reviewers: word === "noreviewer" ? [] : ["mira"],
  };
}

export function seedMergePage(store: Store) {
  store.show({ kind: "pull", url: `${URL_}52`, request: null });
  if (params().get("merge") === "ask") setTimeout(() => [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === "Merge")?.click(), 1200);
}
