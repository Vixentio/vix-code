// Handing a team request to a teammate (the server's `handoff.ts`, 20261021011619_shared_work_handoff.sql): its driver
// (who decides guidance for its running agent), or its next step (who does what comes next, in one line). One person
// proposes; the teammate accepts or declines; the sender may cancel while it waits. Nothing but ids, a kind and the next
// step's words travel: no note, summary, bundle or local facts (Rust refuses them too). Pure.

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.slice(0, 100).map(row) : [];
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const id = (value: unknown) => typeof value === "string" && UUID.test(value) ? value.toLowerCase() : null;
const text = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
const instant = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

/** The server's bound on a next step's words. */
export const NEXT_STEP_LIMIT = 200;

export type HandoverKind = "driver" | "next_action";

/** One open handover, as the person's inbox lists it. */
export interface Handover {
  id: string;
  work: string;
  share: string | null;
  workTitle: string;
  kind: HandoverKind;
  sender: string | null;
  senderName: string;
  recipient: string | null;
  recipientName: string;
  /** The next step's words (a next-step handover only). */
  nextAction: string;
  /** `proposed`: waiting on the recipient; `accepted`: the run's computer still has to confirm a driver; `blocked`: it
   *  can't go through as things stand (the recipient's role, the run). */
  status: "proposed" | "accepted" | "blocked";
  revision: number;
  at: number | null;
  expiresAt: number | null;
}

function handover(value: Row): Handover | null {
  const handoverID = id(value.id), work = id(value.work);
  const kind = value.kind === "driver" || value.kind === "next_action" ? value.kind : null;
  const status = value.status === "proposed" || value.status === "accepted" || value.status === "blocked" ? value.status : null;
  const revision = typeof value.revision === "number" && Number.isSafeInteger(value.revision) && value.revision > 0 ? value.revision : null;
  if (!handoverID || !work || !kind || !status || revision === null) return null;
  return {
    id: handoverID, work, share: id(value.share), workTitle: text(value.workTitle, 200), kind,
    sender: id(value.sender), senderName: text(value.senderName, 100),
    recipient: id(value.recipient), recipientName: text(value.recipientName, 100),
    nextAction: kind === "next_action" ? text(value.nextAction, NEXT_STEP_LIMIT) : "",
    status, revision, at: instant(value.createdAt), expiresAt: instant(value.expiresAt),
  };
}

export interface HandoverInbox {
  /** Handed to this person, waiting for their answer. */
  waiting: Handover[];
  /** This person's own, still open. */
  sent: Handover[];
}

export const EMPTY_HANDOVERS: HandoverInbox = { waiting: [], sent: [] };

/** `handoffInbox`'s answer: what waits on this person and what they sent, newest first. */
export function handoverInbox(answer: unknown, me: string | null): HandoverInbox {
  const inbox = row(row(answer).inbox);
  if (!Array.isArray(inbox.waiting) || !Array.isArray(inbox.sent)) throw { reason: "invalid_answer" };
  const newest = (a: Handover, b: Handover) => (b.at ?? 0) - (a.at ?? 0);
  const mine = me?.toLowerCase() ?? null;
  return {
    waiting: rows(inbox.waiting).map(handover).filter((h): h is Handover => !!h && h.status !== "accepted" && (!mine || h.recipient === mine)).sort(newest),
    sent: rows(inbox.sent).map(handover).filter((h): h is Handover => !!h && (!mine || h.sender === mine)).sort(newest),
  };
}

/** A next step's words as the server keeps them: one line, at most 200 characters; "" when there are none. */
export function nextStepWords(words: string): string {
  return Array.from(words.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, NEXT_STEP_LIMIT).join("").trim();
}

/** The proposal that hands a request's next step to `recipient`, or null when it can't be sent as asked. */
export function nextStepBody(work: string, recipient: string, words: string, handoff: string, me: string | null) {
  const nextAction = nextStepWords(words);
  if (!nextAction || !UUID.test(recipient) || recipient.toLowerCase() === me?.toLowerCase()) return null;
  return { handoff, work, schema: 1, kind: "next_action" as const, recipient: recipient.toLowerCase(), nextAction, note: "" };
}

/** What a handover row says, from whose side it is read. */
export function handoverWords(h: Handover, side: "waiting" | "sent"): string {
  const sender = h.senderName || "A teammate", recipient = h.recipientName || "your teammate";
  if (side === "waiting") {
    if (h.status === "blocked") return `${sender} offered you this, but it can’t go through right now`;
    return h.kind === "driver" ? `${sender} offers you the driver role` : `${sender} hands you the next step: ${h.nextAction}`;
  }
  if (h.status === "accepted") return `${recipient} took the driver role. Waiting for the run’s computer`;
  if (h.status === "blocked") return `Offered to ${recipient}, but it can’t go through right now`;
  return h.kind === "driver" ? `Waiting for ${recipient} to take the driver role` : `Waiting for ${recipient} to take the next step`;
}

/** Why an answer, a cancel or a proposal failed, in the page's words. */
export function handoverFailure(reason: string | undefined): string {
  switch (reason) {
    case "stale_handoff": case "handoff_closed": return "This handover changed meanwhile. It’s shown as it is now.";
    case "handoff_open": return "A handover of this request is already waiting.";
    case "recipient_unavailable": return "That person can’t take this request.";
    case "recipient_needs_role": return "That person’s role in the team can’t take this.";
    case "handoff_not_allowed": return "Your role can’t hand this request over.";
    case "not_recipient": case "not_sender": return "This handover isn’t yours to answer.";
    case "handoff_secret": return "The words look like they hold a secret, so they weren’t sent.";
    default: return "Vix Code couldn’t send that. Try again.";
  }
}

/** A request's open next-step handover, from its `handoffSnapshot`, or null. */
export function openNextStep(answer: unknown, work: string): Handover | null {
  const data = row(row(answer).handoffs);
  const open = rows(data.handoffs).map(handover)
    .find((h) => h?.work === work.toLowerCase() && h.kind === "next_action" && (h.status === "proposed" || h.status === "accepted"));
  return open ?? null;
}
