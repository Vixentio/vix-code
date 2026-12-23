// Development only: a teammate's request opened read-only from Team work, `?preview=work&open=<case>`, answered here as
// the `sharing` function would answer the team watch (handoffSnapshot, teamMembers, steerSnapshot and their writes) and
// the page's reads (runSnapshot, runQuestionsRead and runQuestionAnswer, reviewRead).
//   &open=1 | running   Jun's request, running on Jun's computer (&on=cloud|mine), after an earlier cloud run that cost
//                       Vix; Jun drives; one suggestion accepted, one waiting for him
//   &open=runs          the same request with three runs: on the team's runners (an agent the app doesn't know), on
//                       Jun's computer (stopped), in the cloud (finished, with its model and cost)
//   &open=review        your request, ready for review, with a next step for Mira; you drive: a suggestion to decide,
//                       and Offer control
//   &open=input         Mira's request: the agent asks to run a command; Jun drives and offers you control (take it,
//                       and you may answer)
//   &open=answer        the same question while you drive: Allow once and Deny on the page
//   &open=draft         a draft nobody started (Side project), no driver, no guidance
//   &open=published     published, nothing running, its pull request and its guidance kept
//   &folder=1           with published or review: the project's folder is on this computer, so the request can continue
//                       here from its pull request (`&folder=0`: it isn't), or says why it can't yet; &private=1 makes
//                       it a restricted request (model/continueHere.ts)
//   &open=viewer        the running request, for someone whose role can read it but not guide it
//   &open=restricted    a restricted request running on this Mac
//   &open=lost          the server can't be reached: the run and guidance can't be read
//   &open=hosted        Jun's request this Mac hosts, at review: its card opens the run page here; his guidance waits

/** The team's name; `&long=1` gives it 40 characters, as a real company's can be. */
export const ACME_TITLE = new URLSearchParams(globalThis.location?.search ?? "").get("long") === "1" ? "Northwind Customer Billing Platform Team" : "Acme";
const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const run = "cccc0000-cccc-4ccc-8ccc-000000000001";
const offerID = "cccc0000-cccc-4ccc-8ccc-000000000002";
const earlier = "cccc0000-cccc-4ccc-8ccc-000000000003";
const earliest = "cccc0000-cccc-4ccc-8ccc-000000000004";
const questionID = "cccc0000-cccc-4ccc-8ccc-000000000005";
const instruction = (n: number) => `cccc0000-cccc-4ccc-8ccc-00000000001${n}`;
const HOSTED_WORK = "99999999-9999-4999-8999-000000000031";
const names: Record<string, string> = { [ada]: "Ada Park", [jun]: "Jun Ortiz", [maya]: "Maya Singh", [mira]: "Mira Patel" };
const members = [
  { user: ada, name: "Ada Park", role: "owner" }, { user: jun, name: "Jun Ortiz", role: "editor" },
  { user: mira, name: "Mira Patel", role: "editor" }, { user: maya, name: "Maya Singh", role: "commenter" },
];

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

const search = new URLSearchParams(globalThis.location?.search ?? "");
/** `&folder=`: the rows name their team project (acme-web), which a folder here is or isn't. */
const PROJECT = search.has("folder") ? { project: "22222222-2222-4222-8222-222222222222" } : {};
const PRIVATE = search.get("private") === "1" ? { audience: { kind: "restricted" } } : {};

