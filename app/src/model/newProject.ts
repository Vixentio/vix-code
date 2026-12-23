// New project's words and shapes (newProjectStore.ts keeps the sheet, src-tauri/src/new_project.rs does the work and
// checks every name and address again).

import type { Failure, Project } from "../ipc.ts";
import { THIS_HOST } from "./words.ts";

export type Way = "create" | "clone" | "open";

/** What opening a folder came to: a project, or a folder with no git and what its first commit would hold. */
export interface Setup {
  id: string;
  name: string;
  folder: string;
  files: number;
  bytes: number;
  leftOut: string[];
  leftOutMore: number;
}
export type Opened = { kind: "added"; project: Project } | ({ kind: "setup" } & Setup);

export type CloneSource = { kind: "address"; address: string } | { kind: "repository"; repository: string };

export interface GitHubRepository { name: string; private: boolean; pushedAt: string | null }

export interface CloneProgress { step: string; percent: number }

/** What went wrong, in Rust's words, with commands to run when there are any. */
export interface Problem { reason: string; message: string; commands: string[] }

/** gh isn't here, or isn't signed in: the way to put that right, as elsewhere in the app. */
export function ghSetup(reason: string | undefined): { action: "signIn" | "installCli"; label: string } | null {
  if (reason === "ghSignedOut") return { action: "signIn", label: "Sign in to GitHub in Terminal" };
  if (reason === "ghUnavailable") return { action: "installCli", label: "Install GitHub CLI in Terminal" };
  return null;
}

export function problemOf(failure: Failure): Problem {
  const message = failure.reason === "ghSignedOut" ? `Sign in to GitHub on ${THIS_HOST.inSentence} with the GitHub CLI (gh auth login), then check again.`
    : failure.reason === "ghUnavailable" ? `The GitHub CLI (gh) isn’t on ${THIS_HOST.inSentence}. Install it and sign in, then check again.`
    : failure.message;
  return { reason: failure.reason, message, commands: failure.reason === "gitIdentityMissing" ? failure.lines ?? [] : [] };
}

/** A project's name as a GitHub repository's: letters, numbers, dots, dashes and underscores. Empty when none are left. */
export function repositoryName(name: string): string {
  return name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 100);
}

/** Whether the words in Clone's field are an address (Rust decides if it's one to clone) rather than a search. */
export function looksLikeAddress(text: string): boolean {
  return /:\/\/|::|^[^\s/]+@[^\s/]+:|^[-/~.\\]|^[A-Za-z]:\\/.test(text.trim());
}

/** The folder a clone makes, for the line that says where it goes; null until the source names one. */
export function cloneName(source: CloneSource): string | null {
  const text = source.kind === "repository" ? source.repository : source.address.trim();
  return text.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop() || null;
}

export function matching(repositories: readonly GitHubRepository[], query: string): GitHubRepository[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  return repositories.filter((each) => words.every((word) => each.name.toLowerCase().includes(word)));
}

/** A folder in a folder, written as this computer writes paths. */
export function joined(place: string, name: string): string {
  const mark = place.includes("\\") ? "\\" : "/";
  return `${place.replace(/[/\\]+$/, "")}${mark}${name}`;
}

const STEPS: Record<string, string> = { receiving: "Receiving the files", resolving: "Putting the history together", files: "Writing the files" };
export function progressWords(progress: CloneProgress | null): string {
  return progress ? `${STEPS[progress.step] ?? "Cloning"}, ${progress.percent}%` : "Reaching the repository…";
}

/** "1 file", "1,204 files". */
export const filesWords = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}`;

/** What stays out of the first commit: a few names, and how many more. */
export function leftOutWords(setup: Pick<Setup, "leftOut" | "leftOutMore">): { names: string[]; more: number } {
  const names = setup.leftOut.slice(0, 6);
  return { names, more: setup.leftOut.length - names.length + setup.leftOutMore };
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];
}

export function parseRepositories(value: unknown): { list: GitHubRepository[]; more: boolean } {
  const answer = (value ?? {}) as { repositories?: unknown; more?: unknown };
  const list = (Array.isArray(answer.repositories) ? answer.repositories : []).flatMap((each: Record<string, unknown>) =>
    typeof each?.name === "string" ? [{ name: each.name, private: each.private === true, pushedAt: typeof each.pushedAt === "string" ? each.pushedAt : null }] : []);
  return { list, more: answer.more === true };
}

export const parseOwners = strings;
