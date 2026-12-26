// Queued follow-ups (design § 6.2: "⌥⏎ in the composer: queued until the turn ends, then refine"). A lane on this
// computer keeps up to five messages in order; when its agent's turn ends in a state that takes a follow-up (the task
// waits for review, the way `thread.steer` takes one), the first is sent and the next waits for that turn to end.
// A turn that ends needing the person, failed or stopped holds the queue instead, visibly, until they send or remove
// it; so does a restart (nothing is sent on launch). Pure: the store applies these and keeps the queue on its lane.

import { isRunning, openQuestions, savedSender, type Sender, type Thread } from "./thread.ts";

export const QUEUE_LIMIT = 5;
export const QUEUED_TEXT_LIMIT = 4000;

export interface QueuedMessage {
  id: string;
  text: string;
  at: number;
  /** Words an agent sent while the lane couldn't take them (model/coordinator.ts, laneMessages.ts): shown and sent as
   *  from it. */
  from?: Exclude<Sender, "app">;
}

/** Why a queue waits for the person instead of sending at the next turn's end. */
export type HoldReason = "needsYou" | "failed" | "stopped" | "closed" | "restarted" | "notSent";

export interface LaneQueue {
  items: QueuedMessage[];
  held: HoldReason | null;
}

/** How a turn ended, for the queue: only `followUp` sends. */
export type TurnEnd = "followUp" | "needsYou" | "failed" | "stopped" | "closed";

export type QueueRefusal = "empty" | "tooLong" | "full";

export const QUEUE_REFUSAL_WORDS: Record<QueueRefusal, string> = {
  empty: "Write something to queue.",
  tooLong: `A queued message holds up to ${QUEUED_TEXT_LIMIT.toLocaleString("en-US")} characters.`,
  full: `Up to ${QUEUE_LIMIT} messages wait at once. Send or remove one first.`,
};

export const HOLD_WORDS: Record<HoldReason, string> = {
  needsYou: "Held: the agent is waiting for you",
  failed: "Held: the turn failed",
  stopped: "Held: the agent was stopped",
  closed: "Held: this agent takes no more follow-ups",
  restarted: "Held after Vix Code restarted",
  notSent: "Held: it couldn’t be sent",
};

const words = (text: string) => text.trim();

/** Adds a message at the end, or says why it can't. */
export function enqueue(queue: LaneQueue | undefined, message: QueuedMessage): { queue: LaneQueue } | { refused: QueueRefusal } {
  const text = words(message.text);
  if (!text) return { refused: "empty" };
  if (text.length > QUEUED_TEXT_LIMIT) return { refused: "tooLong" };
  const items = queue?.items ?? [];
  if (items.length >= QUEUE_LIMIT) return { refused: "full" };
  return { queue: { items: [...items, { ...message, text }], held: queue?.held ?? null } };
}

/** New words for one queued message; an empty or too long text leaves it as it was. */
export function editQueued(queue: LaneQueue, id: string, text: string): LaneQueue {
  const next = words(text);
  if (!next || next.length > QUEUED_TEXT_LIMIT || !queue.items.some((item) => item.id === id)) return queue;
  return { ...queue, items: queue.items.map((item) => (item.id === id ? { ...item, text: next } : item)) };
}

/** Takes one message out; an empty queue is gone (undefined), and with it any hold. */
export function removeQueued(queue: LaneQueue, id: string): LaneQueue | undefined {
  const items = queue.items.filter((item) => item.id !== id);
  return items.length ? { ...queue, items } : undefined;
}

/**
 * The turn ended: a queue that isn't held sends its first message on a follow-up; any other ending holds it.
 * A held queue stays held (only the person releases it, with Send now).
 */
export function turnEnded(queue: LaneQueue | undefined, end: TurnEnd): { queue: LaneQueue | undefined; send: QueuedMessage | null } {
  if (!queue?.items.length) return { queue, send: null };
  if (queue.held) return { queue, send: null };
  if (end !== "followUp") return { queue: { ...queue, held: end }, send: null };
  const [first, ...rest] = queue.items;
  return { queue: rest.length ? { items: rest, held: null } : undefined, send: first! };
}

