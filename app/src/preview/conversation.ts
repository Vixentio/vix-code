// `?preview=conversation`: one conversation with several messages, each with what came of it (model/exchange.ts). The real
// store runs it: the planner here answers each message in turn, and the agents say and change what stands below.
//   &messages=1…8: how many of them are sent (all by default) · &hold=planning|working|checking: the last one stays there
//   &alone=1: a conversation one agent has by itself · &many=1: thirty small changes after the first build
//   &review=1: one agent reviews what two built. One thing is put right, one is for the person to decide

import type { Project } from "../ipc.ts";
import type { Store } from "../store.ts";

type Step = [number, string, Record<string, unknown>];
type Play = (thread: string, steps: Step[]) => void;
type Task = (status: string, more?: Record<string, unknown>) => Record<string, unknown>;
interface Part { name: string; brief: string; does: string[]; says: string; files: number; added: number; removed?: number; after?: string[]; reviews?: true }
interface Message { ask: string; plan: string; reads?: boolean; parts: Part[] }

const BUILD = `Build a customer support application called Resolve.

It needs a ticket inbox with search and filters, a ticket page with the whole conversation, internal notes, customer profiles, a knowledge base with articles, and a reports page.

Requirements:
- Use the existing Vite and React setup.
- Keep everything in memory, with realistic sample data.
- Every page needs an empty state and a loading state.
- The app must work at 375, 768 and 1280 px.
- Write tests for the ticket store and the search.

Design: calm, dense enough for daily work, with a clear hierarchy. No gradients. Use the project's own tokens where there are any.`;

const part = (name: string, brief: string, says: string, files: number, added: number, more: Partial<Part> = {}): Part => ({ name, brief, says, files, added, does: ["Read src/store/tickets.ts", "Read src/App.tsx", `Edit src/${name.toLowerCase().replaceAll(" ", "-")}.tsx`, "Run npm run typecheck"], ...more });

const MESSAGES: Message[] = [
  { ask: BUILD, plan: "I’ll set up the ticket store and the frame of the app first. The inbox, the ticket page, customers and the knowledge base get built on that side by side, and reports come last, once the numbers are there.", parts: [
    part("App frame", "The shell, navigation and shared ticket store.", "The frame, the navigation and the ticket store are in place, with sample data for 40 tickets.", 6, 412),
    part("Ticket inbox", "The list with search, filters and sorting.", "The inbox filters by status, priority and assignee, and search finds tickets by subject and customer.", 4, 286, { after: ["App frame"] }),
    part("Ticket page", "The conversation, internal notes and status changes.", "A ticket shows its whole conversation. Internal notes are marked and never look like replies.", 5, 334, { after: ["App frame"] }),
    part("Customers", "Customer profiles with their tickets.", "Each customer has a profile with their tickets and contact details.", 3, 198, { after: ["App frame"] }),
    part("Knowledge base", "Articles with categories and search.", "The knowledge base has 12 articles in four categories, with search.", 4, 241, { after: ["App frame"] }),
    part("Reports", "Volume, response time and resolution.", "Reports show volume, first response and resolution time for the last 30 days.", 3, 177, { after: ["Ticket inbox", "Ticket page"] }),
  ] },
  { ask: "Implement SLA management and real-time notifications.", plan: "SLA targets belong with the ticket store, so I’ll do those first in their own part. Notifications listen to the same changes and can be built beside it.", parts: [
    part("SLA targets", "Targets per priority, timers and breaches.", "Every ticket has a first-response and a resolution target by priority. The inbox shows what is left, and a breach is marked in the list and on the ticket.", 5, 231, { removed: 12 }),
    part("Notifications", "A live list of what changed, with unread state.", "New replies, assignments and breaches arrive in the bell without a reload, and stay unread until they’re opened.", 4, 188, { removed: 6 }),
  ] },
  { ask: "Add a light and dark mode toggle to the header.", plan: "I’ll add the toggle to the header and switch the theme’s tokens with it.", parts: [
    part("", "", "The toggle is at the right end of the header. It follows the system until someone chooses, and the choice is kept.\n\nI checked every page in both themes. The chart’s grid lines were too faint in the dark, so they use the hairline token now.", 3, 64, { removed: 9 }),
  ] },
  { ask: "How are tickets stored?", plan: "Let me look at the store.", reads: true, parts: [
    part("", "", "In memory, in `src/store/tickets.ts`. The store is one object with a map of tickets by id, and `useTickets()` subscribes a component to it.\n\n- **Writes** go through `updateTicket`, which also adds the change to the ticket’s history.\n- **Nothing is saved**: a reload starts again from the sample data in `src/data/seed.ts`.\n\nTo keep tickets between reloads, `updateTicket` is the one place to save from.", 0, 0),
  ] },
  { ask: "Let people save an inbox filter with a name.", plan: "I’ll add it to the inbox’s filter bar.", parts: [
    part("", "", "**Save filter** is beside the filters. Saved ones are listed over the inbox, and each can be renamed or removed.", 2, 71, { removed: 3 }),
  ] },
  { ask: "Add search to the knowledge base.", plan: "I’ll check what the knowledge base has today first.", parts: [
    part("", "", "It’s there already: the field over the articles searches titles and text, and it finds the same words in another case. I tried it with four articles and changed nothing.", 0, 0),
  ] },
];
const SMALL = (n: number): Message => ({ ask: ["Make the header sticky.", "Round the avatars.", "Show the date in the inbox.", "Rename Reports to Insights."][n % 4]!, plan: "On it.", parts: [part("", "", ["The header stays at the top while the page scrolls.", "Avatars are round everywhere now.", "The inbox shows when a ticket was last changed.", "Reports is called Insights in the navigation and on its page."][n % 4]!, 1, 4 + n, { removed: 2 })] });

