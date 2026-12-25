// Run on a teammate's computer, or another of the person's own: the computers that shared with a team project and
// whether each can take a request now (`teamProjectStatus`), and a request asked of one (`runRequestCreate`), from
// waiting for its person's answer to its run. Rust narrows both answers (`src-tauri/src/backend.rs` › `team_computers`,
// `run_request`). The server decides every rule again when a request is sent; these words only say it early. Pure.

import { agentKindOf, type AgentKind } from "./agents.ts";
import type { RunOnOption, Sharing, TeamProject } from "./cloud.ts";
import { cloudWords } from "./cloudWords.ts";
import { THIS_HOST, type ModeID, type StateWord } from "./words.ts";

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const uuid = (value: unknown) =>
  typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : null;
const words = (value: unknown, max = 100) => typeof value === "string" ? value.trim().slice(0, max) : "";
const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const time = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

/** The modes Vix Code asks another computer to run in. Never ask is never sent from here: it's the computer's
 *  person who would live with it, and this app asks natively before it runs anything that way. */
export const ASKED_MODES = ["alwaysAsk", "auto"] as const satisfies readonly ModeID[];
export type AskedMode = (typeof ASKED_MODES)[number];

/** An agent a computer's owner offers for a request, and the models of it to pick from (none: its own default). */
export interface OfferedAgent {
  /** The server's word for it, as a request names it. */
  backend: string;
  agent: AgentKind;
  models: { id: string; label: string }[];
}

/** The agent a request asks for among those: its backend word, and a model or "" for the agent's own. */
export interface AgentPick {
  backend: string;
  model: string;
}

/** One computer that shared with the team, as one of its projects can use it. */
export interface HostComputer {
  /** `<person>:<device>`: how the menu and the request name it. */
  key: string;
  user: string;
  device: string;
  /** "Jun’s Mac", the name its person gave it, or "Your other Mac". */
  label: string;
  /** Whose it is, by first name ("Jun"); empty for the person's own or an unnamed teammate. */
  person: string;
  own: boolean;
  modes: AskedMode[];
  /** The agents to pick from there. Empty: it says none, so its owner's choice runs. */
  agents: OfferedAgent[];
  /** It can be asked now. Else `detail` says why not. */
  can: boolean;
  status: StateWord;
  /** Its state in words: what it runs, that it starts when it wakes, or why it can't take work now. */
  detail: string;
}

const first = (name: string) => name.split(/\s+/)[0] ?? "";
const kindWord = (platform: unknown) => platform === "macOS" ? "Mac" : platform === "windows" ? "PC" : "computer";

function computerName(item: Row, person: string, own: boolean): string {
  const kind = kindWord(item.platform);
  return words(item.deviceName) || (own ? `Your other ${kind}` : person ? `${person}’s ${kind}` : `A teammate’s ${kind}`);
}

function offeredAgents(value: unknown): OfferedAgent[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 8).flatMap((each): OfferedAgent[] => {
    const item = row(each), backend = words(item.agent, 40), agent = agentKindOf(backend);
    if (!agent) return [];
    const models = Array.isArray(item.models) ? item.models.slice(0, 100).flatMap((model) => {
      const id = words(row(model).id);
      return id ? [{ id, label: words(row(model).name, 80) || id }] : [];
    }) : [];
    return [{ backend, agent, models }];
  });
}

/** What a request to `computer` asks for: the person's pick while the computer offers it, else its first agent with its own
 *  model (the one model, where the owner chose it). Null where it offers none. */
export function agentPick(computer: Pick<HostComputer, "agents">, pick: Partial<AgentPick> | null): AgentPick | null {
  const offered = computer.agents.find((each) => each.backend === pick?.backend) ?? computer.agents[0];
  if (!offered) return null;
  const only = offered.models.length === 1 ? offered.models[0]!.id : "";
  return { backend: offered.backend, model: offered.backend === pick?.backend && offered.models.some((model) => model.id === pick.model) ? pick.model! : only };
}

