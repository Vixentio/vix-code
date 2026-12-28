// Messages between the agents of one request (`laneMessagesV1`). Off until the person turns them on for the request; the
// engine checks, counts and delivers each one (`thread.laneMessage`), and they're shown as the agent's words, never the
// person's. An agent that can't take one now has it in its queue, as any follow-up. Pure; laneMessageStore.ts asks.

import type { EngineStatus } from "../ipc.ts";
import { enqueue } from "./queue.ts";
import { contenders, racing } from "./race.ts";
import type { Lane, Request } from "./request.ts";
import { failedStart, notice, said, type Sender } from "./thread.ts";

const NAME_LIMIT = 80;
const MOST_LANES = 12;

export const messagesHere = (status: EngineStatus | null | undefined): boolean => status?.features?.laneMessages === "available";

/** The lanes that take part: on this computer, with their copy. */
export const talkingLanes = (request: Request): Lane[] =>
  contenders(request).filter((lane) => !lane.cancelled && !lane.gone && !lane.cloud && !!lane.thread && !lane.thread.cloud && !lane.thread.creating && !failedStart(lane.thread));

/** Not in a race: its agents answer the same words apart, to be compared. */
export const offersLaneMessages = (request: Request): boolean => {
  const count = talkingLanes(request).length;
  return !racing(request) && !request.archived && count > 1 && count <= MOST_LANES;
};

export const messagesOn = (limit: number): string =>
  `This request’s agents can write to each other now, ${limit} messages in all. What one writes is that agent’s, not yours, and gives no permission.`;
export const MESSAGES_OFF = "This request’s agents no longer write to each other.";
export const MESSAGES_USED = "This request’s agents used all their messages. Turn them off and on again in the request’s menu to give them more.";

/** Another agent's name, when it wrote the message. */
export const writerOf = (from: Sender | undefined): string | null => (from && typeof from === "object" && "agent" in from ? from.agent : null);
/** The message it is a part of, when Vix Code passed on what the person wrote to nobody in particular (model/asides.ts). */
export const routedBy = (from: Sender | undefined): string | null => (from && typeof from === "object" && "routed" in from ? from.routed : null);

/** Who a message that isn't the person's is from, as its label; null for the person's own and Vix Code's. */
export const agentLabel = (from: Sender | undefined): string | null =>
  from === "coordinator" ? "From the coordinator" : routedBy(from) ? "From Vix Code" : writerOf(from) ? `From ${writerOf(from)}, another agent` : null;

const PART = "This is your part of what the person wrote to everyone who works on this.", QUOTED = 6_000;
/** An agent's part of a message, as it reads it: with what the person wrote, so nothing they meant is lost on the way. */
export function passedOn(part: string, words: string): string {
  if (part.trim() === words.trim()) return words.trim();
  const said = words.length > QUOTED ? `${words.slice(0, QUOTED).trimEnd()}…` : words;
  return `${part}\n\n${PART} Do only what stands above. The rest is done by others: leave it out of your answer, also that you didn’t do it. They wrote:\n${said.split("\n").map((each) => `> ${each}`).join("\n")}`;
}

/** What an agent wrote, without the engine's heading that a queued message carries: its label says whose it is. Of what
 *  Vix Code passed on, the agent's own part. */
export const agentText = (text: string, from: Sender | undefined): string => {
  const part = routedBy(from) ? text.indexOf(`\n\n${PART}`) : -1;
  return part > 0 ? text.slice(0, part) : headed(text, from);
};
const headed = (text: string, from: Sender | undefined): string =>
  agentLabel(from) && /^From /.test(text) && text.includes("\n\n") ? text.slice(text.indexOf("\n\n") + 2) : text;

export interface LaneMessage {
  from: string;
  name: string;
  to: string;
  text: string;
  /** What waits in the lane's queue when it can't take it now: the words under the engine's heading. */
  deliver: string | null;
  left: number;
  at: number;
}

export function laneMessage(params: Record<string, unknown>, now: number): LaneMessage | null {
  const word = (value: unknown, most: number) => (typeof value === "string" ? value.trim().slice(0, most) : "");
  const from = word(params.from, 64), to = word(params.to, 64), text = word(params.text, 4_000), deliver = word(params.deliver, 4_000);
  if (!from || !to || from === to || !text) return null;
  if (params.delivery !== "steered" && params.delivery !== "followUp" && !(params.delivery === "queued" && deliver)) return null;
  return {
    from, to, text, name: word(params.name, NAME_LIMIT) || "An agent", deliver: params.delivery === "queued" ? deliver : null,
    left: typeof params.left === "number" ? params.left : 1, at: typeof params.at === "number" && Number.isFinite(params.at) ? params.at : now,
  };
}

/** The message in the lane it went to: said, or waiting in its queue. The sender hears once the last one is used. */
export function foldLaneMessage(request: Request, message: LaneMessage, now: number): Request {
  if (![message.from, message.to].every((id) => request.lanes.some((lane) => lane.threadId === id))) return request;
  const from = { agent: message.name };
  const lanes = request.lanes.map((lane) => {
    if (!lane.thread) return lane;
    if (lane.threadId === message.from) return message.left > 0 ? lane : { ...lane, thread: notice(lane.thread, "info", MESSAGES_USED, now, message.at) };
    if (lane.threadId !== message.to) return lane;
    if (!message.deliver) return { ...lane, thread: said(lane.thread, message.text, now, undefined, from) };
    const queued = enqueue(lane.queued, { id: `${message.from}:${message.at}:${message.left}`.slice(0, 64), text: message.deliver, at: message.at, from });
    return "queue" in queued ? { ...lane, queued: queued.queue }
      : { ...lane, thread: notice(lane.thread, "info", `A message from ${message.name} couldn’t wait in this agent’s queue: five already wait.`, now, message.at) };
  });
  return { ...request, lanes, updatedAt: Math.max(request.updatedAt, now) };
}
