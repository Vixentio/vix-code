// The words Vix Code shows for states. They are the web's words (`stateWord` in the website's src/editor/work/words.ts,
// `LIGHT_WORDS` and `lightOf` in src/editor/fleet/fleet.ts), so the desktop and the web say the same thing. A word a
// newer server or engine sends reads generically, never as something else.

import type { Tone } from "@vixentio/ui";

export interface StateWord {
  word: string;
  tone: Tone;
}

const spaced = (word: string) => word.replaceAll("_", " ");

/**
 * This computer, as its platform names it: "This Mac" on macOS, "This PC" on Windows (the Windows app's word),
 * "This computer" on Linux. The window's user agent tells them apart (WKWebView, WebView2, WebKitGTK).
 */
export function hostNoun(userAgent: string): { name: string; inSentence: string } {
  const name = /Windows/i.test(userAgent) ? "This PC" : /Linux|X11/i.test(userAgent) ? "This computer" : "This Mac";
  return { name, inSentence: name.charAt(0).toLowerCase() + name.slice(1) };
}

/** The one name for this computer: the sidebar's host row and every line that names this computer use it. */
export const THIS_HOST = hostNoun(globalThis.navigator?.userAgent ?? "");

/** A work item's state (the server's `workStates`), as the web's `stateWord` says it. */
export function workStateWord(state: string): StateWord {
  const words: Record<string, StateWord> = {
    draft: { word: "Draft", tone: "draft" },
    ready: { word: "Ready", tone: "waiting" },
    in_progress: { word: "In progress", tone: "running" },
    needs_input: { word: "Needs you", tone: "needs-you" },
    needs_review: { word: "Needs review", tone: "review" },
    changes_requested: { word: "Changes requested", tone: "needs-you" },
    accepted: { word: "Accepted", tone: "done" },
    delivered: { word: "Published", tone: "done" },
    closed: { word: "Closed", tone: "done" },
    cancelled: { word: "Cancelled", tone: "done" },
    failed: { word: "Failed", tone: "failed" },
  };
  const spacedWord = spaced(state);
  return words[state] ?? { word: spacedWord.charAt(0).toUpperCase() + spacedWord.slice(1), tone: "waiting" };
}

export const FINISHED: StateWord = { word: "Finished", tone: "done" };

/** A local thread's task (the engine's `DeveloperTaskStatus` and `TaskAttention`), in the fleet's words. `writes`: false for
 *  an agent that was only asked something. */
export function taskStatusWord(status: string, attention?: string | null, writes = true): StateWord {
  if (attention === "permission") return { word: "Needs you", tone: "needs-you" };
  if (attention === "planApproval") return { word: "Approve the plan", tone: "needs-you" };
  // A cloud run's result held on the web (model/cloudWatch.ts `cloudHold`).
  if (attention === "reviewOnWeb") return { word: "Review on the web", tone: "needs-you" };
  if (attention === "readyToPublish") return { word: "Ready to publish", tone: "review" };
  if (attention === "publishOnWeb") return { word: "Waiting on the web", tone: "waiting" };
  if (attention === "publishing") return { word: "Publishing", tone: "running" };
  switch (status) {
    case "draft": return { word: "Looking at the project", tone: "running" };
    case "readyToApply": return { word: "Queued", tone: "waiting" };
    case "applying": return { word: writes ? "Making changes" : "Looking into it", tone: "running" };
    case "validating": return { word: "Checking the result", tone: "running" };
    case "needsReview": return { word: "Needs review", tone: "review" };
    case "complete": return { word: "Done", tone: "done" };
    case "failed": return { word: "Failed", tone: "failed" };
    case "stopped": return { word: "Stopped", tone: "done" };
    default: return { word: "Running", tone: "running" };
  }
}

/** Where a thread belongs in the inbox sidebar. */
export type Section = "needs-you" | "running" | "done";

export function sectionOf(tone: Tone): Section {
  if (tone === "needs-you" || tone === "review" || tone === "failed") return "needs-you";
  if (tone === "running" || tone === "waiting" || tone === "draft") return "running";
  return "done";
}

/** "3 min ago", "2 h ago", "Dec 14": short, for lists. */
export function ago(iso: string | number, now: number = Date.now()): string {
  const at = typeof iso === "number" ? iso : Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The permission modes, as the person reads them. Auto is the default. Never ask (`bypassPermissions` everywhere in code;
 *  the owner's name for it, 2026-12-21) becomes a new request's default only through the switch and the per-project
 *  setting Rust keeps, each set only after a native yes (model/runWithoutAsking.ts). */
export const MODES = [
  { id: "auto", word: "Auto", detail: "Gets on with the work: reads, edits, runs commands and opens your app. Asks before deleting your files, secrets and commands that send something or act elsewhere." },
  { id: "alwaysAsk", word: "Always Ask", detail: "Asks before every edit and command; only reading the project doesn’t ask." },
  { id: "bypassPermissions", word: "Never ask", detail: "Nothing asks you. What is never allowed, such as pushing code or deleting whole folders, is refused and the agent is told why. Possible secrets are taken out of your words, not out of pictures or attachments." },
] as const;

export type ModeID = (typeof MODES)[number]["id"];

/** A failure's sentence for a fixed word the core or engine sent (its own sentence when it's one of ours). */
export function failureSentence(failure: { reason?: string; message?: string } | null | undefined): string {
  if (!failure) return "Something went wrong.";
  const words: Record<string, string> = {
    engineNotReady: "The engine is starting. Try again in a moment.",
    engineStopped: "The engine stopped. Its agents stopped too; their changes so far are kept.",
    notClean: "Agents need a git repository with at least one commit.",
  };
  return (failure.reason && words[failure.reason]) || failure.message || "Something went wrong.";
}

/** A team request's agent word, as the server's live cards say it (`private.chat_agent_word`). Unknown words read
 *  generically. */
export function agentStateWord(state: string): StateWord {
  const words: Record<string, StateWord> = {
    starting: { word: "Starting", tone: "running" },
    thinking: { word: "Thinking", tone: "running" },
    reading: { word: "Reading", tone: "running" },
    editing: { word: "Editing", tone: "running" },
    checking: { word: "Checking", tone: "running" },
    fixing: { word: "Fixing", tone: "running" },
    refining: { word: "Refining", tone: "running" },
    publishing: { word: "Publishing", tone: "running" },
    undoing: { word: "Undoing", tone: "running" },
    waiting: { word: "Needs you", tone: "needs-you" },
    holding: { word: "Ready for review", tone: "review" },
    paused: { word: "Paused", tone: "waiting" },
    stopping: { word: "Stopping", tone: "waiting" },
    queued: { word: "Queued", tone: "waiting" },
    ready: { word: "Ready for review", tone: "review" },
    done: { word: "Done", tone: "done" },
    stopped: { word: "Stopped", tone: "done" },
    failed: { word: "Failed", tone: "failed" },
    idle: { word: "Idle", tone: "draft" },
  };
  const spacedWord = spaced(state);
  return words[state] ?? { word: spacedWord.charAt(0).toUpperCase() + spacedWord.slice(1), tone: "running" };
}
