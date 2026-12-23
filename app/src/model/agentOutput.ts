// What a lane's agent printed, as it printed it (engine `rawOutputV1`, `thread.rawOutput`): Claude Code's stream-json
// lines and its standard error, redacted and bounded by the engine. The Raw view (ui/RawView.tsx) shows it live where
// the engine and the lane's agent give it, and its own rebuilt transcript (terminal/raw.ts) everywhere else. Pure:
// answers in, state and words out. Nothing here is written anywhere.

export type OutputStream = "stdout" | "stderr";

export interface AgentOutputLine {
  /** The engine's sequence number for the lane, from 1. */
  seq: number;
  stream: OutputStream;
  text: string;
  /** When the engine saw it (Unix ms). */
  at: number;
}

export interface AgentOutputPage {
  supported: boolean;
  lines: AgentOutputLine[];
  next: number;
  dropped: boolean;
  more: boolean;
}

/**
 * "reading": not answered yet; "live": the engine gives this lane's output; "unsupported": the lane's agent doesn't hand
 * its output over; "older": the engine has no `thread.rawOutput`; "unavailable": the last read failed (what was read
 * before is kept).
 */
export type AgentOutputStatus = "reading" | "live" | "unsupported" | "older" | "unavailable";

export interface AgentOutput {
  status: AgentOutputStatus;
  lines: AgentOutputLine[];
  /** The last sequence number read (what to ask after). */
  next: number;
  /** Earlier lines are gone: the engine's ring or this window's moved past them. */
  dropped: boolean;
}

/** As many lines as the engine keeps per lane. */
export const KEPT_LINES = 5_000;
/** The engine cuts a line to 8,192 characters; anything longer isn't from it. */
const MAX_TEXT = 8_192;
/** More than one answer holds is not an engine's answer. */
const MAX_PAGE = 2_000;

export const readingOutput: AgentOutput = { status: "reading", lines: [], next: 0, dropped: false };

const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The engine's answer, checked; null when it isn't one. Lines that aren't well formed are left out. */
export function parseAgentOutput(answer: unknown): AgentOutputPage | null {
  if (!answer || typeof answer !== "object") return null;
  const a = answer as Record<string, unknown>;
  if (typeof a.supported !== "boolean" || !Array.isArray(a.lines) || a.lines.length > MAX_PAGE || !count(a.next)) return null;
  const lines: AgentOutputLine[] = [];
  let last = 0;
  for (const raw of a.lines as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const line = raw as Record<string, unknown>;
    if (!count(line.seq) || line.seq <= last || (line.stream !== "stdout" && line.stream !== "stderr")) continue;
    if (typeof line.text !== "string" || !count(line.at)) continue;
    last = line.seq;
    lines.push({ seq: line.seq, stream: line.stream, text: line.text.length > MAX_TEXT ? line.text.slice(0, MAX_TEXT - 1) + "…" : line.text, at: line.at });
  }
  return { supported: a.supported, lines, next: a.next, dropped: a.dropped === true, more: a.more === true };
}

/** A page added to what was read. A `next` below what was read means the engine started over: read from there. */
export function mergeOutput(current: AgentOutput, page: AgentOutputPage): AgentOutput {
  if (!page.supported) return { status: "unsupported", lines: [], next: 0, dropped: false };
  const restarted = page.next < current.next;
  const after = restarted ? 0 : current.next;
  const fresh = page.lines.filter((line) => line.seq > after);
  const all = [...(restarted ? [] : current.lines), ...fresh];
  const lines = all.length > KEPT_LINES ? all.slice(all.length - KEPT_LINES) : all;
  const dropped = (restarted ? false : current.dropped) || page.dropped || lines.length < all.length;
  return { status: "live", lines, next: Math.max(page.next, fresh.at(-1)?.seq ?? 0), dropped };
}

/** A failed read: an older engine has nothing to show; otherwise what was read stays. */
export function failedOutput(current: AgentOutput, error: unknown): AgentOutput {
  const older = (error as { reason?: unknown } | null)?.reason === "protocolMismatch";
  return older ? { status: "older", lines: [], next: 0, dropped: false } : { ...current, status: "unavailable" };
}

/** What the Raw view shows: the agent's own output, the rebuilt transcript, or a line while the first read runs. */
export type RawSource = "agent" | "rebuilt" | "reading";

export function rawSource(output: AgentOutput | undefined, engineHasIt: boolean, cloud: boolean): RawSource {
  if (!engineHasIt || cloud) return "rebuilt";
  if (!output || output.status === "reading") return "reading";
  return output.lines.length > 0 && (output.status === "live" || output.status === "unavailable") ? "agent" : "rebuilt";
}

/** One plain line above the view, when there's something to say. */
export function rawNote(output: AgentOutput | undefined, source: RawSource): string | null {
  if (!output) return null;
  if (source === "agent") {
    if (output.status === "unavailable") return "The engine stopped answering. This is the agent’s output up to then.";
    return output.dropped ? "Only the agent’s most recent output is kept." : null;
  }
  if (source !== "rebuilt") return null;
  if (output.status === "live") return "The agent’s own output shows from its next run. Until then, this is rebuilt from the conversation.";
  if (output.status === "unsupported") return "This agent doesn’t hand over its own output, so this is rebuilt from the conversation.";
  return null;
}
