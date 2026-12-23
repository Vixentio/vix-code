// Agent choice (engine protocol 1.9, `agentsV1`): the agents a local lane can run on. Which agents exist is the
// engine's answer (`agents.list`); what the app knows about each is the table in agentRegistry.ts. Pure, apart from
// remembering the last answer so a lane's name and model menu can read it: the picker, the model menu and every
// lane's name and mark read from here. Nothing is invented: an agent the engine hasn't reported yet is "checking",
// never assumed installed, and an agent the app doesn't know gets only the capabilities the engine states.

import { CLOUD_MODELS, modelLabel } from "./cloud.ts";
import {
  agentKindOf, agentRank, CONSERVATIVE_CAPABILITIES, DEFAULT_AGENT, OFFERED_AGENTS, registryEntry, type AgentCapabilities,
} from "./agentRegistry.ts";
import { THIS_HOST, type ModeID } from "./words.ts";
import { optionSupport, supportFor, type OptionSupport } from "./laneOptions.ts";

export { agentKindOf, DEFAULT_AGENT, type AgentCapabilities } from "./agentRegistry.ts";

/** An agent's id as the engine names it (`claudeCode`, `codex`, `gemini`, or one the app hasn't heard of). */
export type AgentKind = string;

export interface ModelOption {
  /** What `thread.start` gets: "" for Auto or the agent's own default. */
  id: string;
  label: string;
  /** The CLI's own short words about it. */
  detail?: string;
  /** The CLI keeps it apart from its current ones. */
  older?: boolean;
  /** The agent's own default is this one today: what a run without a choice takes. */
  isDefault?: boolean;
  /** The effort words it takes; absent: nobody said, so the agent's all count. */
  efforts?: string[];
}

/** Where an agent stands in Vix Code on this computer (`agents.list`'s `status`): `runs`, its adapter is in the engine
 *  (it can be chosen once installed and recent enough); the others are listed so the person sees the truth about them,
 *  and are never chosen: `found` (on this computer, not run by Vix Code yet), `notInstalled`, `notOffered`. */
export type AgentStatus = "runs" | "found" | "notInstalled" | "notOffered";

const STATUSES: readonly AgentStatus[] = ["runs", "found", "notInstalled", "notOffered"];

/** What holds an agent back (`agentLevelsV1`): `asksFirst`, it asks before every step and Vix Code's guard answers or asks
 *  the person; `sandboxed`, it works without asking, inside a macOS sandbox that keeps it to its copy of the project. */
export type AgentLevel = "asksFirst" | "sandboxed";

/** The level as one short word, and what it means, said wherever the word is. */
export const LEVELS: Record<AgentLevel, { word: string; detail: string }> = {
  asksFirst: { word: "Asks first", detail: "It asks before each step. Vix Code answers or asks you, by the mode you choose." },
  sandboxed: { word: "Sandboxed", detail: "It works without asking, in a sandbox. It can change only its own copy of the project and can’t read your other files. The internet and your local network are open, so it can send whatever it reads." },
};

/** The one thing about the sandbox that is always on the page in Settings › Agents. */
export const SANDBOX_LINE = "Sandboxed agents can use the internet, so they can send what they read.";

export type SandboxFact = "copy" | "internet" | "secrets" | "programs" | "writes" | "setup" | "start";

/** What the sandbox holds back and what it doesn't, in Settings › Agents (docs/security-notes.md). */
export const SANDBOX_FACTS: readonly { id: SandboxFact; name: string; detail: string }[] = [
  { id: "copy", name: "Your files", detail: "It works without asking, but can change only its own copy of the project and can’t read your other files." },
  { id: "internet", name: "Internet and local network", detail: "Both are open, so it can send whatever it reads." },
  { id: "secrets", name: "Secrets in the copy", detail: "It can read every file in its copy that isn’t named like a secret. A password in a file with an ordinary name can be read." },
  { id: "programs", name: "Your other programs", detail: "It can see how they were started, including keys passed to them as variables. macOS has no way to block this, except for Apple’s own programs." },
  { id: "writes", name: "What it writes", detail: "Package scripts, tool settings and hooks run outside the sandbox when you run the project yourself. Look at its changes first." },
  { id: "setup", name: "Setup and checks", detail: "Setup runs in a looser sandbox before the agent starts. So do the checks and dev server of agents that ask first. That sandbox can read most of your files." },
  { id: "start", name: "Dev server", detail: "Starting it asks you when the agent changed the scripts. In Never ask it doesn’t." },
];