/** Team work's rows, with what `private.work_json` carries for the page (the words, who asked, the next step). */
export const TEAM_WORK = [
  { id: "w1", title: "Revenue chart uses the new tokens", state: "in_progress", projectName: "acme-web", teamTitle: ACME_TITLE, updatedAt: iso(3),
    createdBy: jun, createdByName: "Jun Ortiz", createdAt: iso(42),
    brief: "Move the revenue chart to the chart tokens from `src/theme/tokens.ts`.\n\n- Bars and lines take `--chart-1` to `--chart-4`\n- Gridlines use the hairline colour\n- Keep the tooltip as it is" },
  { id: "w2", title: "Filter tests for the reports page", state: "needs_review", projectName: "acme-web", teamTitle: ACME_TITLE, updatedAt: iso(26),
    createdBy: ada, createdByName: "Ada Park", createdAt: iso(95), nextAction: "Check the empty state in dark mode", nextActionOwnerName: "Mira Patel",
    brief: "Add tests for the reports page filters: date range, team and status. Each filter alone, then together.", ...PROJECT, ...PRIVATE },
  { id: "w3", title: "Rate limit the export endpoint", state: "needs_input", projectName: "acme-api", teamTitle: ACME_TITLE, updatedAt: iso(48),
    createdBy: mira, createdByName: "Mira Patel", createdAt: iso(70),
    brief: "Limit `POST /exports` to 10 a minute per team and answer 429 with a `Retry-After` header." },
  { id: "w4", title: "Billing emails show the plan's name", state: "delivered", projectName: "acme-api", teamTitle: ACME_TITLE, updatedAt: iso(60 * 20),
    createdBy: maya, createdByName: "Maya Singh", createdAt: iso(60 * 26),
    brief: "The receipt and renewal emails should name the plan (Pro, Team) instead of saying “your plan”.", ...PROJECT, ...PRIVATE },
  { id: "w5", title: "Onboarding checklist copy", state: "draft", projectName: "site", teamTitle: "Side project", updatedAt: iso(60 * 50),
    createdBy: ada, createdByName: "Ada Park", createdAt: iso(60 * 50), brief: "" },
  { id: "w6", title: "Rotate the session cookie secret", state: "in_progress", projectName: "acme-api", teamTitle: ACME_TITLE, updatedAt: iso(12),
    createdBy: jun, createdByName: "Jun Ortiz", createdAt: iso(30), audience: { kind: "restricted" },
    brief: "Rotate the session cookie secret without signing anyone out: accept the old secret for a day." },
  // The hosting preview's run (preview.ts HOST_WORK_RUN): listed only for `&open=hosted`.
  ...(new URLSearchParams(globalThis.location?.search ?? "").get("open") === "hosted" ? [
    { id: HOSTED_WORK, title: "Add retry backoff to webhook delivery", state: "needs_review", projectName: "acme-web", teamTitle: ACME_TITLE,
      updatedAt: iso(4), createdBy: jun, createdByName: "Jun Ortiz", createdAt: iso(35),
      brief: "Cap webhook retries at 5 and add jitter to the delay, so a slow endpoint isn't hammered." },
  ] : []),
];

const CASES: Record<string, string> = {
  "1": "w1", running: "w1", runs: "w1", review: "w2", input: "w3", answer: "w3", draft: "w5", published: "w4", viewer: "w1",
  restricted: "w6", lost: "w1", hosted: HOSTED_WORK,
};

function opened(): string | null {
  const params = new URLSearchParams(location.search);
  return params.get("preview") === "work" ? params.get("open") : null;
}

/** The title of the row `&open=` opens, or null when nothing opens. */
export function openedTeamRequest(): string | null {
  const key = opened();
  const id = key ? CASES[key] : undefined;
  return id ? TEAM_WORK.find((row) => row.id === id)?.title ?? null : null;
}

type Instruction = { id: string; revision: number; seq: number; kind: "guidance"; status: string; body: string; author: string; authorName: string; agent: null; run: string | null; createdAt: string };
const say = (n: number, author: string, status: string, body: string): Instruction =>
  ({ id: instruction(n), revision: 1, seq: n, kind: "guidance", status, body, author, authorName: names[author] ?? "", agent: null, run, createdAt: iso(20 - n * 6) });

interface Watch {
  driver: string | null;
  run: string | null;
  host?: string;
  hostName?: string;
  hostKind?: string;
  canDecide: boolean;
  canPropose: boolean;
  canTransfer: boolean;
  offer: string | null;
  instructions: Instruction[];
  /** The request's runs as `private.work_run_json` writes them, newest first (`work` is filled in when read). */
  runs: Record<string, unknown>[];
  /** Its open question, asked by `run`. */
  question: boolean;
  /** The pull request it was published as. */
  pullRequest: boolean;
  /** The work the reads named. */
  work?: string;
}

