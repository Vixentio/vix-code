// Each agent's own subscription limits (engine `agentLimitsV1`, `agents.limits`): its usage-limit windows (Claude Code's
// 5-hour and weekly windows from its own `rate_limit_event` lines, Codex's from its `account/rateLimits/read`), with
// the share used and the reset, exactly as the agent reported them. Never an estimate: an agent that reported nothing
// reads "Not reported". Pure: the engine's answer in, rows and words out. The status bar's meters and their panel
// (AgentLimits.tsx, UsagePanel.tsx), Settings › AI accounts and the menu bar all read these, so they never disagree.

import { DEFAULT_PROFILE, profileName, resetWords, type Profile } from "./laneOptions.ts";

/** Where an agent's limits stand, in the engine's words. */
export type LimitState = "reported" | "notReported" | "unavailable" | "signedOut" | "notInstalled";

/** Claude Code's word for a window: still allowed, allowed but near its limit, or reached. */
export type LimitStatus = "allowed" | "warning" | "rejected";

export interface LimitWindow {
  /** The agent's own id for the window (`five_hour`, `seven_day_opus`, `default:primary:300m`). */
  id: string;
  /** The window's length in minutes, when known. */
  minutes: number | null;
  /** The share used, 0 to 100, when the agent said. */
  usedPercent: number | null;
  status: LimitStatus | null;
  /** When the window resets (ms), when the agent said. */
  resetsAt: number | null;
  /** When the engine saw it (ms). */
  observedAt: number;
}

/** An agent's own credits beside its windows, as it words them: a balance, or no end to them. */
export interface LimitCredits {
  unlimited: boolean;
  balance: string | null;
}

export interface AgentLimitRead {
  /** The engine's agent word (`claudeCode`, `codex`, …). */
  agent: string;
  state: LimitState;
  windows: LimitWindow[];
  /** The sign-in the windows are about, when the person has several (Claude Code): the one last heard from. Absent: the
   *  usual one. */
  profile?: string;
  /** The subscription's name and its credits, only where the agent said them. */
  plan?: string;
  credits?: LimitCredits;
}

/** What the person reads everywhere a share shows: how much is used, or how much is left. */
export type LimitView = "used" | "left";

/** Near the limit from here on: the meter and the row turn the warning colour. */
export const WARN_AT_PERCENT = 80;

const STATES: readonly LimitState[] = ["reported", "notReported", "unavailable", "signedOut", "notInstalled"];
const MAX_AGENTS = 8;
const MAX_WINDOWS = 8;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const time = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? value : null;

function parseWindow(value: unknown): LimitWindow | null {
  const item = record(value);
  if (!item) return null;
  const id = typeof item.id === "string" && /^[\x21-\x7e]{1,64}$/.test(item.id) ? item.id : null;
  const observedAt = time(item.observedAt);
  if (!id || observedAt === null) return null;
  const minutes = typeof item.minutes === "number" && Number.isSafeInteger(item.minutes) && item.minutes > 0 && item.minutes <= 525_600 ? item.minutes : null;
  const used = typeof item.usedPercent === "number" && Number.isFinite(item.usedPercent) && item.usedPercent >= 0 && item.usedPercent <= 100 ? item.usedPercent : null;
  const status: LimitStatus | null = item.status === "allowed" ? "allowed" : item.status === "allowed_warning" ? "warning" : item.status === "rejected" ? "rejected" : null;
  return { id, minutes, usedPercent: used, status, resetsAt: time(item.resetsAt), observedAt };
}

/** A short word from an agent, plain and on one line, or null. */
const plain = (value: unknown, most: number): string | null =>
  typeof value === "string" && value.trim() && value.trim().length <= most && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value) ? value.trim() : null;

function parseCredits(value: unknown): LimitCredits | null {
  const item = record(value);
  if (!item) return null;
  const balance = plain(item.balance, 24);
  return item.unlimited === true || balance ? { unlimited: item.unlimited === true, balance } : null;
}

/** The engine's answer, bounded; anything unreadable is left out, never guessed. */
export function parseLimits(value: unknown): AgentLimitRead[] {
  const list = record(value)?.agents;
  if (!Array.isArray(list)) return [];
  const reads: AgentLimitRead[] = [];
  for (const entry of list.slice(0, MAX_AGENTS)) {
    const item = record(entry);
    const agent = typeof item?.agent === "string" && /^[a-z][a-zA-Z0-9]{1,31}$/.test(item.agent) ? item.agent : null;
    if (!item || !agent || reads.some((read) => read.agent === agent)) continue;
    const windows = (Array.isArray(item.windows) ? item.windows : []).slice(0, MAX_WINDOWS).map(parseWindow).filter((w): w is LimitWindow => !!w);
    const said = STATES.find((state) => state === item.state) ?? "unavailable";
    // "reported" with nothing readable is nothing reported.
    const state: LimitState = said === "reported" && !windows.length ? "notReported" : said;
    const profile = typeof item.profile === "string" && /^(default|[0-9a-f-]{36})$/.test(item.profile) ? item.profile : null;
    const plan = plain(item.plan, 32);
    const credits = parseCredits(item.credits);
    reads.push({
      agent, state, windows: state === "reported" ? windows : [],
      ...(state === "reported" ? { ...(profile ? { profile } : {}), ...(plan ? { plan } : {}), ...(credits ? { credits } : {}) } : {}),
    });
  }
  return reads;
}