export interface AgentInfo {
  kind: AgentKind;
  name: string;
  /** How the engine drives it (`adapter`), when it says. */
  adapter: "cli" | "acp" | null;
  installed: boolean;
  version: string | null;
  supported: boolean;
  minimumVersion: string | null;
  capabilities: AgentCapabilities;
  /** Vixentio routes Claude models for it (Auto first). */
  claudeModels: boolean;
  /** The models the engine offers for it, besides its own default. */
  models: ModelOption[];
  /** The engine's one plain line about it. */
  note: string | null;
  /** The engine's word for where it stands; null from an engine before the word, which listed only agents it runs. */
  status: AgentStatus | null;
  /** A listed agent's install command, as text the person runs themselves; only when it isn't installed. */
  install: string | null;
  /** What holds it back; null from an engine before levels, or for an agent it doesn't run. */
  level: AgentLevel | null;
  /** What the person runs to sign in, as text; null when it has no sign-in of its own, or the engine doesn't say. */
  signIn: string | null;
  /** The person's usual sign-in counts here; otherwise only one added under AI accounts does. */
  usualSignIn: boolean;
  /** Where it comes from, when there's no install line to copy (https only). */
  website: string | null;
  /** The person added it, with this command. */
  command: string | null;
  /** What it takes besides its model (`laneOptionsV1`): effort words, thinking, fast mode. None from older engines. */
  options: OptionSupport;
  /** The engine said what it takes (`laneOptionsV1`): it can change a lane's model and options mid-chat. */
  laneOptions: boolean;
}

const version = (value: unknown): string | null =>
  typeof value === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(value.trim()) ? value.trim() : null;

/** One plain line from the engine: trimmed, no control characters, bounded. */
const line = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

const webAddress = (value: unknown): string | null => {
  const text = line(value, 200);
  return text && /^https:\/\/[^\s"'<>]+$/.test(text) ? text : null;
};

const flag = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);

/** What the agent can do: the engine's `capabilities`, else the older fields (`commands`, `vixentioTools`), else the
 *  table's values for the agents it knows, else the conservative assumption (edits only, no publish). */
function capabilitiesOf(kind: AgentKind, item: Record<string, unknown>): AgentCapabilities {
  const stated = item.capabilities && typeof item.capabilities === "object" ? item.capabilities as Record<string, unknown> : {};
  const known = registryEntry(kind)?.capabilities ?? CONSERVATIVE_CAPABILITIES;
  const shell = flag(stated.shell) ?? flag(item.commands) ?? known.shell;
  const vixentioTools = flag(stated.vixentioTools) ?? flag(item.vixentioTools) ?? known.vixentioTools;
  // Before `capabilities`, publishing through the agent was exactly having Vixentio's tools.
  const publish = flag(stated.publish) ?? flag(item.vixentioTools) ?? known.publish;
  return { edit: flag(stated.edit) ?? known.edit, shell, publish, vixentioTools };
}

const MODEL_ID = /^[\w.:/@+[\]-]{1,100}$/;

function modelsOf(raw: unknown): ModelOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const id = line((entry as { id?: unknown }).id, 100);
    if (!id || seen.has(id) || !MODEL_ID.test(id)) return [];
    seen.add(id);
    return [{ id, label: line((entry as { name?: unknown }).name, 60) ?? id }];
  }).slice(0, 40);
}

/** `agents.list`'s answer, read defensively: each agent once, the table's agents first in its order, then the rest as
 *  the engine listed them. An entry names its agent by `kind` (the id `thread.start` takes back); the newer fields
 *  (`adapter`, `capabilities`, `models`, `note`) are optional. Unreadable answers give []. */
