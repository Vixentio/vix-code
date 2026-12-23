// The team at a glance: the month's Vix (`creditBalanceRead`) and the team's computers (`teamProjectStatus`), as Rust
// narrows them (`src-tauri/src/backend.rs` › `narrowed`), and which requests fold away once published. Every figure and
// name comes from an answer; a malformed one reads as nothing, never as a guess.

import { CREDIT_NAME } from "./cloud.ts";
import type { Request } from "./request.ts";
import { laneStateWord, needsYouItems } from "./request.ts";
import { sectionOf } from "./words.ts";
import { delivered } from "./pushOnly.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const milli = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const uuid = (value: unknown) =>
  typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : null;
const words = (value: unknown, max = 100) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** The month's meter: Vix used this month, of the owner's monthly limit when one is set, else of the month's included. */
export interface MonthMeter {
  usedMilli: number;
  /** What "of" names: null when the team has neither a limit nor included Vix this month. */
  ofMilli: number | null;
  /** "December": the month the server counts in. */
  month: string;
}

/** `creditBalanceRead`, narrowed. Null when the answer has no month or no figure used (the meter is left out). */
export function monthMeter(answer: unknown): MonthMeter | null {
  const credits = row(row(answer).credits);
  const usedMilli = milli(credits.monthUsedMilli);
  const month = typeof credits.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(credits.month) ? credits.month : null;
  if (usedMilli === null || !month) return null;
  const limit = milli(credits.monthlyLimitMilli);
  const included = milli(credits.monthIncludedMilli);
  const ofMilli = limit ?? (included ? included : null);
  const name = new Date(`${month}-01T00:00:00Z`).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return { usedMilli, ofMilli, month: name };
}

/** A whole number of Vix from milli-Vix, rounded up to one decimal, with thousands separated ("1,840", "12.4"). */
export function vixNumber(value: number): string {
  const tenths = Math.ceil(Math.max(0, value) / 100);
  const whole = Math.floor(tenths / 10).toLocaleString("en-US");
  return tenths % 10 ? `${whole}.${tenths % 10}` : whole;
}

/** "1,840 of 4,200 Vix", or "1,840 Vix used" without a figure to count against. */
export function meterWords(meter: MonthMeter): string {
  return meter.ofMilli === null
    ? `${vixNumber(meter.usedMilli)} ${CREDIT_NAME} used`
    : `${vixNumber(meter.usedMilli)} of ${vixNumber(meter.ofMilli)} ${CREDIT_NAME}`;
}

/** How full the bar is, 0 to 1 (null without a figure to count against). */
export function meterFill(meter: MonthMeter): number | null {
  if (meter.ofMilli === null) return null;
  return Math.min(1, meter.usedMilli / meter.ofMilli);
}

/** One of the team's computers that shared as a host. */
export interface Computer {
  user: string;
  device: string;
  /** The name its person gave it, else "Jun's computer". */
  label: string;
  /** Whose it is ("Jun Okafor"), or "You". */
  whose: string;
  online: boolean;
  asleep: boolean;
  /** Agents running and the most it takes, when the answer says. */
  running: number | null;
  most: number | null;
}

/** `teamProjectStatus`, narrowed: each computer once (a team's projects list the same computer), online first. */
export function computers(answer: unknown, me: string | null): Computer[] {
  const list = Array.isArray(row(answer).computers) ? row(answer).computers as unknown[] : [];
  const seen = new Map<string, Computer>();
  for (const value of list.slice(0, 200)) {
    const item = row(value);
    const user = uuid(item.user), device = uuid(item.device);
    if (!user || !device) continue;
    const person = words(item.name);
    const whose = user === me ? "You" : person ?? "A teammate";
    const label = words(item.deviceName) ?? (user === me ? "Your computer" : person ? `${person.split(/\s+/)[0]}’s computer` : "A teammate’s computer");
    const next: Computer = {
      user, device, label, whose, online: item.online === true, asleep: item.asleep === true,
      running: milli(item.runningAgents), most: milli(item.maxAgents),
    };
    const key = `${user}:${device}`;
    const before = seen.get(key);
    // The same computer under two projects: online, asleep and its counts are its own, so either row says the same.
    seen.set(key, before ? { ...before, online: before.online || next.online, asleep: before.asleep && next.asleep } : next);
  }
  return [...seen.values()].sort((a, b) => Number(b.online) - Number(a.online));
}

export function onlineComputers(list: readonly Computer[]): Computer[] {
  return list.filter((computer) => computer.online);
}

/** "3 computers online". */
export function computersWords(count: number): string {
  return `${count} ${count === 1 ? "computer" : "computers"} online`;
}

/** What a computer is doing, as far as the answer says: asleep, busy (at the most it takes), agents running, or idle. */
export function computerState(computer: Computer): string {
  if (computer.asleep) return "Asleep";
  if (!computer.online) return "Offline";
  if (computer.running !== null && computer.most !== null && computer.most > 0 && computer.running >= computer.most) return "Busy";
  if (computer.running) return `${computer.running} ${computer.running === 1 ? "agent" : "agents"} running`;
  return computer.running === 0 ? "Idle" : "Online";
}

export const OWN_COMPUTER = "Your computer";

/** Where a team request's run is, from its handoff snapshot's run (kind and host): a teammate's computer by name. */
export function runPlace(host: { kind: string | null; user: string | null; name: string } | null, me: string | null): string | null {
  if (!host?.kind) return null;
  if (host.kind === "cloud") return "Cloud";
  if (host.kind === "runner") return "Runners";
  if (host.kind !== "mac") return null;
  // A run names its host's person, never the device: with two computers it may not be the one in front of them.
  if (host.user && host.user === me) return OWN_COMPUTER;
  return host.name ? `${host.name.split(/\s+/)[0]}’s computer` : "A teammate’s computer";
}

/**
 * Published, and nothing more to do: a local request whose publication is published, or a cloud request whose pull
 * request the server delivered (its review read found the pull request, opened and pushed). A published request that
 * asks something of the person or is working again stays in the list.
 */
export function folds(request: Request): boolean {
  const published = request.publication?.status === "published" || !!delivered(request.publication) ||
    (!!request.cloud && request.lanes.some((lane) => !!lane.thread?.cloud?.pullRequest));
  if (!published || needsYouItems(request).length) return false;
  // The request's own word says Published once its pull request exists, so each lane is asked whether it works again.
  return request.lanes.every((lane) => sectionOf(laneStateWord(lane, request.lanes).tone) === "done");
}

/** A project's requests split into the ones the tree shows and the published ones folded into "Published · N". */
export function foldPublished(requests: readonly Request[]): { shown: Request[]; folded: Request[] } {
  const shown: Request[] = [], folded: Request[] = [];
  for (const request of requests) (folds(request) ? folded : shown).push(request);
  return { shown, folded };
}
