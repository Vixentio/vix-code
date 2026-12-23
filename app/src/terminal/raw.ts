// The Raw view (design § 6.1): the lane's own stream as a terminal reads, built only from the events the store
// already has. No output is invented: a tool shows its command and the outcome the engine reported, nothing more.

import type { ChatItem } from "../model/thread.ts";
import { toolOutcome } from "../ui/selectors.ts";

export type RawTone = "you" | "agent" | "command" | "denied" | "failed" | "quiet";
export type RawStatus = "Done" | "Denied" | "Failed" | "Running" | "No result";

export interface RawLine {
  id: string;
  tone: RawTone;
  /** A one-character mark in the gutter, or "". */
  mark: string;
  text: string;
  /** A command's outcome, as the engine reported it. */
  status?: RawStatus;
}

const MARKS: Partial<Record<RawTone, string>> = { you: "›", command: "$", denied: "⊘", failed: "✕" };

function line(id: string, tone: RawTone, text: string, status?: RawStatus): RawLine {
  return { id, tone, mark: MARKS[tone] ?? "", text, ...(status ? { status } : {}) };
}

export function rawLines(items: readonly ChatItem[], active: boolean): RawLine[] {
  const lines: RawLine[] = [];
  for (const item of items) {
    const key = item.kind + ":" + item.id;
    switch (item.kind) {
      case "you":
        lines.push(line(key, "you", item.text));
        break;
      case "agent":
        lines.push(line(key, "agent", item.text));
        break;
      case "tool": {
        const outcome = toolOutcome(item, active);
        lines.push(line(key, "command", item.summary, outcome));
        // The engine's own words about it (why it was denied, what failed, the result), when it gave any.
        const reason = item.reason?.trim();
        if (reason) lines.push(line(key + ":why", outcome === "Denied" ? "denied" : outcome === "Failed" ? "failed" : "quiet", reason));
        break;
      }
      case "question":
        lines.push(line(key, "quiet", (item.resolved ? "Answered: " : "Asks: ") + item.summary));
        break;
      case "notice":
        lines.push(line(key, item.tone === "failed" ? "failed" : "quiet", item.text));
        break;
    }
  }
  return lines;
}
