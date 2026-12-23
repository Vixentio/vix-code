// One change across repositories (docs/architecture.md › One change across repositories): each project the person chose
// is a request of its own, with its own lanes, copies, trust, mode, team, review rule and pull request, and `across`
// names the others beside it. So nothing one repository allows reaches another. Only words cross, never a path or a
// file. Pure.

import { mergePlace, pullMark } from "./mergeRequest.ts";
import type { Request } from "./request.ts";
import { idOf } from "./thread.ts";
import { delivered, siteOf } from "./pushOnly.ts";

/** Projects in one change: the one New request is in and up to three more. */
export const ACROSS_MOST = 4;
/** What the person may write for one of the others. */
export const ASKED_LIMIT = 1_000;

export interface AcrossPart {
  /** The part's own request. */
  request: string;
  projectId: string;
  projectName: string;
  /** What the person asked of this project besides the words every part got. */
  asked?: string;
}

export interface Across {
  /** Every part, this one too, in the order chosen: the first has the issue, the goal and the start point. */
  parts: AcrossPart[];
  /** The other parts' pull requests this one's description names. */
  linked?: string[];
  /** Why they couldn't be added to its description, the last time. Never an error of its publish. */
  linkError?: string;
  /** Its parts come from one plan the person approved (model/acrossPlan.ts): each has its own words, and no part's agent
   *  is told another project's name or part. */
  planned?: true;
}

/** A project New request adds, with what is asked of it. */
export interface AlsoChange { project: string; asked: string }

const line = (text: string, limit: number) => {
  const plain = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/gu, " ").replace(/\s+/gu, " ").trim();
  return plain.length > limit ? `${plain.slice(0, limit - 1).replace(/[\ud800-\udbff]$/u, "").trimEnd()}…` : plain;
};

/** Whether these projects can be one change: two to four, each once, each one the window has. */
export function canCross(projects: readonly string[], known: readonly { id: string }[]): boolean {
  return projects.length > 1 && projects.length <= ACROSS_MOST && new Set(projects).size === projects.length
    && projects.every((id) => known.some((project) => project.id === id));
}

/** A part's words: the person's, then what they wrote for this project. */
export function partWords(words: string, project: string, asked = ""): string {
  const own = asked.trim().slice(0, ASKED_LIMIT);
  return own ? `${words.trimEnd()}\n\nIn ${line(project, 120)}: ${own}` : words;
}

const others = (across: Across, id: string) => across.parts.filter((part) => part.request !== id);

/** What a part's agents are told of the others: names and what is asked of each. No path, no file, no way to them. */
export function acrossBlock({ id, projectName, across }: Pick<Request, "id" | "projectName" | "across">): string {
  if (!across) return "";
  // The plan's words were made from what every project's files say, so none of the others' go along.
  if (across.planned) return "This is one part of a change; the other parts are in projects you don’t have. Do this part as written and leave the rest.";
  return [
    `This is one part of a change across ${across.parts.length} projects. You have only this one, ${line(projectName, 120)}: do its part and leave the rest.`,
    "Other agents change the others in their own copies. You can’t read or change those, and nothing you write reaches their agents. Where the projects meet (a name, an address, the shape of the data), follow the request as written and say in your last message what the others need to match: the person can pass that on.",
    "The other projects:",
    ...others(across, id).map((part) => `- ${line(part.projectName, 120)}: ${part.asked ? line(part.asked, 400) : "the same request"}`),
  ].join("\n");
}

/** What the planner is told, so it plans this project and never an agent for another. */
export function acrossPlanLine({ id, projectName, across }: Pick<Request, "id" | "projectName" | "across">): string {
  if (!across) return "";
  return `This request is one part of a change across ${across.parts.length} projects. Plan only ${line(projectName, 120)}. `
    + `${named(others(across, id).map((part) => line(part.projectName, 120)))} ${across.parts.length > 2 ? "are" : "is"} planned separately: no agent here works on ${across.parts.length > 2 ? "them" : "it"}.`;
}