/** Send now: that message goes at once and the hold is lifted, so the rest follow the turns it starts. */
export function sendNow(queue: LaneQueue, id: string): { queue: LaneQueue | undefined; send: QueuedMessage | null } {
  const message = queue.items.find((item) => item.id === id);
  if (!message) return { queue, send: null };
  const items = queue.items.filter((item) => item.id !== id);
  return { queue: items.length ? { items, held: null } : undefined, send: message };
}

/** Moves one message to position `to` (clamped to the queue); the others keep their order. */
export function moveQueued(queue: LaneQueue, id: string, to: number): LaneQueue {
  const from = queue.items.findIndex((item) => item.id === id);
  if (from < 0) return queue;
  const at = Math.max(0, Math.min(queue.items.length - 1, Math.trunc(to)));
  if (at === from) return queue;
  const items = queue.items.slice();
  const [moved] = items.splice(from, 1);
  items.splice(at, 0, moved!);
  return { ...queue, items };
}

/** What Send all now sends: every queued message in order, as one message, a blank line between them. */
export const mergedText = (queue: LaneQueue): string => queue.items.map((item) => item.text).join("\n\n");

export const SEND_ALL_TOO_LONG =
  `Together they’re longer than one message can be (${QUEUED_TEXT_LIMIT.toLocaleString("en-US")} characters). Send them one at a time, or shorten one.`;

/**
 * Send all now: the queue goes as one message at once and is gone; refused when together they'd be longer than one
 * message may be. The merged message takes the first one's id, so a failed send puts back the queue as it was.
 */
export function sendAll(queue: LaneQueue): { send: QueuedMessage } | { refused: "tooLong" | "empty" } {
  if (!queue.items.length) return { refused: "empty" };
  const text = mergedText(queue);
  if (text.length > QUEUED_TEXT_LIMIT) return { refused: "tooLong" };
  const first = queue.items[0]!;
  // One message: from an agent only when every part of it is that agent's.
  const from = first.from && queue.items.every((item) => JSON.stringify(item.from) === JSON.stringify(first.from)) ? { from: first.from } : {};
  return { send: { id: first.id, text, at: first.at, ...from } };
}

/** A send that the engine refused puts the message back in front, held, so it's never lost or sent twice. */
export function sendFailed(queue: LaneQueue | undefined, message: QueuedMessage): LaneQueue {
  const items = (queue?.items ?? []).filter((item) => item.id !== message.id);
  return { items: [message, ...items].slice(0, QUEUE_LIMIT), held: "notSent" };
}

/**
 * Whether this change of a lane's thread ended its agent's turn, and how. Null while it works on, and for a change that
 * isn't the end of a turn (a lane that wasn't working).
 */
export function turnEnd(previous: Thread | undefined, next: Thread | undefined): TurnEnd | null {
  if (!previous || !next || next.cloud || !isRunning(previous) || isRunning(next)) return null;
  const task = next.task;
  if (!task) return null;
  if (task.attention === "planApproval" || openQuestions(next).length) return "needsYou";
  if (task.state === "interrupted" || task.state === "cancelled" || task.status === "stopped") return "stopped";
  if (task.status === "failed" || task.failure) return "failed";
  if (task.status === "needsReview") return "followUp";
  return "closed";
}

/** A saved queue, checked and bounded. It comes back held: nothing is sent on launch. */
export function restoredQueue(value: unknown): LaneQueue | undefined {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  if (!raw || !Array.isArray(raw.items)) return undefined;
  const items = raw.items.flatMap((entry): QueuedMessage[] => {
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const text = typeof item?.text === "string" ? item.text.trim() : "";
    if (!item || typeof item.id !== "string" || !item.id || item.id.length > 64 || !text || text.length > QUEUED_TEXT_LIMIT) return [];
    const at = typeof item.at === "number" && Number.isFinite(item.at) ? item.at : 0;
    const from = savedSender(item.from);
    return [{ id: item.id, text, at, ...(from && from !== "app" ? { from } : {}) }];
  }).slice(0, QUEUE_LIMIT);
  return items.length ? { items, held: "restarted" } : undefined;
}

/** A queued message's first line, for its row. */
export function firstLine(text: string): string {
  return text.trim().split("\n", 1)[0]!.trim();
}
