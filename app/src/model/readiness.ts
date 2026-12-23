// The check before a goal's request starts (docs/goals.md › Before a request starts). Rules only, over what this
// computer already knows: no AI, no network. A finding is advice with its next press; it holds the start only when the
// start would fail.

import { agentState, type AgentInfo, type AgentKind } from "./agents.ts";
import type { Request } from "./request.ts";
import { sourceName, type StartPoint } from "./startPoint.ts";
import { isRunning } from "./thread.ts";

/** `project_ready` (src-tauri/src/worktrees.rs): where the project's folder stands, as last fetched. */
export interface FolderState { folder: boolean; repository: boolean; upstream: string | null; behind: number }

export function parseFolder(answer: unknown): FolderState | null {
  const raw = (answer && typeof answer === "object" ? answer : null) as Record<string, unknown> | null;
  if (!raw || typeof raw.folder !== "boolean" || typeof raw.repository !== "boolean") return null;
  const upstream = typeof raw.upstream === "string" && raw.upstream.startsWith("refs/remotes/") ? raw.upstream : null;
  return { folder: raw.folder, repository: raw.repository, upstream, behind: Number.isSafeInteger(raw.behind) && upstream ? Math.max(raw.behind as number, 0) : 0 };
}

export type FindingPress =
  | { does: "describe" | "projects" | "agents"; label: string }
  | { does: "open"; label: string; request: string; thread: string }
  | { does: "startFrom"; label: string; point: StartPoint };

export interface Finding {
  id: "description" | "folder" | "repository" | "behind" | "files" | "agent";
  words: string;
  /** The start would fail. */
  blocks: boolean;
  press: FindingPress;
}

export interface Before {
  /** The request's words, as they are in the composer. */
  words: string;
  /** Null when it doesn't run on this computer: then only its words are checked. */
  here: {
    project: { id: string; name: string } | null;
    folder: FolderState | null;
    /** Undefined: the branch checked out. */
    point: StartPoint | undefined;
    /** This engine lets a request start from another branch. */
    canChoose: boolean;
    agent: AgentKind;
    agents: readonly AgentInfo[] | null;
  } | null;
  requests: Readonly<Record<string, Request>>;
  titleOf(request: Request): string;
}

/** A title says what; a description also says enough to begin: more lines, or more than a few words. */
export const described = (words: string): boolean => words.trim().includes("\n") || words.trim().split(/\s+/u).filter(Boolean).length >= 8;

/** Longer than any path a person writes. It bounds the matching below, which runs as they type. */
const LONGEST_PATH = 300;

/** The files and folders the words name: `src/billing/refunds.ts`, `src/billing/`, `refunds.ts`. */
export function namedPaths(words: string): string[] {
  const found = words.split(/\s+/u).filter((piece) => piece.length <= LONGEST_PATH && /[./]/u.test(piece))
    .flatMap((piece) => piece.match(/(?:[\w@.-]+\/)*[\w@.-]*\w\.[A-Za-z]\w{0,7}\b|(?:[\w@.-]+\/)+/gu) ?? []);
  return [...new Set(found.map((path) => path.replace(/^(?:\.\/)+/u, "")).filter((path) => path.length > 2 && path !== "../"))].slice(0, 50);
}

const touches = (written: string, named: string) =>
  (named.endsWith("/") ? `/${written}`.includes(`/${named}`) : written === named || written.endsWith(`/${named}`));

export function readiness(before: Before): Finding[] {
  const { words, here } = before;
  const found: Finding[] = [];
  if (here) {
    const { project, folder, point, agent, agents } = here;
    if (project && folder && !folder.folder) {
      found.push({ id: "folder", words: `${project.name}’s folder isn’t there any more.`, blocks: true, press: { does: "projects", label: "Open Projects" } });
    } else if (project && folder && !folder.repository) {
      found.push({ id: "repository", words: `${project.name}’s folder isn’t a git repository, so an agent can’t get its own copy.`, blocks: true, press: { does: "projects", label: "Open Projects" } });
    }
    const chosen = agentState(agent, agents);
    // While the agents are still being read there is nothing to say yet.
    if (agents && !chosen.usable) {
      found.push({ id: "agent", words: chosen.note ?? `${chosen.name} can’t run here.`, blocks: true, press: { does: "agents", label: "Open Agents" } });
    }
    if (folder?.upstream && folder.behind > 0 && (!point || point.kind === "branch")) {
      const remote: StartPoint = { kind: "branch", reference: folder.upstream };
      const base = point ? sourceName(point) : "The branch it starts from";
      const behind = `${base} is ${folder.behind.toLocaleString("en-US")} ${folder.behind === 1 ? "commit" : "commits"} behind ${sourceName(remote)}, as last fetched.`;
      found.push(here.canChoose
        ? { id: "behind", words: behind, blocks: false, press: { does: "startFrom", label: `Start from ${sourceName(remote)}`, point: remote } }
        : { id: "behind", words: `${behind} Pull it first to start from the newest.`, blocks: false, press: { does: "projects", label: "Open Projects" } });
    }
    const named = project ? namedPaths(words) : [];
    for (const request of named.length ? Object.values(before.requests) : []) {
      if (request.projectId !== project!.id || request.archived) continue;
      const lane = request.lanes.find((each) => each.thread && !each.thread.cloud && !each.gone && isRunning(each.thread) &&
        each.thread.written.some((path) => named.some((name) => touches(path, name))));
      if (!lane) continue;
      const paths = lane.thread!.written.filter((path) => named.some((name) => touches(path, name)));
      found.push({
        id: "files", blocks: false, press: { does: "open", label: "Open it", request: request.id, thread: lane.threadId },
        words: `“${before.titleOf(request)}” is running and already changed ${paths[0]}${paths.length > 1 ? ` and ${paths.length - 1} more of the files named here` : ""}.`,
      });
      break;
    }
  }
  if (!described(words)) {
    found.push({ id: "description", words: "This is only a title. Say what is true when it’s done, or where to look.", blocks: false, press: { does: "describe", label: "Add to it" } });
  }
  return found;
}
