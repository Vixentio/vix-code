// Development only: a project's pull requests on GitHub (`?preview=tasks`), with Rust's answer made here.
//   &pulls=all|mine|review   that list chosen
//   &list=signedout|nogithub|bitbucket|failed|none   gh signed out, no GitHub origin, on Bitbucket, a failed read, nothing open
import { PULL_SCOPES, type PullList } from "../model/projectPulls.ts";
import type { PullStatus } from "../model/pullStatus.ts";
import { previewMergeList } from "./mergeRequest.ts";
import { PREVIEW_HOST, PREVIEW_PULL } from "./pullRequest.ts";

const params = () => new URLSearchParams(location.search);
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

function pull(number: number, title: string, author: string, branch: string, hours: number, status: Partial<PullStatus> = {}) {
  return {
    number, url: PREVIEW_PULL.replace("128", String(number)), title, author, branch, updatedAt: ago(hours),
    status: { state: "open", review: "waiting", conflicts: false, passing: 12, running: 0, skipped: 0, unknown: false, failures: [], ...status },
  };
}

const PULLS = [
  pull(141, "Bump the payment client to 9.2", "renovate[bot]", "renovate/payment-client-9.x", 0.4, { passing: 9, running: 3 }),
  pull(139, "Search matches SKUs as well as names", "grace", "grace/search-skus", 2, { review: "approved" }),
  pull(137, "Webhook retries with backoff", "linus", "linus/webhook-retries", 5, { passing: 11, failures: [{ name: "Integration tests", url: null }] }),
  pull(134, "Remove the old pricing page", "grace", "grace/drop-old-pricing", 26, { conflicts: true, review: "changesRequested" }),
  pull(131, "Keyboard focus on the date picker", "ada", "vixentio/keyboard-focus-on-0003", 30, { state: "draft" }),
  pull(128, "Partial refunds for EU orders", "ada", "vixentio/partial-refunds-0001", 3, { passing: 11, failures: [{ name: "Refund API tests", url: null }], review: "changesRequested" }),
  pull(119, "Audit log export as CSV", "mira", "mira/audit-export", 96, { skipped: 2, review: "waiting" }),
];

export function previewProjectPulls(): unknown {
  const word = params().get("list");
  if (word === "signedout" && PREVIEW_HOST !== "github.com") {
    throw { reason: "ghSignedOut", message: `This project’s origin is on ${PREVIEW_HOST}. If that’s GitHub Enterprise, run gh auth login --hostname ${PREVIEW_HOST} in Terminal, then try again.` };
  }
  if (word === "signedout") throw { reason: "ghSignedOut", message: "Sign in to GitHub with gh to see live status" };
  if (word === "nogithub") throw { reason: "noGitHub", message: "This project’s origin isn’t on GitHub, so it has no pull requests to list." };
  if (word === "bitbucket") throw { reason: "noGitHub", message: "This project is on Bitbucket. Vix Code reads pull requests and issues from GitHub. Everything else but Publish works here." };
  if (word === "gitlab") return previewMergeList();
  if (word === "glabout") throw { reason: "glabSignedOut", message: "Sign in to gitlab.com with glab: run glab auth login --hostname gitlab.com in Terminal, then try again." };
  if (word === "failed") throw { reason: "ghUnavailable", message: "Couldn’t read this project’s pull requests. Check your GitHub CLI access." };
  const repo = PREVIEW_HOST === "github.com" ? "acme/web" : `${PREVIEW_HOST}/acme/web`;
  const more = { all: false, mine: false, review: false };
  if (word === "none") return { repo, pulls: [], all: [], mine: [], review: [], more };
  return { repo, pulls: PULLS, all: PULLS.map((each) => each.number), mine: [131, 128], review: [137, 119], more };
}

export function pressPullList() {
  const label = PULL_SCOPES.find((each) => each.value === (params().get("pulls") as PullList | null))?.label;
  if (!label) return;
  setTimeout(() => {
    [...document.querySelectorAll<HTMLElement>("[role=radio]")].find((each) => each.textContent?.trim() === label)?.click();
  }, 1200);
}
