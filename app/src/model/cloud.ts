// Only the signed-in Rust proxy can make these calls. Never infer a team from a folder's name.
import { isUnsafeText, parsePlanProposal, type PlanProposal, type PlanResponsibility } from "./plan.ts";
import { THIS_HOST } from "./words.ts";

export type Sharing = (action: string, body: Record<string, unknown>) => Promise<unknown>;

export const CREDIT_NAME = "Vix";
export const CAP_RANGE = { min: 200, max: 5_000, default: 200 } as const;
export const CLOUD_MODELS = [
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "claude-fable-5-1",
] as const;

export const PLAN_BACKENDS = ["claude-code", "codex", "gemini", "opencode", "hermes"] as const;
export type PlanBackend = (typeof PLAN_BACKENDS)[number];
export type ModelProvider = "anthropic" | "openai" | "google";

const BACKEND_PROVIDERS: Record<PlanBackend, ModelProvider> = {
  "claude-code": "anthropic",
  codex: "openai",
  gemini: "google",
  opencode: "anthropic",
  hermes: "anthropic",
};

const PROVIDER_DEFAULT_MODELS: Record<ModelProvider, readonly string[]> = {
  anthropic: CLOUD_MODELS,
  openai: ["gpt-6.3-astra"],
  google: ["gemini-4-neon"],
};

export function agentProvider(backend: PlanBackend): ModelProvider {
  return BACKEND_PROVIDERS[backend];
}

export function isPlanBackend(value: unknown): value is PlanBackend {
  return typeof value === "string" && (PLAN_BACKENDS as readonly string[]).includes(value);
}

const MODEL_LABELS: Record<string, string> = {
  "claude-haiku-5-5": "Haiku 5.5",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-opus-5-5": "Opus 5.5",
  "claude-fable-5-1": "Fable 5.1",
  "claude-fable-5-2": "Fable 5.2",
  "gpt-6.3-astra": "GPT-6.3 Astra",
  "gemini-4-neon": "Gemini 4 Neon",
};

/** A Claude id says its own name ("claude-opus-5-6[1m]" is "Opus 5.6 (1M)"), so one newer than this build reads well too. */
function claudeLabel(model: string): string | null {
  const [, family, major, minor, large] = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(model) ?? [];
  return family ? `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}${large ? " (1M)" : ""}` : null;
}

export function modelLabel(model: string | null | undefined): string {
  if (!model || model === "auto") return "Auto";
  return MODEL_LABELS[model] ?? claudeLabel(model) ?? (model.includes("/") ? providersLabel(model) : model);
}

const SPELLED: Readonly<Record<string, string>> = { gpt: "GPT", glm: "GLM", deepseek: "DeepSeek" };