export function parseAgents(raw: unknown): AgentInfo[] {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { agents?: unknown }).agents)
    ? (raw as { agents: unknown[] }).agents : [];
  const found = new Map<AgentKind, AgentInfo>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const kind = agentKindOf(item.kind);
    if (!kind || found.has(kind)) continue;
    const installed = item.installed === true;
    const known = registryEntry(kind);
    found.set(kind, {
      kind,
      name: known?.name ?? line(item.name, 40) ?? kind,
      adapter: item.adapter === "cli" || item.adapter === "acp" ? item.adapter : null,
      installed,
      version: installed ? version(item.version) : null,
      supported: installed && item.supported === true,
      minimumVersion: version(item.minimumVersion),
      capabilities: capabilitiesOf(kind, item),
      claudeModels: known?.models === "router" && item.claudeModels === true,
      models: modelsOf(item.models),
      note: line(item.note, 200),
      status: STATUSES.includes(item.status as AgentStatus) ? item.status as AgentStatus : null,
      install: installed ? null : line(item.install, 120),
      level: item.level === "asksFirst" || item.level === "sandboxed" ? item.level : null,
      signIn: line(item.signIn, 120),
      usualSignIn: item.usualSignIn === true,
      website: webAddress(item.website),
      command: line(item.command, 400),
      options: optionSupport(item),
      laneOptions: Array.isArray(item.efforts),
    });
  }
  const order = [...found.keys()];
  return [...found.values()].sort((a, b) => agentRank(a.kind) - agentRank(b.kind) || order.indexOf(a.kind) - order.indexOf(b.kind));
}

/** The last answer the engine gave, so names and model menus work where the list isn't passed (a lane's row). */
let reported: readonly AgentInfo[] = [];

/** Keeps the engine's latest list (the store calls this when `agents.list` answers). */
export function rememberAgents(agents: readonly AgentInfo[]): void {
  reported = agents;
}

/** What an agent's own CLI said it offers (`agents.models`, engine `agentModelsV1`). `notReported`: it has no such list,
 *  or its sign-in is a company's cloud or a gateway; the last three: it couldn't be asked, which says nothing about its
 *  models. */
export interface OfferedModels {
  state: "reported" | "notReported" | "unavailable" | "signedOut" | "notInstalled";
  models: ModelOption[];
}

const OFFERED_STATES: readonly string[] = ["reported", "notReported", "unavailable", "signedOut", "notInstalled"];

/** `agents.models`' answer, read defensively; null when it can't be read. */
export function parseOffered(raw: unknown): OfferedModels | null {
  const answer = raw && typeof raw === "object" ? raw as { state?: unknown; models?: unknown } : {};
  if (typeof answer.state !== "string" || !OFFERED_STATES.includes(answer.state)) return null;
  const seen = new Set<string>();
  const models = !Array.isArray(answer.models) ? [] : answer.models.slice(0, 200).flatMap((entry: unknown): ModelOption[] => {
    const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const id = typeof item.id === "string" && MODEL_ID.test(item.id) ? item.id : null;
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const detail = line(item.detail, 200);
    return [{
      id, label: line(item.name, 80) ?? modelLabel(id), ...(item.isDefault === true ? { isDefault: true } : {}),
      ...(detail ? { detail } : {}), ...(item.older === true ? { older: true } : {}),
      ...(Array.isArray(item.efforts) ? { efforts: item.efforts.filter((word): word is string => typeof word === "string").slice(0, 8) } : {}),
    }];
  });
  return answer.state === "reported" && !models.length ? { state: "unavailable", models } : { state: answer.state as OfferedModels["state"], models };
}

/** Whose list it is: a lane's own (its sign-in can be another one than a new lane's), else the agent's for new work. */
export const modelsKey = (kind: AgentKind, thread?: string): string => (thread ? `${kind} ${thread}` : kind);

/** The lists the engine gave, by `modelsKey`, so a menu and a start read them where they aren't passed. */
let offered: Readonly<Record<string, OfferedModels>> = {};

/** Keeps the lists (the store calls this when they change). */
export function rememberModels(lists: Readonly<Record<string, OfferedModels>>): void {
  offered = lists;
}

const reportedInfo = (kind: AgentKind, agents?: readonly AgentInfo[] | null) =>
  agents?.find((agent) => agent.kind === kind) ?? reported.find((agent) => agent.kind === kind);

/** The agent's product name: the table's, else the engine's, else its id. */
export function agentName(kind: AgentKind, agents?: readonly AgentInfo[] | null): string {
  return registryEntry(kind)?.name ?? reportedInfo(kind, agents)?.name ?? kind;
}

/** How the agent speaks in a lane (design § 3): its product, never the model. */
export function agentVoice(kind: AgentKind, agents?: readonly AgentInfo[] | null): string {
  return registryEntry(kind)?.shortName ?? reportedInfo(kind, agents)?.name ?? kind;
}

