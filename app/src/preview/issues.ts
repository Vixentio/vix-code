// New request › From an issue in the preview (gap 1.5; model/issues.ts):
//   &issues=open      the sheet open on the project's GitHub issues, the person's first (on ?preview=firstrun&projects=1
//                     or any scenario with a project; it opens from New request)
//   &issues=picked    the same with #482 chosen and "Assign me" ticked
//   &issues=linear    a connected Linear account too, its tab chosen
//   &issues=used      #482 used: the request's words filled, and the line under the box
//   &issues=gitlab    a GitLab project's issues
//   &issues=signedout gh is signed out;  &issues=nogithub  the project's origin isn't on GitHub;  &issues=none  no open issues

import { issueAddress, type WritableIssue } from "../model/issueReply.ts";
import type { IssueRef } from "../model/issues.ts";

const H = 3_600_000;
const now = Date.now();
const at = (hoursAgo: number) => new Date(now - hoursAgo * H).toISOString();

const REPO = "acme/acme-web";
const assigned = [
  { number: 482, title: "Checkout button stays disabled after a failed card", labels: ["bug", "checkout"], updatedAt: at(3), truncated: false,
    body: "When a card is declined, **Pay** stays disabled until the page reloads.\n\n### Steps\n1. Add an item to the cart\n2. Pay with `4000 0000 0000 0002`\n3. Fix the card and try again\n\n### Expected\nThe button comes back once the error shows.\n\n- Safari 18 and Chrome 131\n- Started after #455" },
  { number: 471, title: "Order history paginates past the last page", labels: ["bug"], updatedAt: at(28), truncated: false, body: "Next stays enabled on the last page and shows an empty list." },
];
const open = [
  { number: 490, title: "Add a dark theme to the receipt emails", labels: ["enhancement"], updatedAt: at(1), truncated: false, body: "Receipts look washed out in dark mail clients." },
  { number: 486, title: "Search should match SKUs as well as names", labels: ["search"], updatedAt: at(9), truncated: false, body: "" },
  { number: 479, title: "Flaky test: cart totals with three currencies", labels: ["tests", "flaky"], updatedAt: at(50), truncated: false, body: "Fails about one run in twenty on CI." },
  { number: 463, title: "Move the address form to the new form fields", labels: [], updatedAt: at(240), truncated: false, body: "" },
];

export function issuesWord(): string | null {
  return new URLSearchParams(location.search).get("issues");
}

const FROM: Record<string, IssueRef> = {
  github: { source: "github", number: 482, title: assigned[0]!.title, repo: REPO },
  gitlab: { source: "gitlab", number: 482, title: assigned[0]!.title, repo: "gitlab.com/acme/shop/acme-web" },
  linear: { source: "linear", key: "WEB-212", title: "Retry failed webhooks with backoff", workspace: "acme" },
};
const reply = () => new URLSearchParams(location.search).get("reply");

/** The issue the first published request came from (`&from=…`), or null. */
export const previewFromIssue = (): IssueRef | null => FROM[new URLSearchParams(location.search).get("from") ?? ""] ?? null;

let reads = 0;
/** The issue a request came from, as Rust answers it (`&reply=…`). */
function previewReply(command: string): unknown {
  const now = { url: issueAddress(previewFromIssue() as WritableIssue), open: reply() !== "closed", posted: false };
  if (command === "issue_now") {
    if (reply() === "offline" && reads++ > 0) throw { reason: "issueUnreadable", message: "Couldn’t read the issue. Check your connection and that you can open it, then try again." };
    return now;
  }
  if (reply() === "unsure" || reply() === "offline") throw { reason: "issueUnsure", message: "It’s not clear whether the comment was posted." };
  return command === "issue_close" ? { ...now, open: false } : { ...now, posted: true };
}

/** A Linear issue's own way (`&from=linear&reply=comment|connect|off|unsure|posted`), as Rust answers it. */
function previewLinear(command: string): unknown {
  const now = { url: "https://linear.app/acme/issue/WEB-212", title: "Retry failed webhooks with backoff", open: true, posted: null };
  if (command === "linear_reply_state") return reply() === "connect" || reply() === "off" ? reply() : "ready";
  if (command === "linear_reply_issue") return now;
  if (reply() === "unsure" && command !== "linear_reply_open") throw { reason: "issueUnsure", message: "Linear doesn’t show it yet. Read the issue again in a minute, or look at it in Linear." };
  return command === "linear_reply_comment" ? { ...now, posted: true } : null;
}

