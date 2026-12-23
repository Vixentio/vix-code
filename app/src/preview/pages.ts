// Development only: Tasks and Automations (`?preview=tasks`, `?preview=automations`).
//   &pr=open|failing|merged|closed|signedout|unavailable   GitHub status for Tasks (mixed by default)
//   &tab=requests            Tasks › Requests (Pull requests by default)
//   &tab=runs                Automations › Runs
//   &empty=1                 nothing yet: no request here, no team work, no bot, no routine
//   &signedout=1             working without an account (this computer's rows only)
//   &followup=working|ready|moved   with &open=review: a follow-up round on #128 running, finished and checked (Add to
//                            pull request), or refused because someone else pushed to the branch
//   &measure=1               after the window drew, opens the page from New request and writes how long its first
//                            paint took on <html data-paint-ms> (performance.now() around the change of view)
// Rust's request store answers this computer's saved requests (three published, one cloud lane with a pull request);
// Team work is the preview's usual list; bots are the local bots' preview and the teams' routines.

import { previewFromIssue } from "./issues.ts";
import { pressPullList } from "./projectPulls.ts";
import type { PullStatus } from "../model/pullStatus.ts";
import type { Store } from "../store.ts";
import { seedMergePage } from "./mergeRequest.ts";
import { PREVIEW_REPO, previewMerge, seedPullPage, seedPullReview } from "./pullRequest.ts";
import { newThread } from "../model/thread.ts";
import { newRequest, type Lane, type Request } from "../model/request.ts";