/** The windows that still apply: a window whose reset has passed says nothing about now. */
export function currentWindows(read: AgentLimitRead | undefined, now: number): LimitWindow[] {
  return (read?.windows ?? []).filter((window) => window.resetsAt === null || window.resetsAt > now);
}

const MODEL_WORDS: Record<string, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku", fable: "Fable" };

/** "5-hour", "Weekly", "Weekly · Opus": the window by its length, and the model it's for when the id names one. */
export function windowName(window: Pick<LimitWindow, "id" | "minutes">): string {
  const model = Object.entries(MODEL_WORDS).find(([word]) => window.id.toLowerCase().includes(word))?.[1];
  const m = window.minutes;
  const length = m === null ? "Limit"
    : m === 10_080 ? "Weekly"
      : m % 1440 === 0 ? `${m / 1440}-day`
        : m % 60 === 0 ? `${m / 60}-hour`
          : `${m}-minute`;
  return model ? `${length} · ${model}` : length;
}

export type LimitTone = "ok" | "warning" | "reached";

/** An explicit allowed status takes precedence over a full usage reading. */
export function windowTone(window: Pick<LimitWindow, "usedPercent" | "status">): LimitTone {
  if (window.status === "rejected" || (window.status === null && window.usedPercent === 100)) return "reached";
  if (window.status === "warning" || (window.usedPercent ?? 0) >= WARN_AT_PERCENT) return "warning";
  return "ok";
}

/** The share as the person reads it: used, or what's left of it. */
export const shareOf = (used: number, view: LimitView): number => view === "left" ? 100 - used : used;

/** "41 %"; a share that isn't quite all or quite nothing says so instead of rounding to it. */
export const percent = (share: number) => share >= 99.5 && share < 100 ? "<100 %" : share > 0 && share < 0.5 ? "<1 %" : `${Math.round(share)} %`;

/** The share beside a meter: "41 %"; what's left says so, since a bare share reads as used. */
export const meterWords = (used: number, view: LimitView) => `${percent(shareOf(used, view))}${view === "left" ? " left" : ""}`;

/** "41 % used", "59 % left". */
export const shareWords = (used: number, view: LimitView) => `${percent(shareOf(used, view))} ${view}`;

/** How a window stands, without its reset: "41 % used", "Limit reached", "100 % used · runs allowed". */
export function standWords(window: Pick<LimitWindow, "usedPercent" | "status">, view: LimitView): string {
  const tone = windowTone(window);
  if (window.status === "rejected") return "Limit reached";
  if (window.usedPercent === null) return tone === "warning" ? "Near its limit" : "Within its limit";
  return `${shareWords(window.usedPercent, view)}${window.usedPercent === 100 && tone !== "reached" ? " · runs allowed" : ""}`;
}

/** One window in words: "41 % used · resets 5:00 PM", "Limit reached · resets Mon 9:00 AM", "Near its limit". */
export function windowWords(window: LimitWindow, now: number, view: LimitView = "used", locale?: string): string {
  const stands = standWords(window, view);
  return window.resetsAt === null ? stands : `${stands} · resets ${resetWords(window.resetsAt, now, locale)}`;
}

/** The time until a reset, short: "2 d 22 h", "2 h 20 min", "under a minute". */
export function untilWords(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, at - now) / 60_000);
  if (minutes < 1) return "under a minute";
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  const parts = days ? [`${days} d`, hours && `${hours} h`] : hours ? [`${hours} h`, rest && `${rest} min`] : [`${rest} min`];
  return parts.filter(Boolean).join(" ");
}