/** "deepseek/deepseek-flash" reads "DeepSeek Flash": the last part names the model, in its own words. */
function providersLabel(model: string): string {
  const name = model.slice(model.lastIndexOf("/") + 1);
  return claudeLabel(name) ?? name.split("-").filter(Boolean).map((word) => SPELLED[word] ?? word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

export function regionLabel(region: string | null | undefined): string {
  if (!region || region === "iad1") return "US East";
  return region;
}

export interface TeamProject {
  /** Registered folders matched by Rust against a unique repository fingerprint. */
  localProjectIds?: string[];
  /** The person owns the team and has a folder of this name at another address (`team_folders.rs`). */
  moved?: { id: string; repository: string };
  share: string;
  project: string;
  name: string;
  teamTitle: string;
  role: string;
}

export interface CloudAccess {
  blocked: string | null;
  models: string[];
  modelsByProvider?: Partial<Record<ModelProvider, string[]>>;
  region: string;
  modelAccess: "credits" | "own_key";
  defaultModel: string | null;
  defaultCapMilli?: number;
  minCapMilli?: number;
  maxCapMilli?: number;
  availableMilli?: number | null;
}

export function modelsForBackend(backend: PlanBackend, access: CloudAccess | null): string[] {
  const provider = agentProvider(backend);
  const fromProvider = access?.modelsByProvider?.[provider];
  if (fromProvider?.length) return [...fromProvider];
  if (provider === "anthropic" && access?.models.length) return [...access.models];
  return [...PROVIDER_DEFAULT_MODELS[provider]];
}

export interface CloudOptions {
  model: string;
  cap: string;
  plan: boolean;
}

export interface QueuedAgentInput {
  agent: string;
  capMilli?: number;
  model?: string;
}

export interface CloudPlanQueue {
  agents: string[];
  capMilli: number | null;
  planCapMilli: number;
  started: string[];
  planRevision: number | null;
}

export type CloudPlanResponsibility = PlanResponsibility | "integrate";

/** One agent sent to `agentPlanAdd` (`event-bonus-web/src/editor/projects/agents.ts:287,413`). */
export interface PlanDraftAgentInput {
  name: string;
  responsibility: CloudPlanResponsibility;
  brief: string;
  dependsOn: string[];
  backend?: PlanBackend;
  budgetCents?: number;
}

/** One agent returned by `agentPlanAdd` (`event-bonus-web/src/editor/projects/agents.ts:289,372`). */
export interface ServerPlannedAgent {
  id: string;
  name: string;
  responsibility: CloudPlanResponsibility;
  writes: boolean;
  integration: boolean;
  dependencies: string[];
}

export interface AddedCloudPlan {
  created: boolean;
  agents: ServerPlannedAgent[];
  revision: number | null;
}

/** The starter's cloud planning run, as `cloudPlanRead` answers it (`planningRun.ts:22-49`). */
export interface CloudPlanningRun {
  run: string;
  state: string;
  result: string | null;
  summary: string;
  holdMilli: number | null;
  costMilli: number | null;
  proposal: Extract<PlanProposal, { status: "planned" }> | null;
}

export type CloudPlanningPhase =
  | { kind: "reading" }
  | { kind: "proposed" }
  | { kind: "ended"; words: string };

export interface PlanAgentCloudSettings {
  backend?: PlanBackend;
  model?: string;
  cap?: string;
}

export interface PlanCapSummary {
  agents: number;
  includesIntegration: boolean;
  eachCapMilli: number | null;
  totalCapMilli: number;
  availableMilli: number | null;
  line: string;
}

export interface RunOnOption {
  enabled: boolean;
  reason: string | null;
}

export interface RunOnState {
  local: RunOnOption;
  cloud: RunOnOption;
  /** Teammates' computers and the person's own others. */
  computers: RunOnOption;
}

type Row = Record<string, unknown>;
function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw { reason: "invalid_answer" };
  return value as Row;
}
function optionalRow(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}
function nonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const modelID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const regionID = /^[a-z0-9-]{1,16}$/;

export function teamProjects(value: unknown): TeamProject[] {
  const projects = row(value).projects;
  if (!Array.isArray(projects)) throw { reason: "invalid_answer" };
  return projects.slice(0, 500).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { share, project, name, teamTitle, role, localProjectIds, moved } = row(item);
    const { id: folder, repository } = optionalRow(moved);
    if (
      typeof share !== "string" || !uuid.test(share) ||
      typeof project !== "string" || !uuid.test(project) ||
      typeof name !== "string" || !name.trim() ||
      typeof teamTitle !== "string" || !teamTitle.trim() ||
      typeof role !== "string"
    ) return [];
    return [{
      share: share.toLowerCase(),
      project: project.toLowerCase(),
      name: name.trim().slice(0, 200),
      teamTitle: teamTitle.trim().slice(0, 200),
      ...(Array.isArray(localProjectIds) ? {
        localProjectIds: localProjectIds.filter((id): id is string => typeof id === "string" && !!id && id.length <= 64),
      } : {}),
      ...(typeof folder === "string" && uuid.test(folder) && typeof repository === "string" ? { moved: { id: folder, repository: repository.slice(0, 200) } } : {}),
      role,
    }];
  });
}