/** The agents a list shows: before the engine answers, the table's offered agents; after, those plus every agent the
 *  engine reported, in the table's order. Use `agentGroups` to show them grouped by where each stands. */
export function listedAgents(agents: readonly AgentInfo[] | null): AgentKind[] {
  const kinds = [...OFFERED_AGENTS, ...(agents ?? []).map((agent) => agent.kind).filter((kind) => !OFFERED_AGENTS.includes(kind))];
  return kinds.sort((a, b) => agentRank(a) - agentRank(b) || kinds.indexOf(a) - kinds.indexOf(b));
}

export interface AgentState {
  kind: AgentKind;
  name: string;
  /** The person can start a lane on it. */
  usable: boolean;
  /** One plain line on why it can't be chosen, or what it can't do; null when there is nothing to say. */
  note: string | null;
  /** Shown as text beside the note when the agent isn't installed. */
  installHint: string | null;
  /** Shown as text beside the note when this computer's copy is too old. */
  updateHint: string | null;
  tone: "ready" | "limited" | "unavailable" | "checking";
}

/** Where an agent stands: the engine's word, else `runs` (an engine before the word, or before it answered, listed only
 *  agents it runs). */
export function agentStatus(kind: AgentKind, agents: readonly AgentInfo[] | null): AgentStatus {
  return agents?.find((agent) => agent.kind === kind)?.status ?? "runs";
}

export interface AgentGroup {
  status: AgentStatus;
  /** The group's quiet heading. */
  title: string;
  kinds: AgentKind[];
}

const GROUP_TITLES: Record<AgentStatus, string> = {
  runs: "Runs here",
  found: `Found on ${THIS_HOST.inSentence}`,
  notInstalled: "Not installed",
  notOffered: "Not offered",
};

/** The list's agents in their groups, in this order, leaving out empty groups except "Runs here": the agents Vix Code
 *  runs that are here or that it suggests first, then the others the engine knows about (found here, not installed, not
 *  offered), each in the list's order. */
export function agentGroups(agents: readonly AgentInfo[] | null): AgentGroup[] {
  const kinds = listedAgents(agents);
  const group = (kind: AgentKind): AgentStatus => {
    const status = agentStatus(kind, agents);
    const here = !agents || OFFERED_AGENTS.includes(kind) || agents.some((agent) => agent.kind === kind && agent.installed);
    return status === "runs" && !here ? "notInstalled" : status;
  };
  return STATUSES.map((status) => ({ status, title: GROUP_TITLES[status], kinds: kinds.filter((kind) => group(kind) === status) }))
    .filter((group) => group.status === "runs" || group.kinds.length > 0);
}

/** The picker's two lists: what's installed here (the agents Vix Code runs, then the others), and all the rest. Before the
 *  engine answers, the agents Vix Code suggests stand in the first. A search looks at both, by name. */
export function agentLists(agents: readonly AgentInfo[] | null, query = ""): { installed: AgentKind[]; rest: AgentKind[] } {
  const words = query.trim().toLowerCase();
  const kinds = listedAgents(agents).filter((kind) => !words || agentName(kind, agents).toLowerCase().includes(words));
  if (!agents) return { installed: kinds, rest: [] };
  const here = (kind: AgentKind) => agents.some((agent) => agent.kind === kind && agent.installed);
  const runs = (kind: AgentKind) => agentStatus(kind, agents) === "runs";
  const installed = kinds.filter(here);
  return { installed: [...installed.filter(runs), ...installed.filter((kind) => !runs(kind))], rest: kinds.filter((kind) => !here(kind)) };
}

/** The agent's level, as the engine said it. */
export function agentLevel(kind: AgentKind, agents?: readonly AgentInfo[] | null): AgentLevel | null {
  return reportedInfo(kind, agents)?.level ?? null;
}

/** Why an agent can't run in a mode: one that works without asking has no place where every step must ask. */
export function modeProblem(kind: AgentKind, mode: ModeID | null | undefined, agents?: readonly AgentInfo[] | null): string | null {
  if (mode !== "alwaysAsk" || agentLevel(kind, agents) !== "sandboxed") return null;
  return `${agentName(kind, agents)} works without asking, so it can’t run in Always Ask. Choose Auto or Never ask for it.`;
}