/** Opens what `&reply=…` names, and presses it where that is the point. */
export function openReplyPreview() {
  const word = reply();
  if (!word) return;
  const press = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => !button.disabled && button.textContent?.trim() === label)?.click();
  const steps: (() => void)[] = [() => press(word === "close" || word === "closed" ? "Close the issue…" : previewFromIssue()?.source === "linear" ? "Comment on WEB-212…" : "Comment on the issue…")];
  if (word === "secret") steps.push(() => {
    const box = document.querySelector<HTMLTextAreaElement>('[aria-label="The comment"]');
    if (!box) return;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, `Done. The key was ghp_${"a1B2".repeat(9)}`);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (["unsure", "offline", "posted"].includes(word)) steps.push(() => press("Post comment"));
  steps.forEach((step, index) => setTimeout(step, 1_500 + index * 600));
}

/** Answers the issue commands, or undefined for any other. */
export function previewIssues(command: string): unknown {
  const word = issuesWord();
  if (command === "issue_now" || command === "issue_comment" || command === "issue_close") return previewReply(command);
  if (command.startsWith("linear_reply_")) return previewLinear(command);
  if (command === "project_issues") {
    if (word === "signedout") throw { reason: "ghSignedOut", message: "Sign in to GitHub with gh to see live status" };
    if (word === "nogithub") throw { reason: "noGitHub", message: "This project's origin isn't on GitHub, so it has no GitHub issues to start from." };
    if (word === "none") return { repo: REPO, assigned: [], open: [], more: false };
    return word === "gitlab" ? { repo: "gitlab.com/acme/shop/acme-web", assigned, open, more: false, gitlab: true } : { repo: REPO, assigned, open, more: false };
  }
  if (command === "project_issue_assign") return null;
  if (command === "connectors_linear_issues") {
    return { slug: "LINEAR_LIST_LINEAR_ISSUES", truncated: false, items: [
      { title: "WEB-212 Retry failed webhooks with backoff", url: "https://linear.app/acme/issue/WEB-212/x", text: "Stripe webhooks that fail once are never retried." },
      { title: "WEB-208 Remove the old pricing page", url: "https://linear.app/acme/issue/WEB-208/x", text: "" },
      { title: "WEB-199 Audit the cookie banner copy", url: "https://linear.app/acme/issue/WEB-199/x", text: "Legal asked for plainer words." },
    ] };
  }
  if (command === "connectors_list" && word === "linear") {
    return { accounts: [{ id: "ca_linear_acme", toolkit: "linear", label: null, state: "active" }] };
  }
  return undefined;
}

/** Opens the sheet (and picks, or uses, an issue) once New request is on screen. */
export function openIssuePreview() {
  const word = issuesWord();
  if (!word) return;
  const click = (selector: string, text?: string) => {
    const found = [...document.querySelectorAll<HTMLElement>(selector)].find((el) => !text || el.textContent?.includes(text));
    found?.click();
    return !!found;
  };
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (tries > 60) { clearInterval(timer); return; }
    if (!document.querySelector('[role="dialog"][aria-labelledby="issue-title"]')) {
      if (!click('[role="menuitem"]', "Start from an issue")) return;
      return;
    }
    if (word === "linear") {
      if (!click('[role="tab"]', "Linear")) return;
      clearInterval(timer);
      setTimeout(() => click('[aria-label="Issues"] button', "Retry failed webhooks"), 400);
      return;
    }
    if (word === "picked" || word === "used") {
      if (!click('[aria-label="Issues"] button', "Checkout button")) return;
      clearInterval(timer);
      setTimeout(() => {
        const box = document.querySelector<HTMLInputElement>('[aria-labelledby="issue-title"] input[type="checkbox"]');
        box?.click();
        if (word === "used") setTimeout(() => click("button", "Use issue"), 150);
      }, 200);
      return;
    }
    clearInterval(timer);
  }, 150);
}