/** The computers that can run `project`: those that can be asked first, and of those the ones online, the person's own
 *  before teammates'. The one Vix Code runs on (`here`) is left out: it's "This Mac". */
export function hostComputers(answer: unknown, project: string, me: string | null, here: string | null): HostComputer[] {
  const list = row(answer).computers;
  if (!Array.isArray(list)) throw { reason: "invalid_answer" };
  return list.slice(0, 50).flatMap((value): HostComputer[] => {
    const item = row(value);
    const user = uuid(item.user), device = uuid(item.device);
    if (!user || !device || device === here || !Array.isArray(item.projects) || !item.projects.some((id) => uuid(id) === project)) return [];
    const own = user === me;
    const person = own ? "" : first(words(item.name));
    const modes = ASKED_MODES.filter((mode) => Array.isArray(item.modes) && item.modes.includes(mode));
    return [{ key: `${user}:${device}`, user, device, label: computerName(item, person, own), person, own, modes, agents: offeredAgents(item.agents), ...standing(item, own, modes) }];
  }).sort((a, b) => Number(b.can) - Number(a.can) || online(b) - online(a) || Number(b.own) - Number(a.own) || a.label.localeCompare(b.label));
}

const online = (computer: HostComputer) => Number(computer.status.word === "Online");

function standing(item: Row, own: boolean, modes: readonly AskedMode[]): Pick<HostComputer, "can" | "status" | "detail"> {
  const running = count(item.runningAgents) ?? 0, most = count(item.maxAgents);
  const live = item.sharing === true, asleep = item.asleep === true;
  const no = (word: string, detail: string, tone: StateWord["tone"] = "waiting") => ({ can: false, status: { tone, word }, detail });
  if (live || asleep) {
    if (item.accepts !== true) return no(live ? "Online" : "Asleep", "Takes no requests now");
    if (!modes.length) return no(live ? "Online" : "Asleep", "Takes only requests in Never ask, which Vix Code doesn’t send");
    if (asleep && !live) return { can: true, status: { tone: "waiting", word: "Asleep" }, detail: own ? "Starts when it wakes" : "Gets the request when it wakes" };
    const agents = most === null ? (running ? `${running} ${running === 1 ? "agent" : "agents"} running` : "") : `${running} of ${most} agents running`;
    if (most !== null && running >= most) return no("Busy", agents);
    return { can: true, status: { tone: "review", word: "Online" }, detail: agents };
  }
  if (item.online === true) return no("Online", "Isn’t sharing right now");
  // One of the person's own can still be asked: the server keeps the request a day.
  if (own && modes.length) return { can: true, status: { tone: "waiting", word: "Offline" }, detail: "The request waits up to 24 hours" };
  return no("Offline", "");
}

/** The mode a request to `computer` starts in: the person's pick while it takes it, else Auto, else Always Ask. */
export function askedMode(computer: Pick<HostComputer, "modes">, pick: ModeID | null): AskedMode {
  return computer.modes.find((mode) => mode === pick) ?? (computer.modes.includes("auto") ? "auto" : "alwaysAsk");
}

/** Whether Run on offers other computers, and why not. `list` is null until the team project's computers were read. */
export function computersOption(input: {
  signedIn: boolean; localOnly: boolean; teamError: string | null; project: TeamProject | null;
  list: readonly HostComputer[] | null; failure: string | null;
}): RunOnOption {
  const no = (reason: string): RunOnOption => ({ enabled: false, reason });
  if (!input.signedIn || input.localOnly) return no("Sign in to ask another computer.");
  if (input.teamError) return no(input.teamError);
  if (!input.project) return no("Computers are shared with a team project. You have none yet.");
  if (input.project.role !== "editor" && input.project.role !== "owner") return no("Ask the team owner for editor access.");
  if (!input.list) return no(input.failure ?? "Checking computers…");
  if (!input.list.length) return no(`No other computer is shared with ${input.project.name}. Its person turns on Hosting in Settings.`);
  return { enabled: input.list.some((computer) => computer.can), reason: null };
}