export async function readAccess(call: Sharing, link: TeamProject): Promise<CloudAccess> {
  const { share, project, role } = link;
  if (role !== "editor" && role !== "owner") {
    return { blocked: "Ask the team owner for editor access.", models: [], region: "iad1", modelAccess: "credits", defaultModel: null };
  }
  const data = row(row(await call("cloudProjectRead", { share, project })).project);
  if (
    typeof data.share !== "string" || data.share.toLowerCase() !== share.toLowerCase() ||
    typeof data.projectID !== "string" || data.projectID.toLowerCase() !== project.toLowerCase() ||
    typeof data.enabled !== "boolean" || typeof data.available !== "boolean"
  ) {
    throw { reason: "invalid_answer" };
  }
  const owner = role === "owner";
  const hasRepo = typeof data.repository === "string" && data.repository.trim().length > 0 && data.repositoryConnected === true;
  const blocked = !data.enabled
    ? (owner ? "Cloud runs are off for this project." : "Cloud runs are off for this project. Ask the team owner to turn them on.")
    : !data.available
      ? `Cloud runs are unavailable. Start on ${THIS_HOST.name} instead.`
      : data.setupRequired === true && !hasRepo
        ? (owner ? "Connect this project’s GitHub repository for cloud runs." : "Ask the team owner to connect the repository.")
        : data.setupRequired === true && !data.models && data.modelAccess === "own_key" && !data.modelKey &&
            !(Array.isArray(data.modelKeys) && data.modelKeys.length)
          ? (owner ? "Add a model provider key in team settings." : "Ask the team owner to set up model access.")
          : null;

  const projectSettings = optionalRow(data.settings);
  const defaultModel = typeof projectSettings.model === "string" && modelID.test(projectSettings.model)
    ? projectSettings.model
    : null;
  const serverModels = optionalRow(data.models);
  const parseProviderModels = (key: ModelProvider): string[] => {
    const raw = optionalRow(serverModels[key]).models;
    return Array.isArray(raw) ? raw.filter((m): m is string => typeof m === "string" && modelID.test(m)) : [];
  };
  const extraModels = parseProviderModels("anthropic");
  const models = [...new Set([
    ...extraModels,
    ...(defaultModel ? [defaultModel] : []),
    ...CLOUD_MODELS,
  ])].slice(0, 100);
  const openaiModels = parseProviderModels("openai");
  const googleModels = parseProviderModels("google");
  const modelsByProvider: Partial<Record<ModelProvider, string[]>> = {
    anthropic: models,
    ...(openaiModels.length ? { openai: [...new Set(openaiModels)].slice(0, 100) } : {}),
    ...(googleModels.length ? { google: [...new Set(googleModels)].slice(0, 100) } : {}),
  };
  const region = typeof data.region === "string" && regionID.test(data.region) ? data.region : "iad1";
  const modelAccess = data.modelAccess === "own_key" ? "own_key" : "credits";
  const credits = optionalRow(data.credits);
  const capFromServer = (value: unknown) => {
    const n = nonNegInt(value);
    return n !== null && n >= 1_000 && n <= 1_000_000_000 ? n : null;
  };
  const minCapMilli = capFromServer(data.minCapMilli) ?? capFromServer(credits.minCapMilli) ?? CAP_RANGE.min * 1000;
  const maxCapMilli = Math.max(
    minCapMilli,
    capFromServer(data.maxCapMilli) ?? capFromServer(credits.maxCapMilli) ?? CAP_RANGE.max * 1000,
  );
  const rawDefaultCap = capFromServer(data.defaultCapMilli) ?? capFromServer(credits.defaultCapMilli) ?? CAP_RANGE.default * 1000;
  const defaultCapMilli = Math.min(maxCapMilli, Math.max(minCapMilli, rawDefaultCap));
  const availableMilli = nonNegInt(data.availableMilli) ?? nonNegInt(credits.availableMilli);
  return {
    blocked,
    models,
    modelsByProvider,
    region,
    modelAccess,
    defaultModel,
    defaultCapMilli,
    minCapMilli,
    maxCapMilli,
    availableMilli,
  };
}

