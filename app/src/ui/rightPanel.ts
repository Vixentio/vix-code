// What stands on the right of a request's conversation. With several agents that is their list (tasks, agents, changes),
// there from the start until the person hides it, and only when asked for in a window too narrow for both. An agent opens
// in the list's place (a row, a view asked for with ⌘\, the palette or Terminal) and goes away by Esc or its own button:
// one agent at a time, the one the person follows. A request with one agent has no list. It's this window's own: nothing is
// kept between launches. Pure: no React.

import { laneView } from "../terminal/laneView.ts";

const listeners = new Set<() => void>();
/** The agents whose request shows its panel: at most one of a request's. */
const open = new Set<string>();
export type PanelList = "tasks" | "agents" | "changes";
/** The list each request last showed; absent, its tasks. */
const lists = new Map<string, PanelList>();
/** Requests whose list the person hid, and those they asked for it in a narrow window. */
const hidden = new Set<string>();
const asked = new Set<string>();
/** Requests whose plan was being made while this window showed them: their tasks are put in the list one by one. */
const planned = new Set<string>();
let version = 0;

function tell() {
  version += 1;
  for (const listener of listeners) listener();
}

type Agents = readonly { threadId: string }[];

export const rightPanel = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  version: () => version,
  /** Whether this request (its agents) shows its panel. */
  isOpen: (agents: Agents): boolean => agents.some((agent) => open.has(agent.threadId)),
  open(agent: string) {
    if (open.has(agent)) return;
    open.add(agent);
    tell();
  },
  close(agents: Agents) {
    let changed = false;
    for (const agent of agents) changed = open.delete(agent.threadId) || changed;
    if (changed) tell();
  },
  list: (request: string): PanelList => lists.get(request) ?? "tasks",
  /** Whether the list stands beside the conversation, or in its place where there's no room for both (`narrow`). */
  isListed: (request: string, narrow = false): boolean => (narrow ? asked.has(request) : !hidden.has(request)),
  show(request: string, list?: PanelList) {
    if (list) lists.set(request, list);
    hidden.delete(request);
    asked.add(request);
    tell();
  },
  hide(request: string) {
    hidden.add(request);
    asked.delete(request);
    tell();
  },
  /** The window shows this request while its plan is made. Its list, when it opens, is new to the person. */
  planning(request: string) { planned.add(request); },
  isNew: (request: string): boolean => planned.has(request),
  /** All of its tasks have been put in the list. */
  shown(request: string) { planned.delete(request); },
  /** A window with room again forgets what was asked for while it had none. */
  roomy() {
    asked.clear();
  },
  /** A row chosen: its agent is the one followed, on the right. */
  openAgent(store: { follow(request: string, agent: string): void }, request: string, agent: string) {
    store.follow(request, agent);
    rightPanel.open(agent);
  },
  /** An agent opened from somewhere else in the app: on the right when it's one of several, else its request is it. */
  goTo(store: { follow(request: string, agent: string): void; get(): { requests: Record<string, { lanes: readonly unknown[] }> } }, request: string, agent: string) {
    store.follow(request, agent);
    if ((store.get().requests[request]?.lanes.length ?? 0) > 1) rightPanel.open(agent);
  },
};

laneView.onAsk((agent) => rightPanel.open(agent));
