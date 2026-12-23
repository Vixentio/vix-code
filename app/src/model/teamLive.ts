// The team, live: Rust holds one Realtime connection for the person's teams (`team:<share>`, `src-tauri/src/team_live.rs`)
// and passes on content-free hints that a teammate's run started, changed or ended, and that a notification arrived.
// A hint only says what to read again (`workCards` for that request, the work list, the team's computers); every word
// shown comes from those reads. Polling stays the fallback: a team whose topic isn't live (an older server, a dropped
// connection) is read on the work list's own 30 s cadence.
import { agentStateWord } from "./words.ts";
import type { StateWord } from "./words.ts";

type Row = Record<string, unknown>;
const uuid = (value: unknown) =>
  typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value.toLowerCase() : null;
const word = (value: unknown) => (typeof value === "string" && /^[a-z_]{1,32}$/.test(value) ? value : null);
const name = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 100) : "");

/** At most this many teams are followed live (Rust's bound too). */
export const LIVE_TEAMS = 20;
/** At most this many requests a `workCards` read names (the server's bound). */
export const CARD_WORKS = 20;

export type TeamLiveEvent =
  | { kind: "run"; share: string; work: string; run: string; project: string | null; state: string }
  | { kind: "goal"; share: string; goal: string }
  | { kind: "notification" }
  | { kind: "status"; share: string; live: boolean };

/** A `team-live` event, checked again (Rust already did): null for anything else. */
export function teamLiveEventOf(value: unknown): TeamLiveEvent | null {
  const event = (value ?? {}) as Row;
  if (event.kind === "notification") return { kind: "notification" };
  const share = uuid(event.share);
  if (!share) return null;
  if (event.kind === "status" && typeof event.live === "boolean") return { kind: "status", share, live: event.live };
  if (event.kind === "goal") { const goal = uuid(event.goal); return goal ? { kind: "goal", share, goal } : null; }
  if (event.kind !== "run") return null;
  const work = uuid(event.work), run = uuid(event.run), state = word(event.state);
  if (!work || !run || !state || (event.project != null && !uuid(event.project))) return null;
  return { kind: "run", share, work, run, project: uuid(event.project), state };
}

/** The teams to follow: the ones the person's team projects and team work name, in that order, at most `LIVE_TEAMS`. */
export function liveShares(projects: readonly { share: string }[], items: readonly { share: string }[]): string[] {
  const shares: string[] = [];
  for (const share of [...projects.map((p) => p.share), ...items.map((i) => i.share)]) {
    const id = uuid(share);
    if (id && !shares.includes(id)) shares.push(id);
  }
  return shares.slice(0, LIVE_TEAMS).sort();
}

/** One request's live card (Rust narrows `workCards` to these fields): what its agent does now and where. */
export interface LiveCard {
  work: string;
  /** The server's agent word (`editing`, `checking`, `waiting`, `queued`, `idle`…). */
  agentState: string;
  /** The request's own run is running now. */
  active: boolean;
  /** Where it runs: `cloud` or `mac`, and on whose Mac (a name), when it runs on one. */
  hostKind: string | null;
  hostName: string;
  driverName: string;
  startedAt: number | null;
  /** When this card was read. */
  readAt: number;
}

/** `workCards`' answer, narrowed by Rust: one card per request, malformed ones dropped. */
export function liveCards(answer: unknown, now: number): LiveCard[] {
  const cards = (answer as Row | null)?.cards;
  if (!Array.isArray(cards)) return [];
  return cards.slice(0, CARD_WORKS).flatMap((raw): LiveCard[] => {
    const card = (raw ?? {}) as Row;
    const work = uuid(card.work), agentState = word(card.agentState);
    if (!work || !agentState || card.archived === true) return [];
    const run = (card.run && typeof card.run === "object" ? card.run : {}) as Row;
    const started = typeof run.startedAt === "string" ? Date.parse(run.startedAt) : NaN;
    const kind = run.hostKind === "cloud" || run.hostKind === "mac" ? run.hostKind : null;
    return [{
      work, agentState, active: run.active === true, hostKind: kind, hostName: kind === "mac" ? name(run.hostName) : "",
      driverName: name(card.driverName), startedAt: Number.isFinite(started) ? started : null, readAt: now,
    }];
  });
}

/** What a team row says about its request's agent right now: the agent's word and where it runs ("Editing · Ada's
 *  Mac", "Checking · Cloud"). Null when nothing runs, so the row keeps its own state. */
export function liveLine(card: LiveCard | undefined): { status: StateWord; where: string } | null {
  if (!card || !card.active) return null;
  const status = agentStateWord(card.agentState);
  const where = card.hostKind === "cloud" ? "Cloud" : card.hostKind === "mac" ? (card.hostName ? `${card.hostName}’s Mac` : "A teammate’s Mac") : "";
  return { status, where };
}

/** Requests of one team to read cards for: the hinted ones first, then the ones that look busy, at most `CARD_WORKS`. */
export function cardWorks(hinted: readonly string[], items: readonly { id: string; share: string; state: string }[], share: string): string[] {
  const busy = items.filter((item) => item.share === share && ["in_progress", "ready", "needs_input"].includes(item.state)).map((item) => item.id);
  return [...new Set([...hinted, ...busy].map((id) => id.toLowerCase()))].filter((id) => uuid(id)).slice(0, CARD_WORKS);
}
