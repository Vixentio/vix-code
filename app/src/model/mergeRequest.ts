// A GitLab merge request, read with the person's glab (src-tauri/src/merge_request.rs): its address, and its page as
// Rust checked it. Everything here is GitLab's content and is checked again before it is drawn. Pure.
import { isHost } from "./codeHost.ts";

const LINK = /^https:\/\/([^/]+)\/((?:\w[\w.-]{0,254}\/){1,20}\w[\w.-]{0,254})\/-\/merge_requests\/([1-9]\d{0,8})$/;

/** The place a merge request's link names, or null for anything else. Rust still takes one only on a project's host. */
export function mergePlace(url: unknown): { host: string; number: number } | null {
  const [, host = "", path = "", digits] = (typeof url === "string" && LINK.exec(url)) || [];
  return isHost(host) && host !== "github.com" && !path.split("/").some((part) => part.endsWith(".")) ? { host, number: Number(digits) } : null;
}

/** What a published change is called where it is: "pull request #7", or "merge request !7" on GitLab. */
export const pullName = (pull: { url: string; number: number }): string => (mergePlace(pull.url) ? `merge request !${pull.number}` : `pull request #${pull.number}`);
/** The same at the start of a line. */
export const pullTitle = (pull: { url: string; number: number }): string => pullName(pull).replace(/^./, (first) => first.toUpperCase());
export const pullMark = (pull: { url: string; number: number }): string => `${mergePlace(pull.url) ? "!" : "#"}${pull.number}`;

export type PipelineState = "none" | "passing" | "skipped" | "failing" | "manual" | "running" | "unknown";
const PIPELINES: readonly PipelineState[] = ["none", "passing", "skipped", "failing", "manual", "running", "unknown"];
const RESULTS = ["passing", "failing", "running", "skipped"] as const;

export interface MergeJob { name: string; result: (typeof RESULTS)[number]; note: string | null }
export interface MergeComment { author: string | null; body: string; at: string | null }
export interface Discussion {
  /** Where a reply goes; null for a comment that takes none. */
  id: string | null;
  /** The file and line it's about; null for one about the whole change. */
  path: string | null;
  line: number | null;
  resolved: boolean;
  comments: MergeComment[];
}

export interface MergePage {
  url: string;
  number: number;
  title: string;
  body: string;
  state: "open" | "draft" | "merged" | "closed";
  author: string | null;
  base: string | null;
  head: string | null;
  /** The commit a merge is held to; null when it couldn't be read, and then it can't be merged here. */
  headSha: string | null;
  /** Why it can't be merged now; null when GitLab says it can. */
  blocked: string | null;
  pipeline: PipelineState;
  /** Null when they couldn't be read. */
  jobs: MergeJob[] | null;
  discussions: Discussion[] | null;
  /** Who was asked to review it, by username. */
  reviewers: string[];
  moreDiscussions: boolean;
}

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? value as Raw : {});
const text = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");

function job(value: unknown): MergeJob | [] {
  const raw = object(value), result = RESULTS.find((each) => each === raw.result), name = text(raw.name, 256);
  return result && name ? { name, result, note: text(raw.note, 60) || null } : [];
}

function discussion(value: unknown): Discussion | [] {
  const raw = object(value), comments = Array.isArray(raw.comments) ? raw.comments : [];
  if (!comments.length) return [];
  return {
    id: typeof raw.id === "string" && /^[0-9a-f]{40}$/.test(raw.id) ? raw.id : null,
    path: text(raw.path, 1024) || null, line: Number.isInteger(raw.line) ? raw.line as number : null, resolved: raw.resolved === true,
    comments: comments.map(object).map((each) => ({ author: text(each.author, 255) || null, body: text(each.body, 60_000), at: text(each.at, 40) || null })),
  };
}

export function parseMergePage(value: unknown): MergePage | null {
  const raw = object(value), place = mergePlace(raw.url);
  const state = (["open", "draft", "merged", "closed"] as const).find((each) => each === raw.state);
  if (!place || place.number !== raw.number || !state) return null;
  return {
    url: raw.url as string, number: place.number, title: text(raw.title, 256) || `Merge request !${place.number}`, body: text(raw.body, 60_000), state,
    author: text(raw.author, 255) || null, base: text(raw.base, 255) || null, head: text(raw.head, 255) || null, headSha: text(raw.headSha, 40) || null,
    blocked: text(raw.blocked, 300) || (raw.blocked === null ? null : "Couldn’t read whether it can merge."),
    pipeline: PIPELINES.find((each) => each === raw.pipeline) ?? "unknown",
    jobs: Array.isArray(raw.jobs) ? raw.jobs.flatMap(job) : null, discussions: Array.isArray(raw.discussions) ? raw.discussions.flatMap(discussion) : null,
    moreDiscussions: raw.moreDiscussions === true,
    reviewers: Array.isArray(raw.reviewers) ? raw.reviewers.flatMap((each) => text(each, 255) || []) : [],
  };
}

export const mayMerge = (page: MergePage): boolean => page.state === "open" && page.blocked === null && !!page.headSha && !!page.base;