/** Pure Run-on availability rules for the composer. Server answers decide Cloud and the other computers (computers.ts). */
export function runOnState(input: {
  signedIn: boolean;
  localOnly: boolean;
  hasLocalProject: boolean;
  engineReady: boolean;
  engineMessage?: string | null;
  teamProjects: readonly TeamProject[];
  selectedTeamProject: TeamProject | null;
  teamError: string | null;
  checkingAccess: boolean;
  access: CloudAccess | null;
  /** The team project's other computers (`computersOption`); absent while they're read. */
  computers?: RunOnOption;
}): RunOnState {
  const local: RunOnOption = !input.hasLocalProject
    ? { enabled: false, reason: `Add a project folder to run on ${THIS_HOST.name}.` }
    : !input.engineReady
      ? { enabled: false, reason: input.engineMessage || "Engine is starting." }
      : { enabled: true, reason: null };

  let cloud: RunOnOption;
  if (!input.signedIn || input.localOnly) {
    cloud = { enabled: false, reason: "Sign in to use Cloud." };
  } else if (input.teamError) {
    cloud = { enabled: false, reason: input.teamError };
  } else if (input.teamProjects.length === 0 || !input.selectedTeamProject) {
    cloud = { enabled: false, reason: "No team project available for cloud runs." };
  } else if (input.selectedTeamProject.role !== "editor" && input.selectedTeamProject.role !== "owner") {
    cloud = { enabled: false, reason: "Ask the team owner for editor access." };
  } else if (input.checkingAccess || !input.access) {
    cloud = { enabled: false, reason: "Checking cloud runs…" };
  } else if (input.access.blocked) {
    cloud = { enabled: false, reason: input.access.blocked };
  } else {
    cloud = { enabled: true, reason: null };
  }

  return {
    local,
    cloud,
    computers: input.computers ?? { enabled: false, reason: "Checking computers…" },
  };
}

// Same narrow preflight as work/api.ts looksSecret. The server still checks every write.
export function checkOutgoing(text: string) {
  if ([
    /AKIA[0-9A-Z]{16}/, /\bsk_(live|test)_[0-9A-Za-z]{16,}/, /\bsk-ant-[A-Za-z0-9_-]{20,}/,
    /\bAIza[0-9A-Za-z_-]{35}\b/, /\bAQ\.[0-9A-Za-z_-]{20,200}/, /\bsb_secret_[0-9A-Za-z_-]{10,}/, /\bgh[pousr]_[0-9A-Za-z]{30,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}/,
    /\bxox[baprs]-[0-9A-Za-z-]{10,}/, /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}/i,
  ].some((pattern) => pattern.test(text))) throw { reason: "secret" };
}

// Bounds from CLAUDE.md, Vixentio credits. Leaving the field blank always uses the server default.
export function optionProblem(
  { cap, model }: Pick<CloudOptions, "cap" | "model">,
  bounds: { minVix?: number; maxVix?: number } = {},
) {
  const minVix = bounds.minVix ?? CAP_RANGE.min;
  const maxVix = bounds.maxVix ?? CAP_RANGE.max;
  const trimmedCap = cap.trim();
  if (trimmedCap && (!/^\d+$/.test(trimmedCap) || Number(trimmedCap) < minVix || Number(trimmedCap) > maxVix)) {
    return `Choose a cap from ${minVix.toLocaleString("en-US")} to ${maxVix.toLocaleString("en-US")} ${CREDIT_NAME} or leave it blank.`;
  }
  const trimmedModel = model.trim();
  if (trimmedModel && trimmedModel !== "auto" && !modelID.test(trimmedModel)) {
    return "Enter a model ID or leave it blank for Auto.";
  }
  return null;
}

const PLAN_RESPONSIBILITIES: readonly CloudPlanResponsibility[] = [
  "implement", "test", "review", "docs", "investigate", "integrate",
];
const READ_ONLY_RESPONSIBILITIES = new Set<string>(["review", "investigate"]);

/** Whether the server's `agentPlanAdd` will add an Integrate agent (`agents.ts:297`). */
export function planAddsIntegration(agents: readonly { responsibility: string }[]): boolean {
  const hasWriter = agents.some((a) => !READ_ONLY_RESPONSIBILITIES.has(a.responsibility) && a.responsibility !== "integrate");
  return hasWriter && !agents.some((a) => a.responsibility === "integrate");
}

function parseResponsibility(value: unknown): CloudPlanResponsibility | null {
  return typeof value === "string" && (PLAN_RESPONSIBILITIES as readonly string[]).includes(value)
    ? (value as CloudPlanResponsibility)
    : null;
}

