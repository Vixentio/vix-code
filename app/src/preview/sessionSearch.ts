// Search sessions in the design preview (?preview=lanes&page=search&q=refund), with invented Claude Code and Codex
// sessions from outside Vix Code. Rust's session commands are mocked here; nothing is read.
//   &sessions=on        turned on and read (the default is off, with the card)
//            =reading   the first reading, going on
//            =failed    the index couldn't be read
//            =declined  the person says no in the dialog
//            =none      an older core without the commands
//   &found=none         nothing on disk says the words (with &q=zebra: nothing found at all)
//   &agent=codex &when=week &scope=request|project   the filters it opens with
//   &open=session       one of them, read-only; &open=elsewhere one whose folder isn't a project
//   &continue=folder|gone   Continue here can't: its folder isn't there any more, or its file isn't

const params = () => new URLSearchParams(location.search);
const scene = () => params().get("sessions") ?? "off";
const HOUR = 3_600_000;

export const PREVIEW_SESSIONS = {
  session: { agent: "claudeCode", session: "5e551011-0000-4000-8000-000000000001" },
  elsewhere: { agent: "codex", session: "5e551011-0000-4000-8000-000000000003" },
} as const;

interface Kept { agent: string; session: string; title: string; project: string | null; place: string; hours: number; messages: number; said: [boolean, string][] }
const SESSIONS: Kept[] = [
  { ...PREVIEW_SESSIONS.session, title: "Why a refund rounds down", project: "p-api", place: "acme-api", hours: 3, messages: 86, said: [
    [true, "Why does a partial refund of €10.05 come back as €10.04?"],
    [false, "The refund is split per line, and each line is **rounded down** before they're added:\n\n```ts\nlines.map((line) => Math.floor(line.cents * share))\n```\n\nThe lost cents add up. I'd round once, on the total, and give the rest to the last line."],
    [true, "Do that, and add a test with three lines."],
    [false, "Done in `refunds.ts`. The new test splits a refund over three lines and checks that no cent goes missing. 14 tests pass."],
    [true, "What about refunds in currencies without cents, like JPY?"],
    [false, "They go through the same path: the smallest unit comes from the currency table, so a refund in JPY rounds to whole yen."],
  ] },
  { agent: "codex", session: "5e551011-0000-4000-8000-000000000002", title: "Move the refund emails to the queue", project: "p-web", place: "acme-web", hours: 30, messages: 41, said: [
    [true, "The refund email is sent inside the request. Move it to the queue."],
    [false, "I moved the refund email into `jobs/refund-email.ts`. The request answers in 40 ms now, and a failed email is tried again three times."],
  ] },
  { ...PREVIEW_SESSIONS.elsewhere, title: "Set up a small shop to try refunds and the whole checkout with test cards before anything goes to staging", project: null, place: "shop-playground", hours: 24 * 9, messages: 212, said: [
    [true, "Set up a page where I can try a refund with a test card."],
    [false, "The playground has a checkout and a refund button now. Run `npm run dev` and open the printed address."],
  ] },
];

let on: boolean | null = null;
let agents = false;
const isOn = () => on ?? ["on", "reading", "failed"].includes(scene());
let read = 0;

function state() {
  const reading = scene() === "reading" && isOn();
  if (reading) read = Math.min(read + 9, 180);
  return {
    outside: isOn(), agents: isOn() && agents, found: isOn() ? ["claudeCode", "codex"] : [], sessions: isOn() ? reading ? read : 412 : 0, messages: isOn() ? reading ? read * 44 : 18_204 : 0,
    bytes: isOn() ? reading ? read * 58_000 : 24_100_000 : 0, readAt: isOn() && !reading && scene() !== "failed" ? Date.now() - 2 * 60_000 : null,
    reading: reading ? [read, 412] : null, unreadable: isOn() && !reading ? 2 : 0, failed: isOn() && scene() === "failed",
  };
}
const facts = ({ agent, session, title, project, place, messages, hours }: Kept) => ({ agent, session, title, project, place, messages, updated: Date.now() - hours * HOUR });

export function previewSessions(command: string, args: Record<string, unknown>): unknown {
  if (!command.startsWith("session_")) return undefined;
  switch (command) {
    case "session_search_state":
      if (scene() === "none") throw { reason: "internal", message: "Something went wrong." };
      return state();
    case "session_search_set":
      if (scene() === "declined") throw { reason: "declined", message: "Nothing was changed." };
      if (typeof args.outside === "boolean") on = args.outside;
      if (typeof args.agents === "boolean") agents = args.agents;
      if (!isOn()) agents = false;
      return state();
    case "session_search": {
      if (!isOn() || scene() === "reading") return { sessions: [], truncated: false };
      if (scene() === "failed") throw { reason: "internal", message: "Something went wrong." };
      const words = String(args.query).toLowerCase();
      const since = typeof args.since === "number" ? args.since : 0;
      return { truncated: false, sessions: SESSIONS.map((kept) => ({ kept, at: facts(kept) }))
        .filter(({ kept, at }) => (!args.project || kept.project === args.project) && (!args.agent || kept.agent === args.agent) && at.updated >= since)
        .map(({ kept, at }) => ({ ...at, whole: true, lines: kept.said.flatMap(([you, text], n) => text.toLowerCase().includes(words)
          ? [{ n, you, at: at.updated - (kept.said.length - n) * 60_000, snippet: text.replace(/[`*]/g, "").replace(/\s+/g, " ").slice(0, 160) }] : []).slice(0, 3) }))
        .filter((found) => found.lines.length || found.title.toLowerCase().includes(words)) };
    }
    case "session_read": {
      const kept = SESSIONS.find((each) => each.session === args.session);
      if (!kept) throw { reason: "sessionNotFound", message: "That session isn't in the index any more." };
      const from = typeof args.from === "number" ? args.from : 0;
      const at = facts(kept);
      return { ...at, first: 0, last: kept.said.length - 1, items: kept.said.map(([you, text], n) => ({ n, you, text, cut: false, at: at.updated - (kept.said.length - n) * 60_000 })).slice(from) };
    }
    case "session_continue":
      if (params().get("continue") === "folder") throw { reason: "folderMissing", message: "The folder this session worked in isn't there any more." };
      if (params().get("continue") === "gone") throw { reason: "sessionNotFound", message: "That session's file isn't on this computer any more." };
      return undefined;
  }
  return undefined;
}

/** The view `&page=search` opens: the page with its words and filters, or one session. */
export function previewSearchView(request: string | undefined) {
  const search = params();
  const open = search.get("open");
  if (open === "session" || open === "elsewhere") return { kind: "session" as const, ...PREVIEW_SESSIONS[open], ...(open === "session" ? { at: 3 } : {}) };
  const scope = search.get("scope") as "request" | "project" | null;
  return {
    kind: "search" as const, ...(search.get("q") ? { query: search.get("q")! } : {}), ...(request ? { request } : {}),
    filter: { scope: scope ?? ("all" as const), agent: search.get("agent") ?? "any", since: (search.get("when") ?? "any") as "any" | "week" },
  };
}
