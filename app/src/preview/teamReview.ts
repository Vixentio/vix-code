// Development only: the team's review and hand-offs, `&tr=<case>`, answered here as the `sharing` function would.
//   ?preview=threads&page=needsyou&tr=inbox   Needs you: a next step and a driver role handed to you, one you handed to
//                                             Jun, two agents' messages held for you (&tr=inbox&fail=1: a Deliver that
//                                             someone else decided first)
//   ?preview=work&open=review&tr=page         your team request: its change for review (&press=change opens it), messages
//                                             from agents (one held), each run's inbound policy, and Hand over
//                                             (&press=handover starts one; &next=1: a next step handed to Mira, waiting).
//                                             &open=1&as=teammate: Jun's request, read by a teammate who decides nothing
//   ?preview=restored&select=review&tr=off    your request on this computer in Acme's project, in Review: the switch off,
//                                             and you, the team's owner, may turn it on (the core's question stands in;
//                                             &confirm=no declines it)
//   ?preview=restored&select=review&tr=sent   the same, with its change sent to reviewers, the project's review rule on,
//                                             and a teammate's suggestion
//   ?preview=cloudreview&state=review&tr=wait a cloud result held for the team's review: Publish waits for Jun
//                                             (&who=team: nobody named, so the team's reviewers; &who=changes: changes
//                                             asked for by Jun)
// Nothing here runs anything.

import { previewTeamRequest } from "./teamRequest.ts";

const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const SHARE = "11111111-1111-4111-8111-111111111111";
const TEAM_PROJECT = "eeee0000-eeee-4eee-8eee-000000000001";
const RUN = "eeee0000-eeee-4eee-8eee-000000000002";
const handle = (n: number) => `eeee0000-eeee-4eee-8eee-00000000010${n}`;
const message = (n: number) => `eeee0000-eeee-4eee-8eee-00000000020${n}`;
const handover = (n: number) => `eeee0000-eeee-4eee-8eee-00000000030${n}`;
const protocol = { current: 1, minimum: 1 };

const params = () => new URLSearchParams(globalThis.location?.search ?? "");
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
/** Team work's rows the inbox points at (preview.ts lists them in this order). */
const workRow = (i: number) => `dddd0000-aaaa-4aaa-8aaa-00000000000${i}`;

/** The case asked for, or null when the preview isn't about this. */
export function teamReviewCase(): string | null {
  return params().get("tr");
}

const held = (n: number, to: { work: string; title: string; label: string; name: string }, from: string, body: string, minutesAgo: number) => ({
  id: message(n), status: "held", policy: "hold", body, createdAt: iso(minutesAgo), share: SHARE,
  from: { label: from, name: from === "@jun-codex-api" ? "Jun’s Codex · API limits" : "Mira’s Claude · Export limits" },
  to: { id: handle(n), handle: to.label.slice(1), label: to.label, name: to.name, work: to.work, agent: null, workTitle: to.title,
    project: null, projectName: "acme-web" },
  instruction: null, decidedBy: null, decidedByName: null, decidedAt: null,
});

let inboxHeld: ReturnType<typeof held>[] | null = null;
let inbox: { waiting: Record<string, unknown>[]; sent: Record<string, unknown>[] } | null = null;
let pageMessages: ReturnType<typeof held>[] | null = null;
let policy: "accept" | "hold" | "refuse" = "hold";
let policySource: "own" | "project" | "default" = "default";
let switchOn = false;
let nextStep: Record<string, unknown> | null = null;
let chatWork = "";

function seedInbox() {
  inboxHeld ??= [
    held(1, { work: workRow(0), title: "Revenue chart uses the new tokens", label: "@ada-claude-chart", name: "Ada’s Claude · Revenue chart" },
      "@jun-codex-api", "The chart reads `/api/revenue` and I’m changing its `period` field to `range`. Can you wait for that before you merge?", 4),
    held(2, { work: workRow(1), title: "Filter tests for the reports page", label: "@ada-claude-filters", name: "Ada’s Claude · Filter tests" },
      "@mira-claude-exports", "I added a `teamId` fixture in `tests/fixtures/teams.ts`. Reuse it so the two suites agree.", 18),
  ];
  inbox ??= {
    waiting: [
      { id: handover(1), work: workRow(2), share: SHARE, workTitle: "Rate limit the export endpoint", kind: "next_action", sender: mira,
        senderName: "Mira Patel", recipient: ada, recipientName: "Ada Park", nextAction: "Check the 429 response in the API docs",
        status: "proposed", revision: 1, createdAt: iso(7) },
      { id: handover(2), work: workRow(0), share: SHARE, workTitle: "Revenue chart uses the new tokens", kind: "driver", sender: jun,
        senderName: "Jun Ortiz", recipient: ada, recipientName: "Ada Park", nextAction: null, status: "proposed", revision: 2, createdAt: iso(25) },
    ],
    sent: [
      { id: handover(3), work: workRow(1), share: SHARE, workTitle: "Filter tests for the reports page", kind: "next_action", sender: ada,
        senderName: "Ada Park", recipient: jun, recipientName: "Jun Ortiz", nextAction: "Run the filter tests on Safari",
        status: "proposed", revision: 1, createdAt: iso(40) },
    ],
  };
}

