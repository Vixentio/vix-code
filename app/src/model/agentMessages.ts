// Agents' messages to other runs of the same team (the server's `agentMessages.ts`, 20261219300000_agents_in_chat.sql).
// A running agent writes to another run by its handle; the receiving run's inbound policy decides what happens: `accept`
// hands it over as guidance at once, `hold` (the default) waits for the work's owner or the team's owner to Deliver or
// Discard it, `refuse` drops it. No permission travels in a message: what's delivered is guidance text, and the receiving
// run's own mode and guard decide. Pure: answers in, typed rows out. A message's words are content, shown only through
// the safe Markdown components.

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.slice(0, 100).map(row) : [];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const id = (value: unknown) => typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
const instant = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

export type InboundPolicy = "accept" | "hold" | "refuse";
export const INBOUND_POLICIES: readonly InboundPolicy[] = ["hold", "accept", "refuse"];

/** What each policy does, as the setting's choices say it. */
export const INBOUND_WORDS: Record<InboundPolicy, { label: string; detail: string }> = {
  hold: { label: "Hold for a decision", detail: "Messages from other agents wait until you deliver or discard them." },
  accept: { label: "Deliver at once", detail: "Messages from other agents reach this agent as guidance right away." },
  refuse: { label: "Refuse", detail: "Messages from other agents are dropped." },
};

const policyOf = (value: unknown): InboundPolicy | null => value === "accept" || value === "hold" || value === "refuse" ? value : null;

/** A message's status: held for a decision, delivered as guidance, discarded, or refused by its run's policy. */
export type MessageStatus = "held" | "delivered" | "discarded" | "refused";
const statusOf = (value: unknown): MessageStatus | null =>
  value === "held" || value === "delivered" || value === "discarded" || value === "refused" ? value : null;

export interface AgentMessage {
  id: string;
  status: MessageStatus;
  /** The sender agent's handle (`@ada-claude-chart`) and readable name. */
  from: { label: string; name: string };
  /** The receiving run: its handle, name, request and project. */
  to: { handle: string | null; label: string; name: string; work: string | null; workTitle: string; projectName: string };
  body: string;
  at: number | null;
  /** The team, for held messages read across teams. */
  share: string | null;
  decidedByName: string;
}

const label = (value: unknown) => {
  const words = text(value, 49);
  return /^@?[a-z0-9][a-z0-9-]{1,47}$/.test(words) ? (words.startsWith("@") ? words : `@${words}`) : "";
};

function message(value: unknown): AgentMessage | null {
  const m = row(value), from = row(m.from), to = row(m.to);
  const messageID = id(m.id), status = statusOf(m.status), body = typeof m.body === "string" ? m.body.trim().slice(0, 1_000) : "";
  if (!messageID || !status || !body) return null;
  return {
    id: messageID, status, body, at: instant(m.createdAt), share: id(m.share),
    from: { label: label(from.label), name: text(from.name, 160) },
    to: { handle: id(to.id), label: label(to.label ?? to.handle), name: text(to.name, 160), work: id(to.work),
      workTitle: text(to.workTitle, 200), projectName: text(to.projectName, 100) },
    decidedByName: text(m.decidedByName, 100),
  };
}

/** `agentMessagesHeld`: the messages that wait on this person, newest first. Only held ones; a bad row is dropped. */
export function heldMessages(answer: unknown): AgentMessage[] {
  return rows(row(answer).messages).map(message).filter((m): m is AgentMessage => m?.status === "held")
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** `agentMessageDecide`: the message as it is now (delivered or discarded), or null when the answer isn't one. */
export function decidedMessage(answer: unknown): AgentMessage | null {
  return message(row(answer).message);
}

/** `agentMessages`: a request's messages from agents, newest first, and whether this person decides held ones. */
export function workMessages(answer: unknown): { messages: AgentMessage[]; canDecide: boolean } {
  const value = row(answer);
  if (!Array.isArray(value.messages)) throw { reason: "invalid_answer" };
  return {
    messages: rows(value.messages).map(message).filter((m): m is AgentMessage => !!m).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
    canDecide: value.canDecide === true,
  };
}

/** One run's handle with the policy in effect: its own, the project's default, or the default (hold). */
export interface AgentHandle {
  id: string;
  label: string;
  name: string;
  /** The parallel agent it is, or null for the request's own run. */
  agent: string | null;
  inbound: InboundPolicy;
  replies: boolean;
  source: "own" | "project" | "default";
}

export interface ChatSettings {
  canManage: boolean;
  handles: AgentHandle[];
}

/** `agentChatSettings` (and `agentChatSettingsSet`'s answer, which reads the same): the request's runs and their policy. */
export function chatSettings(answer: unknown, work: string): ChatSettings {
  const value = row(row(answer).settings);
  if (id(value.work) !== work.toLowerCase() || !Array.isArray(value.handles)) throw { reason: "invalid_answer" };
  return {
    canManage: value.canManage === true,
    handles: rows(value.handles).flatMap((h): AgentHandle[] => {
      const handle = id(h.id), inbound = policyOf(h.inbound), source = h.source === "own" || h.source === "project" ? h.source : "default";
      return handle && inbound && id(h.work) === work.toLowerCase()
        ? [{ id: handle, label: label(h.label ?? h.handle), name: text(h.name, 160), agent: id(h.agent), inbound, replies: h.replies === true, source }]
        : [];
    }),
  };
}

/** The body that sets one run's policy, keeping whether its replies carry words. */
export function policyBody(handle: AgentHandle, inbound: InboundPolicy) {
  return { handle: handle.id, inbound, replies: handle.replies };
}

/** A message as one line for a list: line breaks folded, cut at `max` characters with an ellipsis. */
export function messagePreview(body: string, max = 140): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= max ? flat : chars.slice(0, max - 1).join("").trimEnd() + "…";
}

/** Who wrote to whom, in a row's words: "@ada-claude-chart to @jun-codex-api". */
export function messageRoute(m: Pick<AgentMessage, "from" | "to">): string {
  const from = m.from.label || m.from.name || "An agent";
  const to = m.to.label || m.to.name || "this request";
  return `${from} to ${to}`;
}

/** Why a decision failed, in the page's words. */
export function decideWords(reason: string | undefined): string {
  switch (reason) {
    case "agent_message_decided": return "Someone already decided this message.";
    case "agent_message_not_found": return "This message is gone.";
    case "agent_chat_not_allowed": return "Only the request’s owner or the team’s owner decides this.";
    default: return "Vix Code couldn’t send that. Try again.";
  }
}
