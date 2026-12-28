// Taking a project out of Vix Code (the sidebar's and Settings' Remove Project, which keeps its data, and Permanently Remove
// Project Data, which deletes it): what of it still works, so it has to stop first, and what the dialog says of the rest.
// The folder is never touched. Pure.
import type { State } from "./store.ts";
import { planningAcross } from "./model/acrossPlan.ts";
import { named } from "./model/across.ts";
import { coordinatorActive } from "./model/coordinator.ts";
import { isOut, making } from "./model/finish.ts";
import { beingPlanned, laneStage, type Lane, type Request } from "./model/request.ts";
import { writers } from "./model/publication.ts";
import { shipEnded } from "./model/shipIt.ts";
import { requestTitle } from "./ui/selectors.ts";

/** A project's conversations on this computer. A team's requests are the team's, whatever folder they work in. */
export const ofProject = (requests: Iterable<Request>, project: string): Request[] =>
  [...requests].filter((request) => !request.cloud && request.projectId === project);

type Now = Pick<State, "requests" | "removedRequests" | "ships" | "environments" | "aiReviews" | "host" | "tries">;

/** An agent here that works, or waits for the person's answer. A copy that waits for its first words does neither. */
const inHand = (lane: Lane, request: Request) => !lane.cloud && !lane.thread?.cloud && !(lane.thread?.forkWaiting && !lane.thread.task)
  && ["running", "needs-you"].includes(laneStage(lane, request.lanes));

export const agentsAtWork = (request: Request): Lane[] => request.lanes.filter((lane) => inHand(lane, request));

/** Whether something of a request goes on by itself. After its project went that is stopped for the person. */
export const stillWorks = (request: Request): boolean => request.phase === "planning" || coordinatorActive(request) || agentsAtWork(request).length > 0;

/** "“A tracker” had begun to work meanwhile and is being stopped." */
export const stoppedWords = (requests: readonly Request[]): string =>
  `${named(requests.map((request) => `“${requestTitle(request)}”`))} had begun to work meanwhile and ${requests.length === 1 ? "is" : "are"} being stopped.`;

/** The one whose changes are being tried in the project's folder, by title, or null. */
function triedIn(project: string, state: Pick<State, "requests" | "removedRequests" | "tries">): string | null {
  const { on } = state.tries[project] ?? {};
  if (!on) return null;
  const tried = ofProject(Object.values(withRemoved(state)), project).find((request) => writers(request).some(({ threadId }) => on.threads.includes(threadId)));
  return tried ? `“${requestTitle(tried)}”` : "A request";
}

/** What has to end before the project can go, one line for each conversation, with the way to end it. Nothing is ended
 *  for the person. `forever`: its data goes too, and with it the way to take a tried change out of the folder. */
export function toStopFirst(project: string, state: Now, forever = false): string[] {
  const { requests, ships, environments, aiReviews, host } = state;
  const lines = Object.values(requests).flatMap((request) => {
    const title = `“${requestTitle(request)}”`;
    if (request.phase !== "cancelled" && request.acrossPlan?.projects.some(({ id }) => id === project) && beingPlanned(request)) {
      return [planningAcross(request) ? `Stop the plan of ${title}.` : `Approve or cancel the plan of ${title}.`];
    }
    if (request.cloud || request.projectId !== project) return [];
    const agents = agentsAtWork(request);
    if (coordinatorActive(request)) return [`Stop the coordinator of ${title}.`];
    if (agents.length) return [request.lanes.length > 1 ? `Stop ${named(agents.map(({ name }) => name))} in ${title}.` : `Stop ${title}.`];
    if (beingPlanned(request)) return [request.phase === "planning" ? `Stop the plan of ${title}.` : `Approve or cancel the plan of ${title}.`];
    if (environments.prompts.some((prompt) => prompt.request === request.id)) return [`Answer the question in ${title}.`];
    if (making(request.finish)) return [`Stop the checks of ${title}.`];
    if (request.publication?.status === "publishing" || request.publication?.status === "recovering") return [`Wait until ${title} is published.`];
    if (request.lanes.some(({ threadId }) => ["starting", "reviewing"].includes(aiReviews[threadId]?.status ?? ""))) return [`Stop the review of ${title}.`];
    if (Object.values(ships).some((ship) => ship.request === request.id && !shipEnded(ship) && ship.phase !== "paused")) return [`Turn off Keep it moving for ${title}.`];
    return [];
  });
  // What this computer runs for a team works in the project's folder too.
  const hosted = host.live.tasks.filter((run) => run.projectId === project && ["running", "needs-you"].includes(run.status?.tone ?? ""))
    .map((run) => `Stop “${run.title}”, which runs here for ${run.team || "your team"}.`);
  const tried = forever ? triedIn(project, state) : null;
  return [...lines, ...hosted, ...(tried ? [`Take ${tried === "A request" ? "the change being tried" : tried} out of your folder.`] : [])];
}

export interface Leaving {
  /** Its conversations here, archived ones too, and how many of them have changes that weren't published. */
  conversations: number;
  unpublished: number;
  /** Those that were to go on by themselves at their usage limit's reset, by title. */
  resumes: string[];
  /** The one whose changes are being tried in the folder: they stay there. */
  tried: string | null;
  servers: boolean;
  /** Its own terminals in the strip. Those under its conversations are the window's to know (terminal/sessions.ts). */
  terminals: boolean;
  /** Bots that read its folder now. */
  bots: string[];
  /** The team whose project this folder is, when it's one. */
  team: { name: string; title: string } | null;
}

export function leaving(project: string, state: Pick<State, "requests" | "removedRequests" | "environments" | "terminalPages" | "localBots" | "teamProjects" | "resumeAt" | "tries">): Leaving {
  const mine = ofProject(Object.values(withRemoved(state)), project);
  const running = (id: string | undefined) => ["running", "starting"].includes(state.environments.lanes[id ?? ""]?.state ?? "");
  const link = state.teamProjects.find((each) => each.localProjectIds?.includes(project));
  return {
    conversations: mine.length,
    unpublished: mine.filter((request) => !isOut(request) && request.lanes.some((lane) => !lane.gone && (lane.thread?.task?.files ?? 0) > 0)).length,
    resumes: mine.filter(({ lanes }) => lanes.some(({ threadId }) => state.resumeAt[threadId] !== undefined)).map((request) => `“${requestTitle(request)}”`),
    tried: triedIn(project, state),
    servers: mine.some((request) => running(request.finish?.app) || request.lanes.some(({ threadId }) => running(threadId))),
    terminals: state.terminalPages.some((page) => page.project === project),
    bots: state.localBots.list.filter((bot) => bot.project?.id === project).map(({ name }) => name),
    team: link ? { name: link.name, title: link.teamTitle || "Your team" } : null,
  };
}

/** Every request the window holds, those of a removed project too: what a goal has used counts them. */
export const withRemoved = ({ requests, removedRequests }: Pick<State, "requests" | "removedRequests">): State["requests"] =>
  removedRequests.length ? { ...Object.fromEntries(removedRequests.map((request) => [request.id, request])), ...requests } : requests;

/** Where the person goes when what they had open went with its project: the conversation in a project that stays that
 *  something happened in last, or null. */
export function nextOpen({ requests, projects }: Pick<State, "requests" | "projects">): Request | null {
  return Object.values(requests)
    .filter((request) => !request.archived && !request.cloud && projects.some(({ id }) => id === request.projectId))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}