const params = () => new URLSearchParams(location.search);
const thread = (n: number) => `9e5c1111-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;
const requestId = (n: number) => `7b4d1111-1a2b-4c3d-8e4f-0000000000${String(n).padStart(2, "0")}`;
const SHARE_ACME = "11111111-1111-4111-8111-111111111111";
const hoursAgo = (n: number) => Date.now() - n * 3_600_000;

const task = (title: string, status: string, files: number) =>
  ({ task: `k-${title.length}`, title, state: status, status, attention: null, isDraft: false, failure: null, files, added: files * 9, removed: files * 2, model: "claude-sonnet-5-5", plan: null });

interface Spec { n: number; name: string; agent?: string; status: string; files: number }

function lane(spec: Spec, instruction: string, at: number): Lane {
  const id = thread(spec.n);
  const base = newThread(id, "p-web", "acme-web", instruction, at, spec.agent);
  return {
    id: spec.name.toLowerCase().replace(/\s+/g, "-"), threadId: id, name: spec.name, responsibility: "implement", writes: true, brief: instruction,
    dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, ...(spec.agent ? { agent: spec.agent } : {}),
    thread: { ...base, updatedAt: at, task: task(instruction, spec.status, spec.files) },
  };
}

function request(n: number, title: string, at: number, specs: Spec[], pull?: { number: number; draft?: boolean; checks: string[] }): Request {
  const lanes = specs.map((spec) => lane(spec, title, at));
  const branch = `vixentio/${title.toLowerCase().split(/\s+/).slice(0, 3).join("-")}-${String(n).padStart(4, "0")}`;
  return {
    ...newRequest(requestId(n), "p-web", "acme-web", title, at), title, phase: "active", followed: lanes[0]!.threadId, lanes, updatedAt: at,
    ...(pull ? { publication: { title, body: "", draft: !!pull.draft, status: "published" as const, requiredChecks: pull.checks, branch,
      pullRequest: { number: pull.number, url: `${PREVIEW_REPO}/pull/${pull.number}`, branch } } } : {}),
  };
}

export function previewPullStatus(url: string): PullStatus {
  const scenario = params().get("pr");
  if (scenario === "unavailable") throw { reason: "ghUnavailable", message: "Couldn’t read GitHub status." };
  const open: PullStatus = {
    state: "open", review: "approved", conflicts: false, passing: 3, running: 0, skipped: 0, unknown: false, failures: [],
  };
  const number = Number(url.split("/").at(-1));
  if (number === 131) return { ...open, state: "draft", review: "waiting", passing: 0, running: 2 };
  if (number === 412 || (number === 128 && scenario === "closed")) return { ...open, state: "closed", passing: 0 };
  if (number === 119 || scenario === "merged") return { ...open, state: "merged" };
  if (scenario === "open") return open;
  return { ...open, review: "changesRequested", conflicts: true, passing: 2,
    failures: [{ name: "Refund API tests", url: `${PREVIEW_REPO}/actions/runs/123/job/45` }] };
}

const SAVED = (): Request[] => [
  request(1, "Partial refunds for EU orders", hoursAgo(1), [
    { n: 1, name: "Refund API", status: "complete", files: 6 }, { n: 2, name: "Refund dialog", status: "complete", files: 4 },
    { n: 3, name: "VAT tests", agent: "codex", status: "complete", files: 2 },
  ], { number: 128, checks: ["build", "test", "lint"] }),
  request(2, "Retry webhooks with capped backoff", hoursAgo(0.2), [{ n: 4, name: "Claude", status: "applying", files: 3 }]),
  request(3, "Keyboard focus on the date picker", hoursAgo(5), [{ n: 5, name: "Claude", status: "complete", files: 1 }], { number: 131, draft: true, checks: [] }),
  request(4, "Empty state for the orders table", hoursAgo(26), [{ n: 6, name: "Codex", agent: "codex", status: "needsReview", files: 3 }]),
  request(5, "Move the chart tests to vitest", hoursAgo(4 * 24), [{ n: 7, name: "Claude", status: "complete", files: 9 }], { number: 119, checks: ["ci"] }),
  request(6, "Filter tests for the reports page", hoursAgo(12 * 24), [{ n: 8, name: "Gemini", agent: "gemini", status: "failed", files: 0 }]),
];

/** A cloud request of Acme's whose run was published, as the server reported its pull request. */
function cloudRequest(): Request {
  const at = hoursAgo(30);
  const id = thread(20);
  const instruction = "Nightly flaky test sweep";
  const base = newThread(id, "p-web", "acme-web", instruction, at);
  const cloud = { work: requestId(20), run: "c0c0c0c0-1a2b-4c3d-8e4f-000000000021", agent: null, backend: "claude_code", mode: "auto",
    capMilli: 400_000, costMilli: 31_420, ended: true, revision: 1, after: 0, trace: 0, questions: [], steering: null,
    pullRequest: { number: 412, url: "https://github.com/acme/web/pull/412" } };
  const lane: Lane = {
    id: "main", threadId: id, name: "Claude", responsibility: "implement", writes: true, brief: instruction, dependsOn: [], dependsOnLaneIds: [],
    areas: [], started: true, thread: { ...base, updatedAt: at, task: task(instruction, "complete", 5), cloud } as Lane["thread"],
  };
  return { ...newRequest(requestId(20), "p-web", "acme-web", instruction, at), title: instruction, phase: "active", followed: id, lanes: [lane],
    updatedAt: at, cloud: { share: SHARE_ACME, teamTitle: "Acme", plan: false, work: requestId(20) } };
}

/** `requests_restore` for the two pages, or undefined for any other command. */
export function previewPages(command: string): unknown {
  if (command !== "requests_restore") return undefined;
  const requests = params().get("empty") === "1" ? [] : [...SAVED(), cloudRequest()];
  // A stopped local lane can still take a follow-up through Resume. Completed lanes cannot.
  const stopped = requests[0]?.lanes[0]?.thread?.task;
  if (stopped && params().get("pr") === "failing") {
    stopped.state = "interrupted";
    stopped.status = "stopped";
  }
  // A follow-up round on the published #128 (`publishFollowUpV1`): its first writer reopened after Publish.
  const from = previewFromIssue();
  if (from && requests[0]) Object.assign(requests[0], { issue: from });
  const followUp = params().get("followup");
  const published = requests[0]?.publication;
  if (stopped && published && followUp) {
    published.followUp = true;
    [stopped.state, stopped.status] = followUp === "working" ? ["refining", "applying"] : ["readyForReview", "needsReview"];
    if (followUp === "moved") {
      published.status = "failed";
      published.error = "The branch changed on GitHub, so nothing was added to the pull request.";
    }
    // `&merge=marked|done`: main merged into the lane's copy, with conflict markers left or none.
    published.merge = previewMerge();
  }
  const lanes = Object.fromEntries(requests.filter((r) => !r.cloud).flatMap((request) => request.lanes.map((l) => [l.threadId, {
    status: "live", lane: { thread: l.threadId, project: { id: "p-web", name: "acme-web" }, task: l.thread!.task!.task, agentName: l.name, mode: "auto",
      createdAt: new Date(request.createdAt).toISOString(), state: l.thread!.task, stoppedByRestart: false },
  }])));
  return { saved: { version: 1, requests, layouts: {}, selected: null }, lanes, orphans: [], setAside: false, engine: true };
}

export async function seedPages(store: Store, scenario: "tasks" | "automations") {
  const search = params();
  if (search.get("signedout") === "1") store.useLocally();
  else await store.loadTeams();
  const tab = search.get("tab");
  if (scenario === "automations") {
    await store.localBots.load();
    // A bot's conversation read, as opening it would: its earlier digests join the runs.
    const first = store.get().localBots.list[0];
    if (first) await store.localBots.open(first.id);
  }
  if (scenario === "tasks" && search.get("open") === "merge") return seedMergePage(store);
  if (scenario === "tasks" && search.get("open") === "pull") {
    seedPullPage(store, requestId(1));
    return;
  }
  if (scenario === "tasks" && search.get("open") === "review") {
    seedPullReview(store, requestId(1));
    return;
  }
  const view = scenario === "tasks"
    ? { kind: "tasks" as const, tab: tab === "requests" || tab === "board" ? tab as "requests" | "board" : "pulls" as const }
    : { kind: "automations" as const, tab: tab === "runs" ? "runs" as const : "automations" as const };
  if (search.get("measure") !== "1") {
    store.show(view);
    if (scenario === "tasks") pressPullList();
    return;
  }
  store.show({ kind: "new" });
  measurePaint(() => store.show(view));
}

/** Let the seeded window settle, then time the action through the task after the next animation frame. */
export function measurePaint(open: () => void) {
  setTimeout(() => {
    const start = performance.now();
    open();
    requestAnimationFrame(() => setTimeout(() => {
      document.documentElement.dataset.paintMs = (performance.now() - start).toFixed(1);
    }, 0));
  }, 1500);
}
