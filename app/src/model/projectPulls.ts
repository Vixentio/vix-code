// Every open pull request of a project, as Rust read it with the person's gh (project_pulls.rs): three lists over one
// set of pull requests. Everything is checked again here before it is drawn.
import { pullPlace } from "./codeHost.ts";
import { mergePlace } from "./mergeRequest.ts";
import type { PullStatus } from "./pullStatus.ts";

/** Which of a project's pull requests: what Vix Code published, or one of GitHub's lists. */
export type PullList = "all" | "mine" | "review";
export type PullScope = "here" | PullList;

export const PULL_SCOPES: readonly { value: PullScope; label: string }[] = [
  { value: "here", label: "From Vix Code" },
  { value: "all", label: "All" },
  { value: "mine", label: "Mine" },
  { value: "review", label: "Waiting for my review" },
];

export interface ProjectPull {
  number: number;
  url: string;
  title: string;
  author: string | null;
  branch: string | null;
  updatedAt: number;
  status: PullStatus;
}

export interface ProjectPulls {
  /** The project is on GitLab: these are merge requests, and its list has neither pipelines nor reviews. */
  gitlab: boolean;
  repo: string;
  pulls: ProjectPull[];
  lists: Record<PullList, number[]>;
  /** The list was full: GitHub may have more. */
  more: Record<PullList, boolean>;
}

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? value as Raw : {});
const text = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");
const count = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? value as number : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function status(raw: Raw): PullStatus | null {
  const { state, review } = raw;
  if (state !== "open" && state !== "draft") return null;
  return {
    state, review: review === "approved" || review === "changesRequested" ? review : "waiting", conflicts: raw.conflicts === true,
    passing: count(raw.passing), running: count(raw.running), skipped: count(raw.skipped), unknown: raw.unknown === true,
    failures: list(raw.failures).slice(0, 200).map((each) => ({ name: text(object(each).name, 256), url: text(object(each).url, 2048) || null })),
  };
}

function pull(raw: Raw, host: string, gitlab: boolean): ProjectPull | null {
  const { number, url } = raw;
  const read = status(object(raw.status)), place = gitlab ? mergePlace(url) : pullPlace(url);
  if (!Number.isInteger(number) || typeof url !== "string" || !place || place.number !== number || place.host !== host || !read) return null;
  return {
    number: number as number, url, title: text(raw.title, 256) || (gitlab ? `Merge request !${number}` : `Pull request #${number}`), author: text(raw.author, 60) || null,
    branch: text(raw.branch, 255) || null, updatedAt: Date.parse(text(raw.updatedAt, 40)) || 0, status: read,
  };
}

export function parseProjectPulls(value: unknown): ProjectPulls | null {
  const raw = object(value);
  if (typeof raw.repo !== "string" || !Array.isArray(raw.pulls)) return null;
  // `owner/name` is on github.com; elsewhere the host comes before it.
  const host = raw.repo.split("/").length > 2 ? raw.repo.split("/")[0]! : "github.com";
  const gitlab = raw.gitlab === true;
  const pulls = raw.pulls.slice(0, 150).flatMap((each) => pull(object(each), host, gitlab) ?? []);
  const known = new Set(pulls.map((each) => each.number));
  const more = object(raw.more);
  const numbers = (name: PullList) => [...new Set(list(raw[name]))].filter((n): n is number => known.has(n as number));
  return {
    gitlab, repo: raw.repo.slice(0, 200), pulls, lists: { all: numbers("all"), mine: numbers("mine"), review: numbers("review") },
    more: { all: more.all === true, mine: more.mine === true, review: more.review === true },
  };
}

export const PULLS_EMPTY: Record<PullList, { title: string; words: string }> = {
  all: { title: "No open pull requests", words: "This project has no open pull request on GitHub." },
  mine: { title: "None of yours are open", words: "Pull requests you opened on GitHub are listed here until they’re merged or closed." },
  review: { title: "Nothing waits for your review", words: "When someone asks you or one of your teams for a review on GitHub, the pull request is listed here." },
};

export const MERGES_EMPTY: Record<PullList, { title: string; words: string }> = {
  all: { title: "No open merge requests", words: "This project has no open merge request on GitLab." },
  mine: { title: "None of yours are open", words: "Merge requests you opened on GitLab are listed here until they’re merged or closed." },
  review: { title: "Nothing waits for your review", words: "Merge requests that name you as a reviewer on GitLab are listed here." },
};

/** What to say when the list couldn't be read. */
export function pullsProblem(failure: { reason: string; message: string }, shown: boolean): string {
  if (failure.reason.startsWith("glab")) return shown ? "Couldn’t read the merge requests again. This is what GitLab said last." : failure.message;
  // On another host Rust names it, and what to run.
  if (failure.reason === "ghSignedOut" && failure.message.includes("--hostname")) return failure.message;
  if (failure.reason === "ghSignedOut") return "Sign in to GitHub with gh to list this project’s pull requests.";
  if (failure.reason === "noGitHub") return failure.message || "This project’s origin isn’t on GitHub, so it has no pull requests to list.";
  return shown ? "Couldn’t read the pull requests again. This is what GitHub said last." : "Couldn’t read this project’s pull requests from GitHub.";
}
