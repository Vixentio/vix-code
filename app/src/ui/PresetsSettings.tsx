// Settings › Agents › Agent presets: save an agent, model, effort and permission mode as a named preset, edit or
// delete presets, and see which projects use each as their default. Never defaults silently to Never ask.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, FIELD, ICON_TRIGGER, Select } from "@vixentio/ui";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";

import { comfortStore, useComfort } from "../comfortStore.ts";
import { agentName, DEFAULT_AGENT, listedAgents, modelsForAgent, modelSupport, type AgentInfo, type AgentKind } from "../model/agents.ts";
import { effortLabel } from "../model/laneOptions.ts";
import { cleanPresetName, MAX_PRESET_NAME, presetMode, presetNeedsConfirmation, presetSummary, validatePreset, type AgentPreset } from "../model/presets.ts";
import { MODES, type ModeID } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { modelSelect, useAgentModels } from "./AgentPicker.tsx";
import { SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

export function PresetsGroup({ agents }: { agents: readonly AgentInfo[] | null }) {
  const [{ projects }] = useStore();
  const { settings } = useComfort();
  const [editing, setEditing] = useState<AgentPreset | "new" | null>(null);
  const presets = settings.presets;

  const projectsUsing = (presetId: string) =>
    projects.filter((p) => settings.projectPresets[p.id] === presetId).map((p) => p.name);

  return (
    <SettingsGroup
      title="Agent presets"
      note={presets.length || undefined}
      description="An agent, model, effort and mode, picked in one step."
      more="Pick one from New request’s agent menu, or set it as a project’s default. A preset never turns on Never ask silently: choosing one that includes it still asks for confirmation."
      terms={["Agent presets", "New preset", ...presets.map((p) => p.name)]}
      action={
        <Button size="sm" disabled={editing !== null} onClick={() => setEditing("new")}>
          <Plus size={13} aria-hidden />New preset
        </Button>
      }
    >
      {editing !== null && (
        <PresetForm
          key={editing === "new" ? "new" : editing.id}
          initial={editing === "new" ? null : editing}
          agents={agents}
          onDone={() => setEditing(null)}
        />
      )}
      {presets.length > 0 ? (
        presets.map((preset) => {
          const check = validatePreset(preset, agents);
          const usedBy = projectsUsing(preset.id);
          return (
            <div key={preset.id} className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <div className="flex min-w-0 flex-1 basis-48 items-start gap-3">
                <span className="flex h-5 w-4 shrink-0 items-center justify-center">
                  <ProductMark kind={preset.agent} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <h3 className="truncate font-medium text-fg">{preset.name}</h3>
                    {usedBy.length > 0 && (
                      <span className="text-xs text-fg-tertiary">Default for {usedBy.join(", ")}</span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-fg-secondary">{presetSummary(preset, agents, false)}</p>
                  {!check.ok && check.reason !== "checking" && (
                    <p role="status" className="mt-1 text-xs text-warning">{check.message}</p>
                  )}
                </div>
              </div>
              <span className="shrink-0 rounded-full border border-edge px-2 py-0.5 text-xs text-fg-secondary" title="Permission mode">{presetMode(preset)}</span>
              <div className="flex shrink-0 items-center">
                <Tooltip content="Edit"><button type="button" className={ICON_TRIGGER} aria-label={`Edit ${preset.name}`} disabled={editing !== null} onClick={() => setEditing(preset)}>
                  <Pencil size={14} aria-hidden />
                </button></Tooltip>
                <Tooltip content="Delete"><button type="button" className={ICON_TRIGGER} aria-label={`Delete ${preset.name}`} onClick={() => comfortStore.deletePreset(preset.id)}>
                  <Trash2 size={14} aria-hidden />
                </button></Tooltip>
              </div>
            </div>
          );
        })
      ) : editing === null ? (
        <p className="px-4 py-4 text-fg-secondary">No presets yet.</p>
      ) : null}
    </SettingsGroup>
  );
}

function PresetForm({
  initial,
  agents,
  onDone,
}: {
  initial: AgentPreset | null;
  agents: readonly AgentInfo[] | null;
  onDone: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [agent, setAgent] = useState<AgentKind>(initial?.agent ?? DEFAULT_AGENT);
  const [model, setModel] = useState(initial?.model ?? "");
  const [effort, setEffort] = useState(initial?.effort ?? "");
  const [mode, setMode] = useState<ModeID>(initial?.mode ?? "auto");

  const agentOptions = listedAgents(agents).map((kind) => ({
    value: kind,
    label: agentName(kind, agents),
  }));
  useAgentModels(agent);
  const models = modelSelect(modelsForAgent(agent, agents), model);
  const efforts = modelSupport(agent, agents, model || null).efforts;
  const effortOptions = [
    { value: "", label: "Default" },
    ...efforts.map((word) => ({ value: word, label: effortLabel(word) })),
  ];
  const modeOptions = MODES.map((m) => ({ value: m.id, label: m.word }));
  const ready = Boolean(cleanPresetName(name));

  function onAgentChange(next: AgentKind) {
    setAgent(next);
    setModel("");
    setEffort("");
  }

  function onModelChange(next: string) {
    setModel(next);
    if (!modelSupport(agent, agents, next || null).efforts.includes(effort)) setEffort("");
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    comfortStore.savePreset({
      id: initial?.id,
      name,
      agent,
      model: model || null,
      effort: effort || null,
      mode,
    });
    onDone();
  }

  return (
    <form className="space-y-3 bg-surface-raised/50 px-4 py-4" onSubmit={onSubmit}
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDone(); } }}>
      <div className="flex flex-col gap-1">
        <label htmlFor="preset-name" className="text-xs font-medium text-fg">Preset name</label>
        <input
          id="preset-name"
          autoFocus
          type="text"
          maxLength={MAX_PRESET_NAME}
          placeholder="For example: Deep review, Fast Codex"
          value={name}
          onChange={(event) => setName(event.target.value)}
          className={`${FIELD} w-full`}
        />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-fg-secondary">Agent</span>
          <Select label="Preset agent" size="sm" width="w-48" className="w-full justify-between" value={agent} options={agentOptions} onChange={onAgentChange} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-fg-secondary">Model</span>
          <Select label="Preset model" size="sm" className="w-full justify-between" value={model} {...models} onChange={onModelChange} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-fg-secondary">Effort</span>
          <Select label="Preset effort" size="sm" width="w-44" className="w-full justify-between" value={effort} options={effortOptions} onChange={setEffort} />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-fg-secondary">Permission mode</span>
          <Select<ModeID> label="Preset permission mode" size="sm" width="w-48" className="w-full justify-between" value={mode} options={modeOptions} onChange={setMode} />
        </div>
      </div>
      {presetNeedsConfirmation({ mode }) && (
        <p role="status" className="text-xs text-warning">
          Choosing this preset in New request will ask for native confirmation before starting in Never ask.
        </p>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button size="sm" type="button" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!ready}>{initial ? "Save preset" : "Create preset"}</Button>
      </div>
    </form>
  );
}