function chatSettings(work: string) {
  return { settings: { work, canManage: params().get("as") !== "teammate", canManageDefault: params().get("as") !== "teammate", projectDefault: null, handles: [
    { id: handle(9), handle: "jun-claude-filters", label: "@jun-claude-filters", name: "Jun’s Claude · Filter tests", work, agent: null,
      inbound: policy, replies: false, source: policySource },
  ] }, protocol };
}

const sharedSlot = () => ({ agent: null, run: RUN, state: "available", reason: null, files: 2, shown: 2, hidden: 0, additions: 31, deletions: 6,
  storedAt: iso(20), expiresAt: iso(-60 * 24 * 29) });
const sharedContent = [
  { path: "tests/reports/filters.test.ts", change: "created", additions: 27, deletions: 0, diff: [
    "--- /dev/null", "+++ b/tests/reports/filters.test.ts", "@@ -0,0 +1,9 @@",
    "+import { filterRows } from \"../../src/reports/filters\";", "+", "+test(\"filters by date range\", () => {",
    "+  expect(filterRows(rows, { from: \"2026-12-01\", to: \"2026-12-07\" })).toHaveLength(3);", "+});", "+",
    "+test(\"an empty range shows the empty state\", () => {", "+  expect(filterRows(rows, { from: \"2027-01-01\" })).toEqual([]);", "+});",
  ].join("\n") },
  { path: "src/reports/filters.ts", change: "modified", additions: 4, deletions: 6, diff: [
    "--- a/src/reports/filters.ts", "+++ b/src/reports/filters.ts", "@@ -12,9 +12,7 @@ export function filterRows(rows: Row[], filter: Filter) {",
    "   return rows.filter((row) => {", "-    if (filter.from && row.date < filter.from) return false;", "-    if (filter.to && row.date > filter.to) return false;",
    "-    if (filter.team && row.team !== filter.team) return false;", "-    return true;", "+    const inRange = (!filter.from || row.date >= filter.from) && (!filter.to || row.date <= filter.to);",
    "+    return inRange && (!filter.team || row.team === filter.team);", "   });", " }",
  ].join("\n") },
];

