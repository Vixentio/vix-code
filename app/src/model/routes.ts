// What the person writes to nobody in particular while several agents work, and who has something to do because of it. The
// planner on this computer says so (engine `messageRoutesV1`, src-tauri/src/here_plan.rs), from who does what, where each
// stands and whose work is in its folder: each gets its own part, and one that has nothing to do isn't disturbed. What
// needs everyone's work at once is tried when it is one app (model/finish.ts `triesOf`). Without its answer the message
// goes to those who are at work or named in it, and who is done is left alone. The person's own choice of who gets it
// never comes here. Pure; store.ts asks and sends, and model/asides.ts keeps what became of it.

import { lanesNow } from "./exchange.ts";
import { hearsLater, messageAll } from "./messageAll.ts";
import { isFinalPass, laneStage, upstreamThreads, type Lane, type Request } from "./request.ts";

/** One agent as the planner hears of it. `has`: whose work is in its folder besides its own. */
export interface AtWork { name: string; part: string; stands: "working" | "finished" | "waiting" | "stopped" | "failed"; has: string[] }
export interface Worker { lane: Lane; agent: AtWork }
/** `everyone`: the person said that all of them should get it, and they get their own words. */
export interface MessageRoute { everyone?: true; to: { thread: string; words: string }[]; together: string[]; said: string }

/** What the engine takes (HerePlanner.swift, `Bounds.route…`). */
const AGENTS = 32, NAME = 80, PART = 600, MESSAGE = 4_000, TOGETHER = 5, LINE = 1_000;
const line = (text: string, most: number) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > most ? `${flat.slice(0, most - 1).trimEnd()}…` : flat; };

const stands = (lane: Lane, lanes: readonly Lane[]): AtWork["stands"] => {
  const stage = laneStage(lane, lanes);
  return stage === "running" || stage === "needs-you" ? "working" : stage === "stopped" || stage === "failed" ? stage : lane.started ? "finished" : "waiting";
};

/** Who a message can go to, now or when it begins, each by a name of its own. */
export function whoWorks(request: Request, followUps: boolean, plans: boolean): Worker[] {
  const now = new Set(messageAll(request, followUps, plans).gets), names = new Map<string, string>();
  const lanes = lanesNow(request).filter((lane) => (now.has(lane) || hearsLater(lane)) && !lane.rechecks && !isFinalPass(lane)).slice(0, AGENTS);
  for (const lane of lanes) {
    const own = line(lane.name, NAME - 4), taken = [...names.values()];
    let name = own;
    for (let next = 2; taken.includes(name); next += 1) name = `${own} ${next}`;
    names.set(lane.threadId, name);
  }
  return lanes.map((lane) => ({ lane, agent: {
    name: names.get(lane.threadId)!, stands: stands(lane, request.lanes),
    part: line([lane.writes ? "" : "Reads and says what it finds; changes nothing.", lane.brief, lane.areas.length ? `Works in ${lane.areas.join(", ")}.` : ""].filter(Boolean).join(" "), PART),
    has: upstreamThreads(request, lane).flatMap((thread) => names.get(thread) ?? []),
  } }));
}

/** The planner's answer over `who`; null when it can't be used, and then the message goes to `hearers`. */
export function parseRoute(value: unknown, who: readonly Worker[]): MessageRoute | null {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : null;
  if (!raw || !Array.isArray(raw.to) || !Array.isArray(raw.together)) return null;
  if (raw.everyone === true) return { everyone: true, to: [], together: [], said: "" };
  const text = (each: unknown, most: number) => (typeof each === "string" ? each.trim().slice(0, most) : "");
  const to: MessageRoute["to"] = [];
  for (const each of raw.to as { agent?: unknown; message?: unknown }[]) {
    const thread = who.find(({ agent }) => agent.name === each?.agent)?.lane.threadId, words = text(each?.message, MESSAGE);
    if (!thread || !words || to.some((other) => other.thread === thread)) return null;
    to.push({ thread, words });
  }
  const together = raw.together.map((each) => text(each, LINE)).filter(Boolean).slice(0, TOGETHER);
  return to.length || together.length ? { to, together, said: text(raw.said, LINE) } : null;
}

/** Who gets a message nobody decided about: whoever is at work, and whoever it names. The rest are done with their part and
 *  only hear it when nobody else would. */
export function hearers(who: readonly Worker[], words: string): string[] {
  const names = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(words);
  // One that hasn't begun reads it when it does (store.ts `tellAll`).
  const there = who.filter(({ lane }) => !hearsLater(lane));
  const hear = there.filter(({ agent }) => agent.stands === "working" || names(agent.name));
  return (hear.length ? hear : there.filter(({ agent }) => agent.stands === "finished")).map(({ lane }) => lane.threadId);
}