export function parsePlannedAgent(raw: unknown): ServerPlannedAgent | null {
  const item = optionalRow(raw);
  const agentId = typeof item.id === "string" && uuid.test(item.id) ? item.id.toLowerCase() : null;
  const name = typeof item.name === "string" ? item.name.trim().slice(0, 60) : "";
  const responsibility = parseResponsibility(item.responsibility);
  if (!agentId || !name || !responsibility) return null;
  const dependencies = Array.isArray(item.dependencies)
    ? item.dependencies
        .slice(0, 8)
        .filter((d): d is string => typeof d === "string" && uuid.test(d))
        .map((d) => d.toLowerCase())
    : [];
  return {
    id: agentId,
    name,
    responsibility,
    writes: item.writes === true,
    integration: item.integration === true || responsibility === "integrate",
    dependencies,
  };
}

/**
 * Adds a plan of 2 to 8 agents in one call (`agentPlanAdd`, `agents.ts:410-422`, `execution.ts:432-443`).
 * The server checks every rule again and adds the Integrate agent when any agent writes.
 */
export async function addPlanAgents(
  call: Sharing,
  work: string,
  operation: string,
  agents: readonly PlanDraftAgentInput[],
): Promise<AddedCloudPlan> {
  if (!uuid.test(work)) throw { reason: "invalid_work" };
  if (!uuid.test(operation)) throw { reason: "invalid_operation" };
  if (agents.length < 2 || agents.length > 8) throw { reason: "invalid_agent" };
  const writers = agents.filter((a) => !READ_ONLY_RESPONSIBILITIES.has(a.responsibility) && a.responsibility !== "integrate").length;
  if (writers > 7) throw { reason: "agent_writer_limit" };
  if (planAddsIntegration(agents) && agents.length + 1 > 8) throw { reason: "agent_limit" };

  const names = agents.map((a) => a.name.trim());
  const keys = new Set<string>();
  for (let i = 0; i < agents.length; i += 1) {
    const a = agents[i]!;
    const name = names[i]!;
    if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) throw { reason: "invalid_agent" };
    if (keys.has(name.toLowerCase())) throw { reason: "agent_name_taken" };
    keys.add(name.toLowerCase());
    const brief = a.brief.trim();
    if (brief.length > 300) throw { reason: "invalid_agent" };
    checkOutgoing(name);
    if (brief) checkOutgoing(brief);
    if (isUnsafeText(name) || (brief && isUnsafeText(brief))) throw { reason: "invalid_agent" };
    if (!parseResponsibility(a.responsibility)) throw { reason: "invalid_agent" };
    if (a.backend !== undefined && !isPlanBackend(a.backend)) throw { reason: "invalid_agent" };
    if (a.dependsOn.length > 7) throw { reason: "invalid_agent" };
    if (a.dependsOn.some((dep) => dep.trim() === name || !names.includes(dep.trim()))) throw { reason: "invalid_agent" };
  }

  // Cycle check matching `agents.ts:322-331`.
  const done = new Set<string>();
  let progress = true;
  while (progress) {
    progress = false;
    for (let i = 0; i < agents.length; i += 1) {
      const name = names[i]!;
      if (!done.has(name) && agents[i]!.dependsOn.every((dep) => done.has(dep.trim()))) {
        done.add(name);
        progress = true;
      }
    }
  }
  if (done.size !== agents.length) throw { reason: "agent_plan_cycle" };

  const payloadAgents = agents.map((a, index) => {
    const brief = a.brief.trim();
    const deps = a.dependsOn.map((d) => d.trim()).filter(Boolean);
    return {
      name: names[index]!,
      responsibility: a.responsibility,
      ...(brief ? { brief } : {}),
      ...(deps.length ? { dependsOn: deps } : {}),
      ...(a.backend && a.backend !== "claude-code" ? { backend: a.backend } : {}),
      ...(typeof a.budgetCents === "number" && Number.isSafeInteger(a.budgetCents) && a.budgetCents > 0 ? { budgetCents: a.budgetCents } : {}),
    };
  });

  const answer = row(await call("agentPlanAdd", {
    operation: operation.toLowerCase(),
    work: work.toLowerCase(),
    schema: 1,
    agents: payloadAgents,
  }));
  const plan = row(answer.plan);
  if (!Array.isArray(plan.agents)) throw { reason: "invalid_answer" };
  const parsed = plan.agents.slice(0, 9).map(parsePlannedAgent).filter((a): a is ServerPlannedAgent => a !== null);
  if (parsed.length < agents.length) throw { reason: "invalid_answer" };
  const revision = typeof plan.revision === "number" && Number.isSafeInteger(plan.revision) && plan.revision >= 1
    ? plan.revision
    : null;
  return {
    created: plan.created === true,
    agents: parsed,
    revision,
  };
}