/** A run's row: its host, agent and state, started some minutes ago, ended some minutes ago (or still going). */
function runRow(id: string, kind: "mac" | "cloud" | "runner", user: string, backend: string, state: string, started: number,
  extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, attempt: 1, backend, state, host: user, hostName: names[user], hostKind: kind === "mac" ? "mac" : "cloud",
    ...(kind === "runner" ? { runner: { id: earliest, name: "acme-ci-1" } } : {}),
    startedAt: iso(started), endedAt: null, stepSummary: "Editing src/charts/RevenueChart.tsx", ...extra,
  };
}

function setup(key: string): Watch {
  const host = (kind: string, user: string) => ({ host: user, hostName: names[user], hostKind: kind });
  const where = new URLSearchParams(location.search).get("on");
  const none = { runs: [], question: false, pullRequest: false };
  const cloudEarlier = runRow(earlier, "cloud", jun, "claude-code", "finished", 70,
    { result: "stopped", endedAt: iso(52), costMilli: 18_450 });
  switch (key) {
    case "review": return { driver: ada, run, ...host("cloud", jun), canDecide: true, canPropose: true, canTransfer: true, offer: null,
      instructions: [say(1, jun, "received", "Add a test for an empty date range too.")], ...none,
      runs: [runRow(run, "cloud", jun, "codex", "finished", 40, { result: "ready_for_review", model: "gpt-6.3-astra", endedAt: iso(27), costMilli: 31_200 })] };
    case "input":
    case "answer": {
      const mine = key === "answer";
      return { driver: mine ? ada : jun, run, ...host("cloud", mira), canDecide: mine, canPropose: true, canTransfer: false, offer: mine ? null : ada,
        instructions: [], ...none, question: true,
        runs: [runRow(run, "cloud", mira, "claude-code", "waiting_permission", 9, { costMilli: 2_100 })] };
    }
    case "draft": return { driver: null, run: null, canDecide: false, canPropose: true, canTransfer: false, offer: null, instructions: [], ...none };
    case "published": return { driver: null, run: null, canDecide: false, canPropose: true, canTransfer: false, offer: null,
      instructions: [say(1, jun, "accepted", "Put the plan's name in the subject line too."), say(2, maya, "rejected", "Add the price as well.")],
      ...none, pullRequest: true,
      runs: [runRow(run, "cloud", maya, "claude-code", "finished", 60 * 21, { result: "accepted", endedAt: iso(60 * 20 + 40), costMilli: 44_020 })] };
    case "hosted": return { driver: null, run: null, ...host("mac", ada), canDecide: false, canPropose: true, canTransfer: false, offer: null,
      instructions: [say(1, jun, "received", "Keep the retry count at 5 and only change the delay.")], ...none,
      runs: [runRow(run, "mac", ada, "claude-code", "finished", 35, { result: "ready_for_review", endedAt: iso(4) })] };
    case "restricted": return { driver: ada, run, ...host("mac", ada), canDecide: true, canPropose: true, canTransfer: true, offer: null, instructions: [],
      ...none, runs: [runRow(run, "mac", ada, "claude-code", "running", 11, { step: "validating" })] };
    default: {
      const here = where === "cloud" ? "cloud" : "mac", user = where === "mine" ? ada : jun;
      const runs = key === "runs"
        ? [runRow(run, "runner", jun, "newagent", "running", 6), runRow(earlier, "mac", jun, "claude-code", "stopped", 25, { endedAt: iso(19) }),
          runRow(earliest, "cloud", jun, "claude-code", "finished", 70, { result: "ready_for_review", model: "claude-sonnet-5-5", endedAt: iso(52), costMilli: 18_450 })]
        : [runRow(run, here, user, "claude-code", "running", 18, { step: "editing" }), cloudEarlier];
      return { driver: jun, run, ...(where === "cloud" ? host("cloud", jun) : where === "mine" ? host("mac", ada) : host("mac", jun)),
        canDecide: false, canPropose: key !== "viewer", canTransfer: false, offer: null,
        instructions: [say(1, maya, "accepted", "Keep the old token names as aliases for one release."),
          say(2, mira, "received", "Use the warning colour for a negative month, not red.")], ...none, runs };
    }
  }
}