// ---- A request to a computer

export interface ComputerRequest {
  id: string;
  work: string;
  host: string;
  /** "Jun’s Mac", as its row in Run on says it. */
  label: string;
  person: string;
  own: boolean;
  live: boolean;
  asleep: boolean;
  /** The server's word: queued, claimed, accepted, started, declined, failed, cancelled, expired, or a newer one. */
  status: string;
  reason: string | null;
  run: string | null;
  /** Its person said yes somewhere; the computer starts it when it's there. */
  approved: boolean;
  /** The mode it was asked in, to ask another computer the same way. */
  mode: AskedMode | null;
  /** The agent it was asked for (null: the owner's choice). */
  pick: AgentPick | null;
  createdAt: number | null;
  expiresAt: number | null;
}

export function computerRequest(value: unknown): ComputerRequest | null {
  const item = row(value);
  const id = uuid(item.id), work = uuid(item.work), host = uuid(item.host);
  const word = (raw: unknown) => typeof raw === "string" && /^[a-z_]{1,32}$/.test(raw) ? raw : null;
  const status = word(item.status);
  if (!id || !work || !host || !status) return null;
  const own = item.own === true;
  const person = own ? "" : first(words(item.hostName));
  return {
    id, work, host, own, person, label: computerName(item, person, own), live: item.hostLive === true, asleep: item.hostAsleep === true,
    status, reason: word(item.reason), run: uuid(item.run), approved: time(item.approvedAt) !== null,
    mode: ASKED_MODES.find((mode) => mode === item.mode) ?? null,
    pick: words(item.backend, 40) ? { backend: words(item.backend, 40), model: words(item.model) } : null,
    createdAt: time(item.createdAt), expiresAt: time(item.expiresAt),
  };
}