const FOUND = `I sent the same reply twice, and read how the filters work.

- [blocker] A reply that is sent twice is saved twice
  Where: src/store/tickets.ts:88
  Why: addReply never looks whether that reply is there already.
  Whose: App frame
- [blocker] Archived tickets disappear from search
  Where: src/inbox/search.ts:14
  Whose: Ticket inbox
- [nit] The heading of the inbox is in two sizes`;
const REVIEWED: Message = { ...MESSAGES[0]!, parts: [MESSAGES[0]!.parts[0]!, MESSAGES[0]!.parts[1]!, part("Data review", "Check how tickets and replies are kept.", FOUND, 0, 0, { after: ["App frame", "Ticket inbox"], reviews: true })] };
/** What came of the findings an agent was sent. */
const CAME = { F1: "Fixed F1: a reply with the same id is refused, and sending it twice saves it once", F2: "Ask F2: Should search find archived tickets, or only when someone asks for them?" };

const search = () => new URLSearchParams(location.search);
const script = (): Message[] => {
  const query = search();
  if (query.has("review")) return [REVIEWED];
  const all = query.has("alone") ? MESSAGES.filter(({ parts }) => parts.length === 1) : [...MESSAGES, ...(query.has("many") ? Array.from({ length: 30 }, (_, n) => SMALL(n)) : [])];
  return all.slice(0, Number(query.get("messages")) || all.length);
};
/** The message the store is at: each is planned once. */
let at = -1;
const holds = (what: string) => at === script().length - 1 && search().get("hold") === what;