const PLANNING_ACTIVE = new Set(["starting", "running", "waiting_permission", "paused", "stopping"]);

/** Parses `cloudPlanRead.planning` (`planningRun.ts:35-49`), validating any proposal with `parsePlanProposal`. */
export function parseCloudPlanningRun(value: unknown): CloudPlanningRun | null {
  const item = optionalRow(value);
  const run = typeof item.run === "string" && uuid.test(item.run) ? item.run.toLowerCase() : null;
  if (!run) return null;
  const word = (raw: unknown) => (typeof raw === "string" && /^[a-z_]{1,32}$/.test(raw) ? raw : null);
  let proposal: CloudPlanningRun["proposal"] = null;
  if (item.proposal !== null && item.proposal !== undefined) {
    try {
      const parsed = parsePlanProposal(item.proposal);
      if (parsed.status === "planned") proposal = parsed;
    } catch {
      // A proposal that fails client validation is ignored.
    }
  }
  return {
    run,
    state: word(item.state) ?? "unknown",
    result: word(item.result),
    summary: typeof item.summary === "string" ? item.summary.trim().slice(0, 300) : "",
    holdMilli: nonNegInt(item.holdMilli),
    costMilli: nonNegInt(item.costMilli),
    proposal,
  };
}

export function cloudPlanningPhase(run: CloudPlanningRun): CloudPlanningPhase {
  if (run.proposal) return { kind: "proposed" };
  if (PLANNING_ACTIVE.has(run.state)) return { kind: "reading" };
  if (run.state === "lost") return { kind: "ended", words: "The cloud run reading the repository was lost before it proposed a plan." };
  if (run.result === "stopped" || run.result === "interrupted") return { kind: "ended", words: "Stopped before it proposed a plan." };
  return { kind: "ended", words: run.summary || "The planning run ended without a plan." };
}

/** Reads the caller's latest cloud planning run for a work (`cloudPlanRead`, `planningRun.ts:125-131`, `cloudHost.ts:763-767`). */
export async function readCloudPlan(
  call: Sharing,
  work: string,
): Promise<{ planning: CloudPlanningRun | null; model: string | null }> {
  if (!uuid.test(work)) throw { reason: "invalid_work" };
  const answer = row(await call("cloudPlanRead", { work: work.toLowerCase() }));
  const model = typeof answer.model === "string" && modelID.test(answer.model) ? answer.model : null;
  return {
    planning: answer.planning ? parseCloudPlanningRun(answer.planning) : null,
    model,
  };
}

/**
 * Computes the exact total cap for a cloud plan from server defaults and per-agent caps (never an estimate).
 * Includes the server-added Integrate agent when any agent writes and none is already `integrate`.
 */