let state: Watch | null = null;

/** The team watch's reads and writes for `&open=<case>`; undefined for any other action or scenario. */
export function previewTeamRequest(action: string, body: Record<string, unknown>): unknown {
  const key = opened();
  if (!key || !CASES[key] || !["handoffSnapshot", "handoffAnswer", "handoffPropose", "teamMembers", "steerSnapshot", "steerPropose", "steerDecide",
    "runSnapshot", "runQuestionsRead", "runQuestionAnswer", "reviewRead"].includes(action)) return undefined;
  if (key === "lost" && action !== "teamMembers") return Promise.reject({ reason: "offline", message: "Vixentio can’t be reached." });
  const s = state ??= setup(key);
  // Writes name no work (handoffAnswer names the handoff): they answer for the work the reads named.
  const work = s.work = String(body.work ?? s.work ?? "").toLowerCase();
  const handoffs = () => ({ handoffs: {
    work, driver: s.driver, driverName: s.driver ? names[s.driver] : "", run: s.run,
    ...(s.hostKind ? { host: s.host, hostName: s.hostName, hostKind: s.hostKind } : {}),
    canTransferDriver: s.canTransfer, transfers: [],
    handoffs: s.offer ? [{ id: offerID, work, recipient: s.offer, recipientName: names[s.offer], kind: "driver", status: "proposed", revision: 1 }] : [],
  } });
  const steering = () => ({ steering: { work, workRevision: 2,
    authority: { driver: s.driver, driverName: s.driver ? names[s.driver] : "", canPropose: s.canPropose, canDecide: s.canDecide },
    instructions: s.instructions.map((item) => ({ ...item })) }, protocol: { current: 1, minimum: 1 } });
  switch (action) {
    case "teamMembers": return { members };
    case "runSnapshot": return { runs: s.runs.map((row) => ({ ...row, work })), protocol: { current: 1, minimum: 1 } };
    case "runQuestionsRead": return { questions: { authority: { driver: s.driver, canDecide: s.canDecide }, questions: s.question ? [{
      id: questionID, run, work, kind: "permission", status: "open", canAnswer: s.canDecide, answers: ["allow_once", "allow_always", "deny"],
      card: { summary: "Run `npm test -- exports` in acme-api?", reason: "It checks the new limit on `POST /exports`.", alwaysAllow: false },
    }] : [] }, protocol: { current: 1, minimum: 1 } };
    case "runQuestionAnswer":
      s.question = false;
      s.runs = s.runs.map((row) => row.id === run ? { ...row, state: "running", step: "validating" } : row);
      return { question: { id: questionID, run, status: "answered" } };
    case "reviewRead": return { review: { work, delivery: s.pullRequest
      ? { branch: "vixentio/billing-plan-name", pushed: true, prNumber: 128, prURL: "https://github.com/acme/api/pull/128" } : null } };
    case "handoffSnapshot": return handoffs();
    case "handoffAnswer":
      if (body.accept === true) { s.driver = ada; s.canDecide = true; s.canTransfer = true; }
      s.offer = null;
      return handoffs();
    case "handoffPropose":
      s.offer = String(body.recipient);
      s.canTransfer = false;
      return handoffs();
    case "steerSnapshot": return steering();
    case "steerPropose": {
      const id = String(body.instruction ?? "").toLowerCase();
      if (!s.instructions.some((item) => item.id === id)) {
        s.instructions.push({ ...say(s.instructions.length + 1, ada, s.canDecide ? "accepted" : "received", String(body.body ?? "")), id });
      }
      return steering();
    }
    case "steerDecide": {
      const item = s.instructions.find((entry) => entry.id === String(body.instruction ?? "").toLowerCase());
      if (item) { item.status = body.accept === true ? "accepted" : "rejected"; item.revision++; }
      return steering();
    }
  }
  return undefined;
}