/** The planner's answer to the next message (`here_plan_make`), with its words. */
export async function talkPlan(plan: string, atWork: boolean, say: (params: Record<string, unknown>) => void): Promise<object> {
  // A question while an agent works (&hold=working): it is answered beside the work, and no message of its own.
  if (atWork) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    say({ kind: "message", text: "I’m reading how the pages get their colours. No file has changed so far." });
    return { plan, succeeded: true, answered: true, costUSD: 0.01 };
  }
  at += 1;
  const message = script()[at] ?? SMALL(at);
  if (holds("planning")) return new Promise(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 60));
  say({ kind: "message", text: message.plan });
  const several = message.parts.length > 1;
  return { plan, succeeded: true, costUSD: 0.01, proposal: several ? {
    status: "planned", title: "Resolve", summary: message.plan, plan_first: false,
    agents: message.parts.map(({ name, brief, after, reviews }) => ({ name, responsibility: reviews ? "review" : "implement", brief, depends_on: after ?? [], areas: [] })),
  } : { status: "one_agent", title: message.ask.split(/[.\n]/)[0]!.slice(0, 80), summary: message.plan, question: "", choices: [], read_only: !!message.reads, agents: [], plan_first: false } };
}

const totals = new Map<string, { files: number; added: number; removed: number }>();
/** An agent's turn: its first, or on the person's next words. */
export function talkTurn(thread: string, instruction: string, play: Play, task: Task) {
  const message = script()[at] ?? SMALL(at);
  const mine = message.parts.length > 1 ? message.parts.find(({ name }) => instruction.includes(`Your part: ${name}.`)) ?? message.parts[0]! : message.parts[0]!;
  const sent = Object.entries(CAME).filter(([id]) => instruction.includes(`${id} [`));
  if (sent.length) return play(thread, [[0, "thread.task", task("applying", totals.get(thread))], [30, "thread.activity", { kind: "narration", text: sent.map(([, words]) => words).join("\n") }], [40, "thread.task", task("needsReview", { state: "readyForReview", ...totals.get(thread) })]]);
  const working = holds("working"), before = totals.get(thread) ?? { files: 0, added: 0, removed: 0 };
  const now = { files: before.files + mine.files, added: before.added + mine.added, removed: before.removed + (mine.removed ?? 0) };
  if (!working) totals.set(thread, now);
  const tools = mine.does.slice(0, message.reads || !mine.files ? 2 : undefined).flatMap((text, index): Step[] => [
    [20 + index * 8, "thread.activity", { kind: "tool", id: `${thread}:${at}:${index}`, text }], [24 + index * 8, "thread.activity", { kind: "toolFinished", id: `${thread}:${at}:${index}`, succeeded: true }]]);
  play(thread, [[0, "thread.task", task("applying", { ...before })], [10, "thread.activity", { kind: "narration", text: "I’ll look at how it works today first." }], ...tools,
    ...(working ? [] : [[70, "thread.activity", { kind: "narration", text: mine.says }], [80, "thread.task", task("needsReview", { state: "readyForReview", ...now })]] as Step[])]);
}

/** What the checks say once the work is put together (`request_run_app`). */
export function talkApp(app: string, play: Play): { server: boolean; kept: string[] } {
  const check = (name: string, role: string, state: string, seconds: number) => ({ name, role, state, seconds });
  const lane = { copy: "/preview/finished", port: 41_090, preview: "http://127.0.0.1:41090" };
  play(app, [[0, "environment.state", { ...lane, state: "starting" }], [30, "environment.state", { ...lane, state: "running" }],
    [40, "request.checks", { app, done: !holds("checking"), checks: [check("npm run typecheck", "typecheck", "passed", 3.4), check("npm test", "test", holds("checking") ? "running" : "passed", 6.1)] }]]);
  return { server: true, kept: [] };
}

/** Sends the messages one after another, each once the one before it is done. */
export async function playConversation(store: Store, project: Project): Promise<void> {
  const [first, ...rest] = script();
  const id = await store.startRequest(project, first!.ask, "auto");
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const { ask } of rest) {
    for (let n = 0; n < 200; n += 1) {
      await wait(90);
      const request = store.get().requests[id]!;
      if (request.phase === "active" && request.finish?.phase !== "joining" && request.finish?.phase !== "checking" && await store.reply(id, ask)) break;
    }
  }
}
