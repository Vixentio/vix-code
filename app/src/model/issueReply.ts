// Writing back to the issue a request came from (src-tauri/src/issue_reply.rs): the words Vix Code suggests, what may be
// posted, and what the issue is now. The suggestion says only whether it's done and where the pull request is: no file,
// code, path or word of an agent's. Pure; the person edits the words, and only their press posts them.

import { isHost } from "./codeHost.ts";
import type { IssueRef } from "./issues.ts";
import { looksSecret } from "./promptHistory.ts";
import { reviewable } from "./publication.ts";
import { laneStage, type Request } from "./request.ts";
import { delivered } from "./pushOnly.ts";

/** An issue a comment can go to: on GitHub or GitLab, through the person's own gh or glab. */
export type WritableIssue = Extract<IssueRef, { source: "github" | "gitlab" }>;

/** Where a request's pull request is now, as its page says; null when that isn't read. */
export type PullState = "open" | "draft" | "merged" | "closed" | null;

export interface IssueNow {
  url: string;
  open: boolean;
  posted: boolean;
}

export const REPLY_CHARS = 20_000;

export const writable = (issue: IssueRef | undefined): issue is WritableIssue => issue?.source === "github" || issue?.source === "gitlab";

/** The issue's own address, for the person to read before they post. */
export function issueAddress({ source, repo, number }: WritableIssue): string {
  if (source === "gitlab") return `https://${repo}/-/issues/${number}`;
  return `https://${repo.split("/").length === 3 ? repo : `github.com/${repo}`}/issues/${number}`;
}

const ENDED = new Set(["done", "review", "failed", "stopped", "blocked"]);

/** Its agents ended, with a change or without one, or it was published: there's something to say on the issue. */
export function hasResult(request: Request): boolean {
  if (request.cloud) return false;
  if (delivered(request.publication)) return true;
  return request.phase === "active" && request.lanes.length > 0 && request.lanes.every((lane) => ENDED.has(laneStage(lane, request.lanes)));
}

/** The first words of the comment: done or not, and the pull request's address. */
export function replyDraft(request: Request, state: PullState): string {
  const url = request.publication?.pullRequest?.url;
  const pull = request.issue?.source === "gitlab" || url?.includes("/-/merge_requests/") ? "merge request" : "pull request";
  if (url && state === "merged") return `This is done. The change is merged: ${url}`;
  if (url && state === "closed") return `This isn’t done. Its ${pull} was closed without merging: ${url}`;
  if (url) return `The change for this is in a ${pull}, not merged yet: ${url}`;
  const pushed = request.publication?.pushed;
  if (pushed) return `The change for this is on the branch ${pushed.branch}.`;
  return reviewable(request) ? "The change for this is ready. It isn’t published yet." : "This isn’t done yet.";
}

/** Why these words can't be posted, or null. */
export function replyProblem(text: string): string | null {
  if (!text.trim()) return "Write something first.";
  if (Array.from(text).length > REPLY_CHARS) return "Write up to 20,000 characters.";
  return looksSecret(text) ? "This looks like it holds a password or key. Take it out before you post it." : null;
}

/** Closing is offered once everything the request made is published and its pull request is merged. */
export const mayClose = (request: Request, state: PullState): boolean =>
  writable(request.issue) && state === "merged" && !!request.publication?.pullRequest && request.publication.status === "published" && !request.publication.followUp;

/** Rust's answer, read again: only an https address on a plain host. */
export function parseIssueNow(answer: unknown): IssueNow | null {
  if (!answer || typeof answer !== "object") return null;
  const { url, open, posted } = answer as Record<string, unknown>;
  const host = typeof url === "string" ? /^https:\/\/([a-z0-9.-]+)\/[A-Za-z0-9_./-]+\/issues\/\d{1,9}$/.exec(url)?.[1] : null;
  return host && isHost(host) && typeof open === "boolean" && typeof posted === "boolean" ? { url: url as string, open, posted } : null;
}
