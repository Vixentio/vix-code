// Development only: a lane's side chat, fork and pause over `?preview=threads` (the followed lane: Claude working on
// the revenue chart), answering the engine 1.10 commands as the engine would:
//   &side=answering   the side chat open, its answer still streaming (Stop shows)
//   &side=answered    answered, with Send to the agent
//   &side=refused     refused: the lane's agent can't answer side chats (Codex)
//   &fork=sheet       Fork from turn 2's sheet, with a first message typed
//   &fork=made        the forked request, started by its first message, with its line back
//   &fork=refused     the sheet saying a team request can't be forked
//   &pause=requested  Pausing after this step…
//   &pause=held       Paused, with Continue (the engine's list says held on the next read)
// Nothing here reaches past the preview.

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";

const SIDE = "5e1de000-1a2b-4c3d-8e4f-00000000000a";
const FORK = "f0e1d2c3-1a2b-4c3d-8e4f-00000000000b";
const params = () => new URLSearchParams(location.search);
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const ANSWER = [
  "The chart reads its colors from `CHART_COLORS` in `src/charts/palette.ts`, a fixed list of six hex values.",
  "The new tokens live in `src/theme/tokens.ts` under `chart`, so the agent is switching the chart to read `tokens.chart.series` instead. The legend uses the same list, so it changes with it.",
];

let heldOnNextRead = false;
let seeded: Store | null = null;

function side(thread: string, kind: "message" | "end", extra: Record<string, unknown>, delay: number) {
  setTimeout(() => void emit("engine://notification", { method: "thread.sideActivity", params: { thread, side: SIDE, kind, at: Date.now(), ...extra } }), delay);
}

/** The lane control commands, or undefined for any other. */
export function previewLaneControls(command: string, args: Record<string, unknown>): unknown {
  const thread = String(args.thread ?? "");
  switch (command) {
    case "thread_side": {
      if (params().get("side") === "refused") {
        throw { reason: "sideChatUnavailable", message: "Codex can't answer a side chat without being able to change files, so side chats need Claude Code." };
      }
      const answered = params().get("side") !== "answering";
      side(thread, "message", { text: ANSWER[0] }, 200);
      side(thread, "message", { text: ANSWER[1] }, answered ? 400 : 60_000);
      if (answered) side(thread, "end", { succeeded: true }, 500);
      return { thread, side: SIDE };
    }
    case "thread_side_stop":
      side(thread, "end", { succeeded: false, reason: "stopped" }, 50);
      return {};
    case "thread_fork": {
      if (params().get("fork") === "refused") throw { reason: "teamLane", message: "A team request's lane can't be forked." };
      return { thread: FORK, task: "k-fork", copy: "/Engine/Agents/thread-fork", branch: "vixentio/chart-tokens-fork",
        agent: args.agent ?? "claudeCode", forkedFrom: { thread, turn: args.turn ?? 2 } };
    }
    case "thread_summarise":
    case "thread_stop_background":
      return null;
    case "thread_messaging":
      return 20;
    case "thread_pause":
      heldOnNextRead = params().get("pause") === "held";
      return { thread, state: "requested" };
    case "thread_continue":
      heldOnNextRead = false;
      return { thread, state: "none" };
    default:
      return undefined;
  }
}

/** The engine's list as the pause preview reads it again: the followed lane, holding once asked. */
export function previewPauseList(): unknown {
  if (!seeded) return undefined;
  const { view, requests } = seeded.get();
  const followed = view.kind === "thread" ? requests[view.id]?.followed : null;
  if (!followed || !params().has("pause")) return undefined;
  return {
    lanes: { [followed]: { status: "live", lane: { thread: followed, project: { id: "p-web", name: "acme-web" }, agent: "claudeCode", mode: "auto",
      createdAt: new Date().toISOString(), stoppedByRestart: false, ...(heldOnNextRead ? { pause: "held" } : { pause: "requested" }) } } },
    orphans: [], saved: { version: 1, requests: [], layouts: {}, selected: null }, setAside: false, engine: true,
  };
}

async function followed(store: Store): Promise<{ request: string; thread: string } | null> {
  for (let i = 0; i < 80; i += 1) {
    const { view, requests, threads } = store.get();
    const request = view.kind === "thread" ? requests[view.id] : undefined;
    if (request?.followed && threads[request.followed]?.task) return { request: request.id, thread: request.followed };
    await later(50);
  }
  return null;
}

export async function seedLaneControls(store: Store) {
  const search = params();
  const sideWord = search.get("side");
  const fork = search.get("fork");
  const pause = search.get("pause");
  if (!sideWord && !fork && !pause) return;
  seeded = store;
  const lane = await followed(store);
  if (!lane) return;
  if (sideWord) {
    // After the agent's first steps, so the lane's words are there beside the sheet.
    await later(500);
    store.lanes.openSide(lane.thread);
    await later(50);
    await store.lanes.ask(lane.thread, "Where do the chart's colors come from today, and what changes for the legend?");
  }
  if (fork) {
    await later(500);
    store.openFork(lane.request, lane.thread, 2);
    store.editFork({ message: "Keep the tokens, but try a darker series for the dark theme and compare the two." });
    if (fork === "made" || fork === "refused") {
      const id = await store.confirmFork();
      if (id) {
        setTimeout(() => void emit("engine://notification", { method: "thread.task", params: { thread: FORK, task: "k-fork", title: null, state: "applying",
          status: "applying", isDraft: false, files: 0, added: 0, removed: 0 } }), 300);
        setTimeout(() => void emit("engine://notification", { method: "thread.activity", params: { thread: FORK, kind: "narration",
          text: "The chart tokens are in place from turn 2. I'll add a darker series for the dark theme beside the current one." } }), 500);
      }
    }
  }
  if (pause) {
    await later(500);
    await store.lanes.pause(lane.thread);
  }
}