export function planCapSummary(
  agents: readonly { slug: string; responsibility: string }[],
  agentSettings: Readonly<Record<string, PlanAgentCloudSettings>>,
  access: CloudAccess | null,
  options: { alreadyHasIntegration?: boolean } = {},
): { summary: PlanCapSummary | null; problem: string | null } {
  const minCapMilli = access?.minCapMilli ?? CAP_RANGE.min * 1000;
  const maxCapMilli = access?.maxCapMilli ?? CAP_RANGE.max * 1000;
  const defaultCapMilli = access?.defaultCapMilli ?? CAP_RANGE.default * 1000;
  const bounds = { minVix: Math.ceil(minCapMilli / 1000), maxVix: Math.floor(maxCapMilli / 1000) };
  const caps: number[] = [];

  for (const agent of agents) {
    const setting = agentSettings[agent.slug];
    const capText = setting?.cap ?? "";
    const modelText = setting?.model ?? "";
    const problem = optionProblem({ cap: capText, model: modelText }, bounds);
    if (problem) return { summary: null, problem };
    const trimmed = capText.trim();
    caps.push(trimmed ? Number(trimmed) * 1000 : defaultCapMilli);
  }

  const includesIntegration = !options.alreadyHasIntegration && planAddsIntegration(agents);
  if (includesIntegration) caps.push(defaultCapMilli);

  const count = caps.length;
  const totalCapMilli = caps.reduce((sum, value) => sum + value, 0);
  const allSame = count > 0 && caps.every((value) => value === caps[0]);
  const eachCapMilli = allSame ? caps[0]! : null;
  const availableMilli = access?.availableMilli ?? null;
  const countLabel = includesIntegration
    ? `${count} agents (including Integrate)`
    : count === 1
      ? "1 agent"
      : `${count} agents`;
  const head = eachCapMilli !== null
    ? `${countLabel}, each up to ${formatVix(eachCapMilli)}: up to ${formatVix(totalCapMilli)} for the plan`
    : `${countLabel}: up to ${formatVix(totalCapMilli)} for the plan`;
  const line = availableMilli === null ? `${head}.` : `${head}, of ${formatVix(availableMilli)} left.`;

  return {
    summary: {
      agents: count,
      includesIntegration,
      eachCapMilli,
      totalCapMilli,
      availableMilli,
      line,
    },
    problem: null,
  };
}

export async function createWork(
  call: Sharing,
  link: TeamProject,
  work: string,
  operation: string,
  instruction: string,
  plan: boolean,
  titleOverride?: string,
) {
  const brief = instruction.trim();
  if (!brief || [...brief].length > 4000) throw { reason: "invalid_work" };
  checkOutgoing(brief);
  const rawTitle = titleOverride?.trim() || brief.split("\n")[0]!;
  if (titleOverride?.trim()) checkOutgoing(rawTitle);
  const title = [...rawTitle].slice(0, 200).join("").trim();
  const { share, project } = link;
  const saved = row(row(await call("workCreate", {
    operation, work, share, project, schema: 1, title, brief, criteria: [], state: plan ? "draft" : "ready",
  })).work);
  if (
    typeof saved.id !== "string" || saved.id.toLowerCase() !== work.toLowerCase() ||
    typeof saved.share !== "string" || saved.share.toLowerCase() !== share.toLowerCase() ||
    typeof saved.project !== "string" || saved.project.toLowerCase() !== project.toLowerCase()
  ) {
    throw { reason: "invalid_answer" };
  }
}

function settings(options: Pick<CloudOptions, "cap" | "model">) {
  if (optionProblem(options)) throw { reason: "invalid_cloud" };
  const cap = options.cap.trim();
  const model = options.model.trim();
  return {
    ...(cap ? { capMilli: Number(cap) * 1000 } : {}),
    ...(model && model !== "auto" ? { model } : {}),
  };
}

/** One round for a published pull request as a cloud run (model/cloudRounds.ts). The same `operation` answers the same
 *  run, and the server refuses when the pull request isn't at `head` any more. `agent`: whose pull request it is, in a
 *  request with several agents. */
export async function startCloudRound(call: Sharing, work: string, round: { operation: string; head: string; text: string }, agent?: string) {
  const answer = await call("cloudFollowUpStart", { work, ...(agent ? { agent } : {}), operation: round.operation, schema: 1, head: round.head, guidance: round.text });
  const run = row(row(answer).run);
  if (typeof run.id !== "string" || typeof run.work !== "string" || run.work.toLowerCase() !== work.toLowerCase()) throw { reason: "invalid_answer" };
  return { ...run, id: run.id.toLowerCase() };
}

/**
 * Whether `sharing` accepts `reviewBoard: "server"` on `cloudRunStart`, so the server makes the run's review Board as its
 * starter (as it does for routines, `serverReviewBoard.ts`) and the team's review can be asked for without the web.
 * Off until that server change is deployed (not before 2027-01-08): today's server refuses the word (`invalid_cloud`).
 * Flip it here, in one place, once production answers it. Off, the start is exactly what it was. Only this fixed word is
 * ever sent: never a Board id. Plan starts (`cloudPlanStart`) and queued plan agents (`cloudAgentsQueue`, which takes a
 * Board id today) aren't covered by the server change and send none.
 */
