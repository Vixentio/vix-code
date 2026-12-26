// `?preview=laneplan`: one agent waits with its own plan, before it changes anything (ui/PlanCard.tsx). A long one: three
// goals, fourteen steps with their files, three questions.
//   &plan=short: one goal, two steps · &plan=refused: Approve is refused · &plan=stopping: Stop is taken, and nothing follows
//   &plan=blocked: why it doesn't go on by itself · &several=1: two agents wait · &plans=older: an engine without plansV2
// Words written while it waits make another plan; Cancel ends it, and words after that make a new one.

import type { Store } from "../store.ts";

type Play = (thread: string, steps: [number, string, Record<string, unknown>][]) => void;
type Task = (status: string, more?: Record<string, unknown>) => Record<string, unknown>;

const LONG = {
  id: "plan-1",
  goals: [
    "Customers follow an order from checkout to the door: one page with every step, the parcel’s last scan and the day it should arrive.",
    "Support sees the same page from the order, without asking the warehouse.",
    "Old orders keep their numbers and their links.",
  ],
  changes: [
    ["Add a `shipments` table with one row for each parcel and its scans.", ["supabase/migrations/20261225120000_shipments.sql"]],
    ["Read scans from the carrier’s webhook, and drop one that was read before.", ["src/server/shipping/webhook.ts", "src/server/shipping/webhook.test.ts"]],
    ["Work out the expected day from the last scan, the carrier’s calendar and the country’s public holidays, and say “any day now” once it has passed.", ["src/server/shipping/expected.ts", "src/server/shipping/calendar/holidays/europe/2027/generated.ts", "src/server/shipping/expected.test.ts"]],
    ["Add the tracking page at `/orders/:id/track`.", ["src/pages/TrackOrder.tsx", "src/routes.tsx"]],
    ["Draw the steps as a list that reads top to bottom on a phone.", ["src/components/ShipmentSteps.tsx"]],
    ["Link to it from the order, the confirmation email and the receipt.", ["src/pages/Order.tsx", "src/emails/Confirmation.tsx", "src/emails/Receipt.tsx"]],
    ["Show the parcel on support’s order page.", ["src/support/OrderDetails.tsx"]],
    ["Rename `OrderShipmentTrackingNotificationPreferencesControllerFactoryProvider` to `trackingEmails`.", ["src/server/email/OrderShipmentTrackingNotificationPreferencesControllerFactoryProvider.ts"]],
    ["Send one email when the parcel is out for delivery.", ["src/emails/OutForDelivery.tsx", "src/server/email/send.ts"]],
    ["Keep the last known state when the carrier doesn’t answer.", ["src/server/shipping/carrier.ts"]],
    ["Let someone without an account open the page with the link from the email.", ["src/server/auth/links.ts", "src/pages/TrackOrder.tsx"]],
    ["Move old orders’ tracking numbers into the new table.", ["scripts/backfill-shipments.ts"]],
    ["Cover a lost parcel, two parcels for one order and a wrong number.", ["src/pages/TrackOrder.test.tsx", "src/server/shipping/lost.test.ts"]],
    ["Say in the README how to test the webhook on this computer.", ["README.md"]],
  ].map(([description, files]) => ({ description, files })),
  questions: [
    "Should the page open without signing in? Without an answer: yes, with the link from the email only.",
    "Which carriers come first? Without an answer: the two that ship today.",
    "How long is a scan kept? Without an answer: 90 days after delivery.",
  ],
  notes: ["Checkout and the order numbers stay as they are.", "Every step has words, not only a color, and the page works from the keyboard.", "On a phone the list takes the whole width and the map goes under it."],
  checks: ["npm run typecheck", "npm test", "The page opens for an order with no scans."],
};
const SHORT = { id: "plan-short", goals: ["Every page says “Sign in” the same way."], changes: [
  { description: "Change “Log in” to “Sign in” on the two pages that still say it.", files: ["src/pages/Checkout.tsx", "src/pages/Account.tsx"] },
  { description: "Update the test that looks for the old words.", files: ["src/pages/Checkout.test.tsx"] },
] };
const BLOCKED = "Another task is running in this project. Approve this one when it’s done.";

const search = () => new URLSearchParams(location.search);
const waiting = (plan: object, task: Task, more: object = {}) => task("draft", { title: "Track every order", state: "awaitingPlanApproval", isDraft: true, attention: "planApproval", plan, ...more });
let revisions = 0, started = 0;

/** The engine's answers while a plan waits; null: another command. */
export function lanePlanCommand(command: string, args: Record<string, unknown>, play: Play, task: Task): unknown {
  const which = search().get("plan"), thread = String(args.thread);
  switch (command) {
    case "thread_start":
      if (search().get("several") !== "1") return null;
      started += 1;
      play(thread, [[0, "thread.task", task("applying")], ...(started < 3 ? [[300, "thread.task", waiting(started === 1 ? LONG : SHORT, task)] as [number, string, Record<string, unknown>]] : [])]);
      return { thread, task: "k", copy: "/preview/copy" };
    case "thread_approve_plan":
      if (which === "refused") throw { reason: "tokenChoice", message: "The plan needs your choice about design tokens." };
      play(thread, [[500, "thread.task", task("applying", { title: "Track every order" })], [900, "thread.activity", { kind: "narration", text: "I’ll start with the table the scans go into." }]]);
      return {};
    case "thread_stop":
      return which === "stopping" ? {} : { task: task("stopped", { title: "Track every order", state: "cancelled", isDraft: true }) };
    case "thread_steer":
    case "thread_resume": {
      revisions += 1;
      const changes = [{ description: "Do what you asked for first.", files: ["src/pages/TrackOrder.tsx"] }, ...LONG.changes];
      play(thread, [[0, "thread.task", task("draft", { title: "Track every order", state: "analyzing", isDraft: true })],
        [1200, "thread.task", waiting({ ...LONG, id: `plan-${revisions + 1}`, changes }, task)]]);
      return {};
    }
    default: return null;
  }
}

/** `several`: what `&several=1` asks for, which the preview's planner gives to more than one agent. */
export async function seedLanePlan(store: Store, project: Parameters<Store["startThread"]>[0], several: string, play: Play, task: Task) {
  const which = search().get("plan");
  const plan = which === "short" ? SHORT : which === "blocked" ? { ...LONG, blocker: BLOCKED } : LONG;
  const asked = which === "short" ? "Say “Sign in” everywhere" : "Let customers track every order across the whole app";
  if (search().get("several") !== "1") {
    const id = await store.startThread(project, asked, "auto");
    play(id, [[10, "thread.activity", { kind: "narration", text: which === "short" ? "Two pages still say “Log in”." : "I read how orders, emails and support’s pages fit together." }], [20, "thread.task", waiting(plan, task)]]);
    return;
  }
  const id = await store.startRequest(project, several, "alwaysAsk");
  await store.approveRequest(id);
}
