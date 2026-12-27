// The task a plan gave each of its agents (design § 20.5, the coordinator view): each worker's pane in a planned
// request is headed by its brief. Pure: the request's lanes in, the header's words out. A single-agent request has no
// plan to quote, so it has no header, and neither has a race (model/race.ts): each lane ran the request's own words.

import type { Lane, Request } from "./request.ts";

export interface WorkerTask {
  /** The brief on one line, for the closed header. */
  line: string;
  /** The whole brief, for the open one. */
  brief: string;
  areas: string[];
  /** A coordinator gave it (model/coordinator.ts), not a plan: headed "From the coordinator", even as its only lane. */
  from?: "coordinator";
}

export function workerTask(request: Pick<Request, "lanes"> & Partial<Pick<Request, "race">> | undefined, lane: Pick<Lane, "id" | "brief" | "areas"> & Partial<Pick<Lane, "thread" | "exchange">> | undefined): WorkerTask | null {
  if (!request || !lane || lane.id === "main" || (request.race && !lane.exchange)) return null;
  const first = lane.thread?.items[0];
  const coordinated = first?.kind === "you" && first.from === "coordinator";
  if (request.lanes.length < 2 && !coordinated) return null;
  const brief = lane.brief.trim();
  if (!brief) return null;
  return { line: brief.replace(/\s+/g, " "), brief, areas: lane.areas.filter((area) => area.trim()), ...(coordinated ? { from: "coordinator" as const } : {}) };
}