/** "a", "a and b", "a, b and c". */
export function named(names: readonly string[]): string {
  return names.length < 2 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** As the window saved it, or null: two to four different projects and requests, this one among them. */
export function parseAcross(value: unknown, id: string, projectId: string): Across | null {
  const raw = value && typeof value === "object" ? value as Record<string, unknown> : null;
  if (!Array.isArray(raw?.parts) || raw.parts.length < 2 || raw.parts.length > ACROSS_MOST) return null;
  const parts: AcrossPart[] = [];
  for (const each of raw.parts as unknown[]) {
    const part = each && typeof each === "object" ? each as Record<string, unknown> : {};
    const request = idOf(part.request);
    if (!request || typeof part.projectId !== "string" || !part.projectId || typeof part.projectName !== "string") return null;
    parts.push({
      request, projectId: part.projectId, projectName: part.projectName.slice(0, 200),
      ...(typeof part.asked === "string" && part.asked.trim() ? { asked: part.asked.slice(0, ASKED_LIMIT) } : {}),
    });
  }
  if (new Set(parts.map((part) => part.request)).size !== parts.length || new Set(parts.map((part) => part.projectId)).size !== parts.length) return null;
  if (!parts.some((part) => part.request === id && part.projectId === projectId)) return null;
  const linked = Array.isArray(raw.linked) ? raw.linked.filter((url): url is string => typeof url === "string" && url.length <= 500).slice(0, ACROSS_MOST - 1) : [];
  return {
    parts,
    ...(linked.length ? { linked } : {}),
    ...(typeof raw.linkError === "string" && raw.linkError ? { linkError: raw.linkError.slice(0, 400) } : {}),
    ...(raw.planned === true ? { planned: true } : {}),
  };
}

export interface PartView {
  part: AcrossPart;
  /** Null once the person removed it. */
  request: Request | null;
  here: boolean;
}

/** The parts beside each other, in the order chosen. */
export function partViews(request: Request, requests: Record<string, Request>): PartView[] {
  return (request.across?.parts ?? []).map((part) => ({ part, request: requests[part.request] ?? null, here: part.request === request.id }));
}

/** The most of one part's words another part's message box takes (a waiting message holds QUEUED_TEXT_LIMIT in all). */
export const PASS_ON_LIMIT = 2_500;

/** The lane of a part that a person's message goes to: the followed one, while it can take one. */
const laneOf = (request: Request | null) => request?.lanes.find((lane) => lane.threadId === request.followed && lane.thread && !lane.gone);

/** What this part's agent said last, once it's done, and the other parts it can be passed on to. Null when there is nothing
 *  to pass on. Repositories stay apart (a private one's words may not belong in a public one), so only the person does it. */
export function passOn(request: Request, requests: Record<string, Request>): { words: string; to: { request: string; thread: string; projectName: string }[] } | null {
  const thread = laneOf(request)?.thread;
  if (!request.across || thread?.task?.status !== "needsReview" && thread?.task?.status !== "complete") return null;
  const words = thread.items.findLast((item) => item.kind === "agent")?.text.trim() ?? "";
  const to = partViews(request, requests).flatMap(({ request: other, part, here }) => {
    const lane = here ? undefined : laneOf(other);
    return other && lane ? [{ request: other.id, thread: lane.threadId, projectName: part.projectName }] : [];
  });
  return words && to.length ? { words, to } : null;
}

/** Another part's message box with those words quoted under what the person already wrote there. */
export function passOnDraft(current: string, project: string, words: string): string {
  const plain = words.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/gu, " ");
  const kept = plain.length > PASS_ON_LIMIT ? `${[...plain].slice(0, PASS_ON_LIMIT - 1).join("").trimEnd()}…` : plain;
  const quoted = kept.split("\n").map((each) => `> ${each}`).join("\n");
  const block = `The agent in ${line(project, 120)} said this. Match it where the projects meet, and leave the rest:\n\n${quoted}`;
  return current.trim() ? `${current.trimEnd()}\n\n${block}` : block;
}

const pullOf = (request: Request | null) => request?.publication?.pullRequest ?? null;
const publishedOf = (request: Request | null) => delivered(request?.publication) ?? null;

/** One published and another not: which stayed, which didn't and why. Null while none is published, or all are. */
export function partlyPublished(views: readonly PartView[]): { words: string; left: PartView[] } | null {
  const done = views.filter((view) => publishedOf(view.request));
  const left = views.filter((view) => view.request && !publishedOf(view.request));
  if (!done.length || !left.length) return null;
  const names = named(done.map(({ part, request }) => {
    const pull = pullOf(request);
    return `${part.projectName} (${pull ? pullMark(pull) : `branch pushed to ${siteOf(request!.publication!.pushed!)}`})`;
  }));
  const why = left.map(({ part, request }) => {
    const { status, error } = request!.publication ?? {};
    return (status === "failed" || status === "blocked" || status === "unavailable") && error
      ? `${part.projectName} didn’t publish: ${error}` : status === "publishing" ? `${part.projectName} is publishing.` : `${part.projectName} isn’t published yet.`;
  });
  return { words: `${names} ${done.length > 1 ? "are" : "is"} published and ${done.length > 1 ? "stay" : "stays"} so. ${why.join(" ")}`, left };
}

/** The pull requests a published part's description should still name. */
export function linksOwed(request: Request, requests: Record<string, Request>): string[] {
  if (!request.across || !pullOf(request)) return [];
  const linked = request.across.linked ?? [];
  return partViews(request, requests).flatMap((view) => {
    const url = view.here ? null : pullOf(view.request)?.url;
    return url && !linked.includes(url) ? [url] : [];
  });
}

export const LINKS_GITHUB_ONLY = "Links are added on GitHub only. Add them yourself on the other code host.";

/** Descriptions are changed through gh, so each side has to be a GitHub pull request. */
export const linkable = (urls: readonly string[]) => !urls.some((url) => mergePlace(url));

/** Where the links stand, once two parts are published. */
export function linkState(views: readonly PartView[], requests: Record<string, Request>): { kind: "linked" } | { kind: "owed"; error: string | null } | null {
  const done = views.flatMap((view) => view.request && pullOf(view.request) ? [view.request] : []);
  if (done.length < 2) return null;
  if (done.every((request) => !linksOwed(request, requests).length)) return { kind: "linked" };
  return { kind: "owed", error: done.find((request) => request.across?.linkError)?.across?.linkError ?? null };
}