/** The person's requests for one shared request, newest first. */
export function computerRequests(answer: unknown, work: string): ComputerRequest[] {
  const list = row(answer).requests;
  if (!Array.isArray(list)) throw { reason: "invalid_answer" };
  return list.slice(0, 50).flatMap((value) => {
    const request = computerRequest(value);
    return request?.work === work ? [request] : [];
  }).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** It hasn't started or ended: still followed. */
export function requestOpen(request: Pick<ComputerRequest, "status">): boolean {
  return ["queued", "claimed", "accepted"].includes(request.status);
}

/** The server lets it be withdrawn until the computer accepts it. */
export function canWithdraw(request: Pick<ComputerRequest, "status">): boolean {
  return request.status === "queued" || request.status === "claimed";
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A label inside a sentence: "your other Mac", "a teammate’s Mac"; a name keeps its capital. */
const inSentence = (label: string) => label.replace(/^(Your|A) /, (word) => word.toLowerCase());

/** Where a request stands, as one state and one sentence. Null once its run shows it (started). */
export function requestStanding(request: ComputerRequest): { status: StateWord; line: string } | null {
  const host = inSentence(request.label), who = request.person || "its person";
  const waiting = (line: string) => ({ status: { tone: "waiting", word: "Sent" } as StateWord, line });
  const ended = (word: string, line: string, tone: StateWord["tone"] = "done") => ({ status: { tone, word } as StateWord, line });
  switch (request.status) {
    case "started": return null;
    case "queued":
    case "claimed":
      if (request.asleep) return waiting(`${capital(host)} is asleep. ${request.own || request.approved ? "It starts" : `${capital(who)} is asked`} when it wakes.`);
      if (request.approved) return waiting(request.live ? `${capital(who)} accepted. Starting on ${host}.` : `${capital(who)} accepted. It starts when ${host} is back.`);
      if (!request.live) return waiting(`${capital(host)} is offline. The request waits until it’s back or expires.`);
      return waiting(request.own ? `Waiting for ${host} to start it.` : `Waiting for ${who} to accept.`);
    case "accepted": return { status: { tone: "running", word: "Starting" }, line: `Accepted. Starting on ${host}.` };
    case "declined":
      return ended("Declined", request.reason === "busy" ? `${capital(host)} was running as many agents as it takes.`
        : request.reason === "outside_hours" ? `${capital(host)} takes requests at other hours.`
        : request.reason === "mode_not_allowed" ? `${capital(host)} doesn’t run requests in that permission mode.`
        : request.reason === "not_allowed" ? `${capital(who)} doesn’t take requests from you on this project.`
        : `${capital(who)} declined.`);
    case "failed":
      return ended("Didn’t start", request.reason === "not_cloned" ? `${capital(host)} doesn’t have this project.`
        : request.reason === "not_authorized" ? `Agents aren’t set up for this project on ${host}.`
        : request.reason === "not_started" ? `${capital(host)} accepted but didn’t start it in time.`
        : `It couldn’t start on ${host}.`, "failed");
    case "cancelled":
      return ended("Cancelled", request.reason === "role_lost" ? "Your role in the team changed."
        : request.reason === "not_shared" ? `${capital(who)} no longer shares this computer with you.` : "You took the request back.");
    case "expired": return ended("Expired", request.own ? `${capital(host)} didn’t come back in time.` : "Nobody answered in time.");
    default: return ended("Changed", "It changed in a newer version of Vixentio.");
  }
}

/** Why asking a computer failed, by the server's code; everything a shared request can answer reads as it does for the
 *  cloud (cloudWords.ts), without its cloud-only advice. */
export function askWords(error: unknown): string {
  const code = (error as { reason?: unknown } | null)?.reason;
  switch (code) {
    case "host_unavailable": return "That computer isn’t sharing with this project now. Choose another.";
    case "host_not_shared": return "Its person doesn’t share their computers with you. They choose who may ask in Settings, Hosting.";
    case "host_not_accepting": return "That computer takes no requests right now. Choose another.";
    case "mode_not_allowed": return "That computer doesn’t take requests in this permission mode.";
    case "host_agent_unavailable": return "That computer doesn’t offer this agent or model any more. Choose again.";
    case "agent_not_allowed": return "The team doesn’t allow this agent on its computers. Choose another.";
    case "host_busy": return "That computer is running as many agents as it takes. Ask again when one ends.";
    case "device_not_found": case "device_removed": case "device_stopped": return "That computer’s sharing was turned off. Turn it on there first.";
    case "member_mac_task_limit": return "You’ve reached today’s limit of requests to teammates’ computers. Ask the team owner to raise it.";
    case "too_many_run_requests": return "Too many requests wait for an answer. Wait for some to be answered.";
    case "run_request_closed": return "It was already accepted, declined or ended.";
    case "run_request_not_found": return "This request isn’t available any more.";
    case "run_request_id_unavailable": return "The request changed. Send it again.";
    case "sessionEnded": return "Sign in again to ask another computer.";
    case "updateRequired": return "Update Vix Code to ask another computer.";
    case "unknown_action": case "invalid_run_request": return `Asking another computer is unavailable. Start on ${THIS_HOST.name} instead.`;
    default: return cloudWords(error);
  }
}

/** Asks `computer` to run the shared request. `request` is kept by the caller until the server answered, so a retry is
 *  the same request. */
export async function askComputer(call: Sharing, work: string, request: string, computer: Pick<HostComputer, "user" | "device">, mode: AskedMode,
  pick: AgentPick | null = null): Promise<ComputerRequest> {
  const answer = row(await call("runRequestCreate", { request, work, host: computer.user, device: computer.device, mode,
    ...(pick ? { backend: pick.backend, ...(pick.model ? { model: pick.model } : {}) } : {}) }));
  const asked = computerRequest(answer.request);
  if (!asked || asked.id !== request.toLowerCase() || asked.work !== work.toLowerCase()) throw { reason: "invalid_answer" };
  return asked;
}