/** What the picker says about one agent, in the mode the request has when the caller knows it. `agents` null: the engine hasn't answered yet. */
export function agentState(kind: AgentKind, agents: readonly AgentInfo[] | null, mode?: ModeID): AgentState {
  const name = agentName(kind, agents);
  const base = { kind, name, installHint: null, updateHint: null };
  if (!agents) return { ...base, usable: kind === DEFAULT_AGENT, note: kind === DEFAULT_AGENT ? null : `Checking ${THIS_HOST.inSentence}…`, tone: "checking" };
  const info = agents.find((agent) => agent.kind === kind);
  if (!info) {
    // An engine that answered without this agent can't run it.
    return { ...base, usable: false, note: `This engine can't run ${name}.`, tone: "unavailable" };
  }
  // An agent the engine lists but doesn't run is never chosen, whatever else its entry says; its note is the engine's.
  if (info.status === "found") return { ...base, usable: false, note: info.note ?? `Vix Code doesn't run ${name} yet.`, tone: "unavailable" };
  if (info.status === "notInstalled") {
    return { ...base, usable: false, note: info.note ?? `${name} isn't installed, and Vix Code doesn't run it yet.`, installHint: info.install, tone: "unavailable" };
  }
  if (info.status === "notOffered") return { ...base, usable: false, note: info.note ?? `Vix Code doesn't offer ${name}.`, tone: "unavailable" };
  if (!info.installed) {
    return { ...base, usable: false, note: `${name} isn't installed on ${THIS_HOST.inSentence}.`, installHint: registryEntry(kind)?.install ?? info.install, tone: "unavailable" };
  }
  if (!info.supported) {
    const note = info.version && info.minimumVersion
      ? `${name} ${info.version} is older than ${info.minimumVersion}. Update it to use it here.`
      : info.minimumVersion
        ? `Update ${name} to ${info.minimumVersion} or newer to use it here.`
        : `This version of ${name} can't run here. Update it to use it here.`;
    return { ...base, usable: false, note, updateHint: registryEntry(kind)?.update ?? null, tone: "unavailable" };
  }
  const refused = modeProblem(kind, mode, agents);
  if (refused) return { ...base, usable: false, note: refused, tone: "unavailable" };
  if (info.level === "sandboxed") {
    return { ...base, usable: true, note: `${name} works without asking, in a sandbox that keeps it to its own copy. The internet and your local network are open.`, tone: "limited" };
  }
  const { shell, publish } = info.capabilities;
  if (!shell) {
    const cannot = publish ? "no commands" : "no commands, no Publish through the agent";
    return { ...base, usable: true, note: `${name} reads and edits only: ${cannot}.`, tone: "limited" };
  }
  if (!publish) {
    return { ...base, usable: true, note: `${name} can't publish through the agent. Publish from Vix Code instead.`, tone: "limited" };
  }
  return { ...base, usable: true, note: info.note, tone: "ready" };
}

/** The one line under the composer about the chosen agent, only when it has something it can't do, or can't run in this
 *  mode. */
export function agentLimitLine(kind: AgentKind, agents: readonly AgentInfo[] | null, mode?: ModeID): string | null {
  const state = agentState(kind, agents, mode);
  return state.tone === "limited" ? state.note : modeProblem(kind, mode, agents);
}

/** Claude Code's models here until its CLI says which it offers. Not the cloud's list: the server decides that one. */
const LOCAL_CLAUDE_MODELS = ["claude-opus-5-6", "claude-fable-5-2", "claude-sonnet-5-6", ...CLOUD_MODELS];

const offeredTo = (kind: AgentKind, thread?: string) => offered[modelsKey(kind, thread)] ?? offered[kind];

/** The model menu follows the agent: Claude models with Auto first where Vixentio routes them, else the agent's own
 *  default; then what its CLI offers, the current ones first. Until the CLI has said, the ones known without it. */
export function modelsForAgent(kind: AgentKind, agents?: readonly AgentInfo[] | null, thread?: string): ModelOption[] {
  const list = offeredTo(kind, thread);
  const claude = registryEntry(kind)?.models === "router";
  const known = () => claude
    ? (list?.state === "notReported" ? CLOUD_MODELS : LOCAL_CLAUDE_MODELS).map((id): ModelOption => ({ id, label: modelLabel(id) }))
    // Signed out it runs none of them, and which it will depends on the sign-in.
    : list?.state === "signedOut" ? [] : reportedInfo(kind, agents)?.models ?? [];
  const models = list?.state === "reported" ? [...list.models.filter((model) => !model.older), ...list.models.filter((model) => model.older)] : known();
  const own = models.find((model) => model.isDefault);
  return [{ id: "", label: claude ? "Auto" : `${agentName(kind, agents)}'s default${own ? ` · ${modelLabel(own.id)}` : ""}`, ...(own ? { detail: own.id } : {}) }, ...models];
}