export const SERVER_REVIEW_BOARD = false;

export async function startRun(
  call: Sharing, work: string, operation: string, options: CloudOptions, serverReviewBoard: boolean = SERVER_REVIEW_BOARD,
) {
  const base = { operation, work, schema: 1, ...settings(options) };
  const answer = options.plan
    ? await call("cloudPlanStart", base)
    : await call("cloudRunStart", {
      ...base, attempt: 1, liveInput: "safe_boundary", ...(serverReviewBoard ? { reviewBoard: "server" } : {}),
    });
  const run = row(row(answer).run);
  if (
    typeof run.work !== "string" || run.work.toLowerCase() !== work.toLowerCase() ||
    run.hostKind !== "cloud" || typeof run.id !== "string" || !uuid.test(run.id)
  ) {
    throw { reason: "invalid_answer" };
  }
  return run;
}

/** Queues a plan's agents in the cloud (`cloudAgentsQueue`, cloudHost.ts:794, projects/agents.ts:436). */
export async function queuePlanAgents(
  call: Sharing,
  work: string,
  agents: readonly (string | QueuedAgentInput)[],
  options: Pick<CloudOptions, "cap" | "model">,
  planRevision?: number | null,
): Promise<CloudPlanQueue> {
  if (!uuid.test(work) || agents.length > 8) throw { reason: "invalid_agent" };
  const formatted = agents.map((item) => {
    if (typeof item === "string") {
      if (!uuid.test(item)) throw { reason: "invalid_agent" };
      return item.toLowerCase();
    }
    if (!uuid.test(item.agent)) throw { reason: "invalid_agent" };
    const entry: QueuedAgentInput = { agent: item.agent.toLowerCase() };
    if (item.capMilli !== undefined) {
      if (!Number.isSafeInteger(item.capMilli) || item.capMilli < CAP_RANGE.min * 1000 || item.capMilli > CAP_RANGE.max * 1000) {
        throw { reason: "invalid_cloud" };
      }
      entry.capMilli = item.capMilli;
    }
    if (item.model !== undefined && item.model !== "auto") {
      if (!modelID.test(item.model)) throw { reason: "invalid_cloud" };
      entry.model = item.model;
    }
    return entry;
  });
  if (planRevision !== undefined && planRevision !== null && (!Number.isSafeInteger(planRevision) || planRevision < 1)) {
    throw { reason: "invalid_agent" };
  }
  const answer = row(await call("cloudAgentsQueue", {
    work: work.toLowerCase(),
    agents: formatted,
    ...settings(options),
    ...(typeof planRevision === "number" ? { planRevision } : {}),
  }));
  const queue = row(answer.queue);
  if (!Array.isArray(queue.agents) || !Array.isArray(answer.started)) throw { reason: "invalid_answer" };
  const parseIDs = (list: unknown[]) =>
    list.slice(0, 8).filter((item): item is string => typeof item === "string" && uuid.test(item)).map((item) => item.toLowerCase());
  const plan = optionalRow(answer.plan);
  const revision = typeof plan.revision === "number" && Number.isSafeInteger(plan.revision) && plan.revision >= 1
    ? plan.revision
    : null;
  return {
    agents: parseIDs(queue.agents),
    capMilli: nonNegInt(queue.capMilli),
    planCapMilli: nonNegInt(queue.planCapMilli) ?? 0,
    started: parseIDs(answer.started),
    planRevision: revision,
  };
}

/** Formats milli-Vix rounded up to at most one decimal place (matches credits.ts formatCredits). */
export function formatVix(milli: number): string {
  const tenths = Math.ceil(Math.max(0, milli) / 100);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  return `${whole}${fraction === 0 ? "" : `.${fraction}`} ${CREDIT_NAME}`;
}

export function cloudCost({ costMilli, capMilli }: { costMilli: number | null; capMilli: number | null }): string | null {
  if (costMilli === null) return capMilli === null ? null : `Cap ${formatVix(capMilli)}`;
  if (capMilli === null) return formatVix(costMilli);
  const cost = formatVix(costMilli).slice(0, -(CREDIT_NAME.length + 1));
  return `${cost} of ${formatVix(capMilli)}`;
}
