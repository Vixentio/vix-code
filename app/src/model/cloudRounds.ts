// Keep it moving on a cloud run's pull request, where the server offers follow-up runs (`cloudFollowUpRead`,
// `cloudFollowUpStart`): each round is a cloud run that starts from the pull request's own branch and adds one commit to
// it. Pure: the store sends these (shipStore.ts) and the watcher decides when (shipIt.ts).

import { checkOutgoing } from "./cloud.ts";
import { cloudWords } from "./cloudWords.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const SHA = /^[\da-f]{40}$/;

/** The most a round's words may hold, as the server counts them. */
export const CLOUD_ROUND_TEXT = 4000;

/** A round sent to the cloud, kept with the watcher until its commit shows or it ends without one. */
export interface CloudRound {
  /** Its id for the server, made once: sent again after a lost answer or a restart, it's the same run, paid for once. */
  operation: string;
  /** The commit it starts from. */
  head: string;
  text: string;
  /** The run the server answered. Absent: not known to have started. */
  run?: string;
}

export function savedCloudRound(value: unknown): CloudRound | undefined {
  const { operation, head, text, run } = row(value);
  if (typeof operation !== "string" || !UUID.test(operation) || typeof head !== "string" || !SHA.test(head) ||
      typeof text !== "string" || !text || [...text].length > CLOUD_ROUND_TEXT) return undefined;
  return { operation, head, text, ...(typeof run === "string" && UUID.test(run) ? { run } : {}) };
}

/** A log's color codes and other control characters, which the server doesn't take. */
const plain = (text: string) => text.replace(/\u001b\[[\d;]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** A round's words, without the logs when something in them looks like a secret. The server redacts what's left. */
export function outgoingRound(full: string, withoutLogs: string): string {
  for (const words of [plain(full), plain(withoutLogs)]) {
    try {
      checkOutgoing(words);
      return words;
    } catch {
      // The next one says less.
    }
  }
  throw { reason: "secret" };
}

/** What's asked about follow-ups: the request, and in one with several agents, the agent whose pull request it is. */
export const followUpAsk = (work: string, agent?: string) => ({ work, ...(agent ? { agent } : {}) });

/** What the server says about follow-ups for a request. */
export interface FollowUpOffer {
  /** The server's word for it. */
  problem: string | null;
  /** Why this person can't start one, in plain words; null when they can (a run under way only means later). */
  why: string | null;
  /** The commit the server has on record for the pull request. */
  head: string | null;
}

/** Null when the server doesn't offer follow-ups to this team, or is an older one. */
export function followUpOffer(answer: unknown): FollowUpOffer | null {
  const value = row(row(answer).followUp);
  if (value.offered !== true) return null;
  const { problem, head } = value;
  return {
    problem: typeof problem === "string" ? problem : null,
    why: typeof problem !== "string" || problem === "run_active" ? null
      : cloudWords(problem === "role" ? "team_role_not_allowed" : `follow_up_${problem}`),
    head: typeof head === "string" && SHA.test(head) ? head : null,
  };
}

/** Failures that leave open whether the run started, or that pass by themselves: the same round is sent again. */
const PASSING = ["offline", "server", "busy", "rateLimited", "github_unavailable", "cloud_launch_failed", "feature_paused"];
export const sendsAgain = (error: unknown) => PASSING.includes(String(row(error).reason));
