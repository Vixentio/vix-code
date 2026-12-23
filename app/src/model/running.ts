// What runs on this Mac, lane by lane (gap 1.24): the lanes' dev servers (model/environment.ts), the commands in Vix
// Code's own terminals and whatever else listens from inside a copy (src-tauri/src/running.rs). Pure.
import type { Tone } from "@vixentio/ui";

import type { Environment } from "./environment.ts";
import type { Lane, Request } from "./request.ts";

export interface Listed {
  lane: string;
  /** The terminal tab it runs in; null outside Vix Code's terminals, where nothing here can stop it. */
  tab: string | null;
  title: string | null;
  process: string;
  ports: number[];
  /** Vix Code's engine or an agent started it. */
  ours: boolean;
}

const isPort = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0 && value < 65_536;

/** `running_list`'s answer, checked; what can't be read is left out. */
export function listedOf(value: unknown): Listed[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw: Record<string, unknown> | null) => {
    if (!raw || typeof raw.lane !== "string" || typeof raw.process !== "string") return [];
    return [{
      lane: raw.lane, tab: typeof raw.tab === "string" ? raw.tab : null, title: typeof raw.title === "string" ? raw.title : null,
      process: raw.process, ports: Array.isArray(raw.ports) ? raw.ports.filter(isPort) : [], ours: raw.ours === true,
    }];
  });
}

export interface RunningItem {
  key: string;
  kind: "server" | "command" | "other";
  name: string;
  /** What it is, in a few words. */
  detail: string;
  tone: Tone;
  ports: number[];
  /** The terminal tab Stop ends; null for the dev server (stopped by the engine) and for what can't be stopped. */
  tab: string | null;
  stoppable: boolean;
}

export interface RunningLane {
  request: Request;
  lane: Lane;
  items: RunningItem[];
}

/** Ports in a lane's block: ten, from its dev server's. */
const BLOCK = 10;

export function runningLanes(requests: Readonly<Record<string, Request>>, environments: Readonly<Record<string, Environment>>, listed: readonly Listed[]): RunningLane[] {
  const lanes = Object.values(requests).sort((a, b) => b.updatedAt - a.updatedAt)
    .flatMap((request) => request.lanes.map((lane) => ({ request, lane })));
  return lanes.flatMap(({ request, lane }) => {
    const env = environments[lane.threadId];
    const live = env?.state === "running" || env?.state === "starting";
    const items: RunningItem[] = [];
    if (env && live) {
      items.push({
        key: `server:${lane.threadId}`, kind: "server", name: "Dev server", detail: env.state === "running" ? "Running" : "Starting",
        tone: env.state === "running" ? "review" : "running", ports: [env.port], tab: null, stoppable: true,
      });
    }
    listed.filter((row) => row.lane === lane.threadId).forEach((row, index) => {
      // The dev server's own process, already said above.
      const own = !row.tab && row.ours && live && row.ports.every((port) => port >= env!.port && port < env!.port + BLOCK);
      if (own) return;
      items.push(row.tab
        ? { key: row.tab, kind: "command", name: row.title ?? row.process, detail: `${row.process} in a terminal`, tone: "review", ports: row.ports, tab: row.tab, stoppable: true }
        : { key: `other:${lane.threadId}:${index}`, kind: "other", name: row.process, detail: row.ours ? "Its agent runs it: stop the agent to end it" : "Not started by Vix Code",
            tone: "waiting", ports: row.ports, tab: null, stoppable: false });
    });
    return items.length ? [{ request, lane, items }] : [];
  });
}

export const runningCount = (lanes: readonly RunningLane[]) => lanes.reduce((sum, lane) => sum + lane.items.length, 0);