/** The model a start sends: one the agent's menu offers or that Vix Code always offered for it, else nothing (Auto, or the
 *  agent's default). While its CLI hasn't said what it offers, a remembered choice stays: nobody has said it's gone. */
export function startModel(kind: AgentKind, model: string | null | undefined, agents?: readonly AgentInfo[] | null): string | null {
  const id = model?.trim() ?? "";
  if (!id) return null;
  const claude = registryEntry(kind)?.models === "router";
  if (modelsForAgent(kind, agents).some((option) => option.id === id) || claude && (CLOUD_MODELS as readonly string[]).includes(id)) return id;
  const state = offeredTo(kind)?.state;
  const told = state === "reported" || state === "notReported";
  return !told && MODEL_ID.test(id) && id.startsWith("claude-") === claude ? id : null;
}

/** A model menu's rows: the older ones under their own heading, and a choice the menu doesn't have under its own name, so
 *  a lane never looks as if it ran on another model. */
export function modelRows(options: readonly ModelOption[], value: string): (ModelOption & { group?: string })[] {
  const all = !value || options.some((option) => option.id === value) ? options : [...options, { id: value, label: value.includes("/") ? value : modelLabel(value), older: options.some((option) => option.older) }];
  // An agent that runs several providers' models names each `provider/model`: they stand under their provider, which the
  // rows then don't repeat, so what differs is what shows.
  const providers = [...new Set(all.flatMap((option) => providerOf(option.id) ?? []))];
  if (providers.length) {
    return [...all.filter((option) => !providerOf(option.id)), ...providers.flatMap((provider) => all.filter((option) => providerOf(option.id) === provider).map((option) => ({
      ...option, group: PROVIDERS[provider] ?? provider, label: option.label.startsWith(`${provider}/`) ? option.label.slice(provider.length + 1) : option.label, detail: option.detail ?? option.id,
    })))];
  }
  return all.map((option) => (option.older ? { ...option, group: "Older" } : option));
}

const providerOf = (id: string): string | null => (id.indexOf("/") > 0 ? id.slice(0, id.indexOf("/")) : null);
/** The providers' own spelling of the ones people use most; any other stands as the agent writes it. */
const PROVIDERS: Readonly<Record<string, string>> = {
  anthropic: "Anthropic", openai: "OpenAI", google: "Google", deepseek: "DeepSeek", mistral: "Mistral", xai: "xAI", groq: "Groq",
  openrouter: "OpenRouter", opencode: "OpenCode", "github-copilot": "GitHub Copilot", "amazon-bedrock": "Amazon Bedrock",
};

/** What the agent takes besides its model, with only the efforts the chosen model takes. */
export function modelSupport(kind: AgentKind, agents: readonly AgentInfo[] | null | undefined, model: string | null, thread?: string): OptionSupport {
  const support = supportFor(kind, agents);
  const efforts = model ? modelsForAgent(kind, agents, thread).find((option) => option.id === model)?.efforts : undefined;
  return efforts ? { ...support, efforts: support.efforts.filter((word) => efforts.includes(word)) } : support;
}

/** The first usable agent in the list's order, keeping the current choice while it stays usable. */
export function usableChoice(current: AgentKind, agents: readonly AgentInfo[] | null): AgentKind {
  if (agentState(current, agents).usable) return current;
  return listedAgents(agents).find((kind) => agentState(kind, agents).usable) ?? DEFAULT_AGENT;
}

/** The engine's sentence for a start it refused names the agent; this is the fallback when it doesn't. */
export function agentProblem(reason: string, kind: AgentKind): string | null {
  const name = agentName(kind);
  if (reason === "agentNotInstalled") return `${name} isn't installed on ${THIS_HOST.inSentence}. Install it, then try again.`;
  if (reason === "agentNeedsUpdate") return `Update ${name}, then try again.`;
  if (reason === "agentNeverAsks") return `${name} works without asking, so it can’t run in Always Ask. Choose Auto or Never ask, then try again.`;
  if (reason === "agentUnavailable") return `${name} can't run on ${THIS_HOST.inSentence} right now.`;
  return null;
}
