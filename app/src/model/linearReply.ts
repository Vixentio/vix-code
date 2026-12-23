// A comment on the Linear issue a request came from (src-tauri/src/linear_reply.rs): where the issue is, what Rust
// answered, and the words on screen. It goes through a connection of its own that can read and comment; bots keep the
// read-only one. Pure; the words the person posts are suggested and checked as for any issue (issueReply.ts).

import type { IssueRef } from "./issues.ts";

export type LinearRef = Extract<IssueRef, { source: "linear" }>;

/** `off`: not offered here (yet). `connect`: the person hasn't connected Linear for comments. */
export type LinearAccess = "off" | "connect" | "ready";

export interface LinearNow {
  url: string;
  title: string;
  open: boolean;
  /** Whether the comment is on the issue; null when it was only read. */
  posted: boolean | null;
}

/** The issue's own address, or null for one picked before requests kept its workspace. */
export const linearAddress = ({ key, workspace }: LinearRef): string | null =>
  key && workspace ? `https://linear.app/${workspace}/issue/${key}` : null;

export const parseAccess = (answer: unknown): LinearAccess | null =>
  answer === "off" || answer === "connect" || answer === "ready" ? answer : null;

/** Rust's answer, read again: only the address of the issue the request came from. */
export function parseLinearNow(answer: unknown, issue: LinearRef): LinearNow | null {
  if (!answer || typeof answer !== "object") return null;
  const { url, title, open, posted } = answer as Record<string, unknown>;
  if (typeof url !== "string" || url !== linearAddress(issue) || typeof title !== "string" || typeof open !== "boolean") return null;
  return { url, title, open, posted: typeof posted === "boolean" ? posted : null };
}

/** How connecting ended, as Rust said it: null when it worked, else its words. Undefined for anything else. */
export function parseConnected(payload: unknown): string | null | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const { state, message } = payload as Record<string, unknown>;
  if (state === "connected") return null;
  return state === "failed" ? (typeof message === "string" && message.length <= 300 ? message : "Linear wasn’t connected. Try again.") : undefined;
}

export const LINEAR_WORDS = {
  connect: "Connect Linear for comments",
  /** Said before the person leaves for Linear: exactly what is new. */
  whatIsNew: "To post from here, connect Linear once more, for comments. This is a new permission: it lets Vix Code read issues and add comments as you, and only when you press Post comment. It can’t edit, move or close issues. Your bots keep their own connection, which only reads.",
  waiting: "Finish in your browser. Vix Code continues when you’re back.",
  portBusy: "Vix Code couldn’t listen for the end of sign-in: port 28479 is in use. Close what uses it, then connect again.",
  off: "Vix Code can’t post to Linear here yet. Copy the text and paste it into the issue.",
  noPlace: "Vix Code doesn’t know this issue’s address. Copy the text and paste it into the issue.",
  asYou: "Posted as you. Everyone who can read the issue can read it.",
  state: "Vix Code can’t move the issue to Done: Linear only allows that together with editing everything else. Do it in Linear.",
  unsure: "It’s not clear whether the comment was posted.",
  missing: "The comment isn’t on the issue. You can post it again.",
} as const;
