// What GitHub says was deployed from a pull request's newest commit (pull_deployments.rs), checked again before it's
// drawn. Rust keeps each address: the window knows a deployment by its number and shows only its host.
import type { StateWord } from "./words.ts";

export type DeploymentState = "ready" | "deploying" | "waiting" | "failed" | "inactive" | "unknown";

export interface Deployment {
  id: number;
  environment: string;
  state: DeploymentState;
  /** Where it opens; null when GitHub gave no https address of a public name. */
  host: string | null;
  at: string | null;
}

export interface Deployments {
  /** The commit they're of. */
  sha: string;
  list: Deployment[];
}

export const DEPLOYMENT_WORDS: Record<DeploymentState, StateWord> = {
  ready: { word: "Ready", tone: "review" },
  deploying: { word: "Deploying", tone: "running" },
  waiting: { word: "Waiting", tone: "waiting" },
  failed: { word: "Failed", tone: "failed" },
  inactive: { word: "Not running any more", tone: "done" },
  unknown: { word: "State unknown", tone: "waiting" },
};

const object = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const HOST = /^(?=.{3,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+\.?$/u;

export function parseDeployments(value: unknown): Deployments | null {
  const raw = object(value);
  if (typeof raw.sha !== "string" || !/^[0-9a-f]{40}$/u.test(raw.sha) || !Array.isArray(raw.deployments)) return null;
  const list = raw.deployments.slice(0, 12).flatMap((each): Deployment[] => {
    const { id, environment, state, host, at } = object(each);
    if (!Number.isSafeInteger(id)) return [];
    return [{
      id: id as number, environment: (typeof environment === "string" && environment.slice(0, 100)) || "Unnamed environment",
      state: typeof state === "string" && Object.hasOwn(DEPLOYMENT_WORDS, state) ? state as DeploymentState : "unknown",
      host: typeof host === "string" && HOST.test(host) ? host : null, at: typeof at === "string" && at.length <= 40 ? at : null,
    }];
  });
  return { sha: raw.sha, list };
}

/** Only a finished deployment with an address opens. */
export const opens = (deployment: Deployment) => deployment.state === "ready" && deployment.host !== null;