/** When something was last said: "just now", "4 min ago", then the time or the day it was. */
export function agoWords(at: number, now: number, locale?: string): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `at ${new Date(now).toDateString() === new Date(at).toDateString()
    ? new Date(at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })
    : new Date(at).toLocaleString(locale, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
}

/** Why an agent shows no window, in a few words. */
export function stateWords(state: LimitState): string {
  switch (state) {
    case "reported": case "notReported": return "Not reported";
    case "notInstalled": return "Not installed";
    case "signedOut": return "Not signed in";
    case "unavailable": return "Couldn’t read its limits";
  }
}

/** The status bar's meter for one agent: its window nearest its limit, only from what it reported. */
export interface LimitMeter {
  agent: string;
  window: LimitWindow;
  tone: LimitTone;
}

/** The window nearest its limit: reached, then near, then the highest share, then the shortest. */
export function pressing(windows: readonly LimitWindow[]): LimitWindow | null {
  const rank = (window: LimitWindow) => {
    const tone = windowTone(window);
    return [tone === "reached" ? 2 : tone === "warning" ? 1 : 0, window.usedPercent ?? -1, -(window.minutes ?? Number.MAX_SAFE_INTEGER)];
  };
  return windows.length ? windows.reduce((best, window) => {
    const [a, b] = [rank(window), rank(best)];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! > b[i]! ? window : best;
    return best;
  }) : null;
}

/** One meter per agent whose most pressing window has something to show: a share, or that it's near or reached. "Within
 *  its limit" without a share is the panel's to say. */
export const statusMeters = (reads: readonly AgentLimitRead[], now: number): LimitMeter[] => reads.flatMap((read) => {
  const top = pressing(currentWindows(read, now));
  if (!top) return [];
  const tone = windowTone(top);
  return top.usedPercent === null && tone === "ok" ? [] : [{ agent: read.agent, window: top, tone }];
});

/** The panel's rows: every agent on this computer, one that reported nothing included (it says so). */
export const panelRows = (reads: readonly AgentLimitRead[], agents: readonly { kind: string; installed: boolean }[] | null = null): AgentLimitRead[] =>
  reads.filter((read) => read.state !== "notInstalled" && agents?.find((agent) => agent.kind === read.agent)?.installed !== false);

/** One sign-in's windows in the panel. Without a name the agent has only its usual sign-in. */
export interface SignInLimits {
  id: string;
  name: string;
  windows: LimitWindow[];
  /** When the agent said the newest of them, or null when it said nothing (or all of it has reset). */
  saidAt: number | null;
  plan?: string;
  credits?: LimitCredits;
}

const signIn = (read: AgentLimitRead) => read.profile ?? DEFAULT_PROFILE;

/** What to keep for each sign-in: an answer is about one of them, so what another said before stays until it resets. */
export function rememberSignIns(kept: readonly AgentLimitRead[], reads: readonly AgentLimitRead[]): AgentLimitRead[] {
  const said = reads.filter((read) => read.state === "reported");
  const gone = (agent: string) => reads.some((read) => read.agent === agent && (read.state === "signedOut" || read.state === "notInstalled"));
  return [...said, ...kept.filter((old) => !gone(old.agent) && !said.some((read) => read.agent === old.agent && signIn(read) === signIn(old)))].slice(0, 32);
}

/** An agent's sign-ins, each with what it said last: the person's list in its order, or the usual one alone. */
export function signInLimits(read: AgentLimitRead, kept: readonly AgentLimitRead[], profiles: readonly Profile[], now: number): SignInLimits[] {
  const known = [read, ...kept.filter((old) => old.agent === read.agent)].filter((each) => each.state === "reported");
  const list = profiles.length ? profiles : [{ id: DEFAULT_PROFILE, name: null, signedIn: false }];
  return list.map((profile) => {
    const said = known.find((each) => signIn(each) === profile.id);
    const windows = currentWindows(said, now);
    return {
      id: profile.id, name: profileName(profile), windows,
      saidAt: windows.length ? Math.max(...windows.map((window) => window.observedAt)) : null,
      ...(said?.plan ? { plan: said.plan } : {}), ...(said?.credits ? { credits: said.credits } : {}),
    };
  });
}

/** "12.50 left", "Unlimited": an agent's credits in its own figure. */
export const creditWords = (credits: LimitCredits): string => credits.unlimited ? "Unlimited" : `${credits.balance} left`;

/** Every window that still applies, a line each, for the menu bar: "Claude Code · 5-hour · 41 % used · resets 5:00 PM". */
export const limitLines = (reads: readonly AgentLimitRead[], now: number, name: (agent: string) => string, view: LimitView = "used", locale?: string): string[] =>
  reads.flatMap((read) => currentWindows(read, now).map((window) => `${name(read.agent)} · ${windowName(window)} · ${windowWords(window, now, view, locale)}`));

/** The earliest future reset among the windows: when the reads should drop a window that has reset. */
export function nextReset(reads: readonly AgentLimitRead[], now: number): number | null {
  const resets = reads.flatMap((read) => currentWindows(read, now)).map((w) => w.resetsAt).filter((at): at is number => at !== null);
  return resets.length ? Math.min(...resets) : null;
}