/** A `sharing` answer for the case asked, or undefined to let the rest of the preview answer. */
export function previewTeamReview(action: string, body: Record<string, unknown>): unknown {
  const key = teamReviewCase();
  if (!key) return undefined;
  const work = String(body.work ?? "").toLowerCase();
  // A draft nobody started has no change and no agents to message.
  const started = params().get("open") !== "draft";
  switch (action) {
    case "agentMessagesHeld":
      if (key !== "inbox") return { messages: [], protocol };
      seedInbox();
      return { messages: inboxHeld, protocol };
    case "handoffInbox":
      if (key !== "inbox") return { inbox: { waiting: [], sent: [] }, protocol };
      seedInbox();
      return { inbox, protocol };
    case "agentMessageDecide": {
      if (params().get("fail") === "1") return Promise.reject({ reason: "agent_message_decided" });
      const list = key === "inbox" ? inboxHeld : pageMessages;
      const found = list?.find((m) => m.id === body.message);
      if (!found) return Promise.reject({ reason: "agent_message_not_found" });
      found.status = body.deliver ? "delivered" : "discarded";
      if (key === "inbox") inboxHeld = inboxHeld!.filter((m) => m.id !== body.message);
      return { message: { ...found, decidedBy: ada, decidedByName: "Ada Park", decidedAt: new Date().toISOString() }, protocol };
    }
    case "handoffAnswer": case "handoffCancel": {
      if (key !== "inbox") return undefined;
      seedInbox();
      inbox = { waiting: inbox!.waiting.filter((h) => h.id !== body.handoff), sent: inbox!.sent.filter((h) => h.id !== body.handoff) };
      return { handoffs: { work: workRow(0), handoffs: [] }, protocol };
    }
    case "agentMessages":
      if (key !== "page" || !started) return { messages: [], canDecide: false, protocol };
      pageMessages ??= [held(3, { work, title: "Filter tests for the reports page", label: "@jun-claude-filters", name: "Jun’s Claude · Filter tests" },
        "@mira-claude-exports", "The export endpoint now answers 429 after 10 a minute. Your filter tests call it in a loop: add a short wait between calls?", 6),
      { ...held(4, { work, title: "Filter tests for the reports page", label: "@jun-claude-filters", name: "Jun’s Claude · Filter tests" },
        "@jun-codex-api", "Fixture `teamId` moved to `tests/fixtures/teams.ts`.", 52), status: "delivered" }];
      return { messages: pageMessages, canDecide: params().get("as") !== "teammate", protocol };
    case "agentChatSettings":
      if (key !== "page") return Promise.reject({ reason: "unknown_action" });
      chatWork = work;
      return started ? chatSettings(work) : { settings: { work, canManage: true, handles: [] }, protocol };
    case "agentChatSettingsSet":
      // The write names the run's handle, not the work: it answers for the work the read named.
      policy = body.inbound === "accept" || body.inbound === "refuse" ? body.inbound : "hold";
      policySource = "own";
      return chatSettings(chatWork);
    case "agentChangeList":
      if (key === "page") return { shown: true, settings: { visible: true, canSet: false }, changes: started ? [sharedSlot()] : [], protocol };
      if (key === "off") return { shown: true, settings: { visible: switchOn, canSet: true }, changes: [], protocol };
      if (key === "sent") return { shown: true, settings: { visible: true, canSet: true }, changes: [sharedSlot()], protocol };
      return undefined;
    case "agentChangeRead":
      if (key !== "page") return undefined;
      return { shown: true, visible: true, change: { ...sharedSlot(), content: sharedContent }, protocol };
    case "agentChangeSettings":
      return { settings: { project: TEAM_PROJECT, visible: key !== "off" || switchOn, canSet: true }, protocol };
    case "reviewRuleRead":
      return { rule: { project: body.project, teammateReviewRequired: key === "sent" || key === "rule", canSet: true }, protocol };
    case "steerSnapshot":
      if (key !== "sent") return undefined;
      return { steering: { work, workRevision: 3, authority: { driver: ada, driverName: "Ada Park", canPropose: true, canDecide: true },
        instructions: [{ id: handover(8), revision: 1, seq: 1, kind: "guidance", status: "received", author: jun, authorName: "Jun Ortiz",
          agent: null, run: null, body: "In `filters.test.ts`, also cover a range where `from` is after `to`: it should show the empty state, not throw." }] }, protocol };
    case "handoffSnapshot":
    case "handoffPropose": {
      if (key !== "page") return undefined;
      if (action === "handoffPropose" && body.kind === "next_action") {
        nextStep = { id: body.handoff, work, kind: "next_action", sender: ada, senderName: "Ada Park", recipient: body.recipient,
          recipientName: body.recipient === mira ? "Mira Patel" : body.recipient === maya ? "Maya Singh" : "Jun Ortiz",
          nextAction: body.nextAction, status: "proposed", revision: 1, createdAt: new Date().toISOString() };
      }
      if (params().get("next") === "1") nextStep ??= { id: handover(5), work, kind: "next_action", sender: ada, senderName: "Ada Park",
        recipient: mira, recipientName: "Mira Patel", nextAction: "Check the empty state in dark mode", status: "proposed", revision: 1, createdAt: iso(3) };
      const answer = previewTeamRequest(action === "handoffPropose" && body.kind === "next_action" ? "handoffSnapshot" : action, body) as
        { handoffs: { handoffs: unknown[] } } | undefined;
      if (!answer) return undefined;
      return { ...answer, handoffs: { ...answer.handoffs, handoffs: [...answer.handoffs.handoffs, ...(nextStep ? [{ ...nextStep, work }] : [])] } };
    }
    case "reviewRead": {
      if (key !== "wait" && key !== "rule") return undefined;
      const who = params().get("rule") === "changes" ? "changes" : params().get("who");
      return { review: { work, review: null, delivery: null, myRole: "owner",
        publishReview: { required: true, reason: who === "changes" ? "changes_requested" : null },
        status: { verified: false, outstanding: [], revisions: [], signoffs: who === "changes"
          ? [{ discipline: "technical", decision: "changesRequested", actor: jun, actorName: "Jun Ortiz", at: iso(5) }] : [] },
        reviewers: who === "team" ? [] : [{ user: jun, name: "Jun Ortiz", decision: who === "changes" ? "changesRequested" : null, requestedAt: iso(30) },
          { user: maya, name: "Maya Singh", decision: "approved", requestedAt: iso(30) }],
      }, protocol };
    }
    default:
      return undefined;
  }
}

/** The core's `team_changes_share`: the native question stands in (`&confirm=no` declines it), then the switch turns on. */
export function previewTeamChangesShare(): unknown {
  if (params().get("confirm") === "no") return Promise.reject({ reason: "declined", message: "Nothing was changed." });
  switchOn = true;
  return { settings: { project: TEAM_PROJECT, visible: true, canSet: true } };
}
