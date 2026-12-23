// Named agent presets: an agent, model, effort and permission mode, plus one optional default per project.
// Pure: never stores or selects Never ask silently, never loosens a stricter project mode on auto-load,
// and refuses to start when a preset's agent or model is no longer available.

import { agentName, agentState, modelsForAgent, modelSupport, startModel, type AgentInfo, type AgentKind } from "./agents.ts";
import { modelLabel } from "./cloud.ts";
import { effortLabel } from "./laneOptions.ts";
import { MODES, THIS_HOST, type ModeID } from "./words.ts";

export interface AgentPreset {
  id: string;
  name: string;
  agent: AgentKind;
  /** null means Auto / the agent's own default model. */
  model: string | null;
  /** null means the agent's own default effort. */
  effort: string | null;
  mode: ModeID;
}

export const MAX_PRESETS = 40;
export const MAX_PRESET_NAME = 48;

const AGENT_ID = /^[a-z][a-zA-Z0-9]{1,31}$/;
const EFFORT_WORD = /^[a-z]{1,16}$/;
const MODEL_ID = /^[\w.:/@+-]{1,100}$/;
const MODES_SET: ReadonlySet<string> = new Set(MODES.map((m) => m.id));

/** Strictness rank: higher asks more questions. */
export function modeStrictness(mode: ModeID): number {
  switch (mode) {
    case "alwaysAsk": return 2;
    case "auto": return 1;
    case "bypassPermissions": return 0;
  }
}

export function cleanPresetName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_PRESET_NAME);
}

/** True when choosing this preset requires the native Never ask confirmation. */
export function presetNeedsConfirmation(preset: Pick<AgentPreset, "mode">): boolean {
  return preset.mode === "bypassPermissions";
}

export type PresetValidation =
  | { ok: true }
  | { ok: false; reason: "checking" | "missingAgent" | "missingModel"; message: string };

/**
 * Checks whether a preset's agent and model exist and can run right now.
 * Never silently falls back to another agent or model.
 */
export function validatePreset(preset: AgentPreset, agents: readonly AgentInfo[] | null): PresetValidation {
  if (!agents) {
    return { ok: false, reason: "checking", message: `Checking agents on ${THIS_HOST.inSentence}…` };
  }
  const state = agentState(preset.agent, agents);
  if (!state.usable) {
    return {
      ok: false,
      reason: "missingAgent",
      message: `Preset “${preset.name}” uses ${agentName(preset.agent, agents)}, which isn’t available on ${THIS_HOST.inSentence}. Choose another preset or change the agent.`,
    };
  }
  if (preset.model) {
    if (!startModel(preset.agent, preset.model, agents)) {
      return {
        ok: false,
        reason: "missingModel",
        message: `Preset “${preset.name}” uses model ${preset.model}, which isn’t available for ${agentName(preset.agent, agents)}. Choose another preset or change the model.`,
      };
    }
  }
  return { ok: true };
}

export type PresetSelectionResult =
  | { ok: true; agent: AgentKind; model: string; effort: string | null; mode: ModeID }
  | { ok: false; reason: "checking" | "missingAgent" | "missingModel" | "needsConfirmation"; message: string };

/**
 * Applying a preset the person explicitly chose in New request.
 * If the preset is in Never ask, `confirmed` must be true (from the native confirmation dialog).
 */
export function applyPresetSelection(
  preset: AgentPreset,
  agents: readonly AgentInfo[] | null,
  confirmed: boolean,
): PresetSelectionResult {
  const valid = validatePreset(preset, agents);
  if (!valid.ok) return valid;
  if (presetNeedsConfirmation(preset) && !confirmed) {
    return {
      ok: false,
      reason: "needsConfirmation",
      message: `Confirm Never ask before using preset “${preset.name}”.`,
    };
  }
  const support = modelSupport(preset.agent, agents, preset.model);
  const effort = preset.effort && support.efforts.includes(preset.effort) ? preset.effort : null;
  return {
    ok: true,
    agent: preset.agent,
    model: preset.model ?? "",
    effort,
    mode: preset.mode,
  };
}

export type DefaultPresetResult =
  | { ok: true; agent: AgentKind; model: string; effort: string | null; mode: ModeID | null; pendingBypass: boolean }
  | { ok: false; reason: "checking" | "missingAgent" | "missingModel"; message: string };

/**
 * Auto-applying a project's default preset when New request opens or switches projects.
 * Never selects Never ask silently, and never loosens a stricter permission mode without asking.
 */
export function applyDefaultPreset(
  preset: AgentPreset,
  agents: readonly AgentInfo[] | null,
  projectDefaultMode: ModeID,
): DefaultPresetResult {
  const valid = validatePreset(preset, agents);
  if (!valid.ok) return valid;
  const support = modelSupport(preset.agent, agents, preset.model);
  const effort = preset.effort && support.efforts.includes(preset.effort) ? preset.effort : null;
  if (presetNeedsConfirmation(preset)) {
    return {
      ok: true,
      agent: preset.agent,
      model: preset.model ?? "",
      effort,
      mode: null,
      pendingBypass: true,
    };
  }
  // Never silently loosen a stricter project mode (e.g. project is Always Ask while preset is Auto).
  const mode = modeStrictness(preset.mode) >= modeStrictness(projectDefaultMode) ? preset.mode : projectDefaultMode;
  return {
    ok: true,
    agent: preset.agent,
    model: preset.model ?? "",
    effort,
    mode,
    pendingBypass: false,
  };
}

/** Short summary shown beside a preset's name ("Claude Code · Sonnet 5.5 · High · Auto"). */
/** The preset's mode, as Settings shows it apart from the rest. */
export const presetMode = (preset: Pick<AgentPreset, "mode">): string => MODES.find((m) => m.id === preset.mode)?.word ?? preset.mode;

export function presetSummary(preset: AgentPreset, agents?: readonly AgentInfo[] | null, mode = true): string {
  const modelOption = preset.model ? modelsForAgent(preset.agent, agents).find((m) => m.id === preset.model) : null;
  const modelText = preset.model ? (modelOption?.label ?? modelLabel(preset.model)) : "Auto";
  return [
    agentName(preset.agent, agents),
    modelText,
    preset.effort ? effortLabel(preset.effort) : null,
    mode ? presetMode(preset) : null,
  ].filter(Boolean).join(" · ");
}

export function parsePresets(raw: unknown): AgentPreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AgentPreset[] = [];
  for (const item of raw) {
    if (out.length >= MAX_PRESETS) break;
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? cleanPresetName(entry.name) : "";
    const agent = typeof entry.agent === "string" ? entry.agent.trim() : "";
    const mode = typeof entry.mode === "string" ? entry.mode : "";
    if (!id || id.length > 64 || seen.has(id) || !name || !AGENT_ID.test(agent) || !MODES_SET.has(mode)) continue;
    const model = typeof entry.model === "string" && MODEL_ID.test(entry.model.trim()) ? entry.model.trim() : null;
    const effort = typeof entry.effort === "string" && EFFORT_WORD.test(entry.effort.trim()) ? entry.effort.trim() : null;
    seen.add(id);
    out.push({ id, name, agent, model, effort, mode: mode as ModeID });
  }
  return out;
}

export function parseProjectPresets(raw: unknown, presets: readonly AgentPreset[]): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const known = new Set(presets.map((p) => p.id));
  const out: Record<string, string> = {};
  for (const [projectId, presetId] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof projectId === "string" && projectId.trim() && typeof presetId === "string" && known.has(presetId)) {
      out[projectId] = presetId;
    }
  }
  return out;
}
