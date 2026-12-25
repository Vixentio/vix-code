// The agent picker (engine 1.9, `agentsV1`): the agents installed on this computer first (Claude Code first and the
// default), each with its mark, its level in a word ("Asks first" or "Sandboxed"; the panel's last lines say what each
// means) and what this computer says about it. The rest stay out of the way behind More agents, or a search by name. An agent
// that isn't installed, is too old or can't work in the chosen mode can't be chosen and says why; installing and signing in
// are steps in Settings › Agents, never something Vix Code runs. Updates are AgentUpdates.tsx.

import { useWindow } from "@vixentio/ui/window";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { closeMenu, FIELD, Menu, MenuItem, PICKER_SM, Select } from "@vixentio/ui";
import { useEffect, useState, type ReactNode } from "react";

import { useComfort } from "../comfortStore.ts";
import { LEVELS, agentLevel, agentLists, agentName, agentState, modelRows, type AgentInfo, type AgentKind, type ModelOption } from "../model/agents.ts";
import { modelLabel } from "../model/cloud.ts";
import { THIS_HOST, type ModeID } from "../model/words.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { agentPick, type AgentPick, type HostComputer } from "../model/computers.ts";
import { COMPOSER_CONTROL } from "./Composer.tsx";
import { useStore } from "./useStore.ts";

/** Asks the engine which agents this computer has when a picker shows, and again when the window comes back. */
export function useAgents(active = true): AgentInfo[] | null {
  const [state, store] = useStore();
  const win = useWindow();
  const ready = state.engine.state === "ready";
  useEffect(() => {
    if (!active || !ready) return;
    void store.refreshAgents();
    const again = () => void store.refreshAgents();
    win.addEventListener("focus", again);
    return () => win.removeEventListener("focus", again);
  }, [active, ready, store, win]);
  return state.agents;
}

/** Asks which models an agent's CLI offers when a model menu shows for it, and again when the agent, its version or its
 *  sign-in changes (never on a focus: the engine starts the CLI for it). `thread`: an existing lane's own sign-in. */
export function useAgentModels(kind: AgentKind, thread?: string): void {
  const [state, store] = useStore();
  const asks = state.engine.state === "ready" && state.engine.features?.agentModels === "available";
  const version = state.agents?.find((agent) => agent.kind === kind)?.version;
  const signIns = state.profiles?.find((item) => item.agent === kind)?.profiles.map((profile) => `${profile.id}:${profile.signedIn}`).join();
  const own = thread && state.threads[thread]?.profile;
  useEffect(() => {
    if (asks) void store.askModels(kind, thread);
  }, [asks, kind, thread, version, signIns, own, store]);
}

export function AgentPicker({ value, agents, choose, mode, compact = false, label = "Agent", place = "below-left", presets, triggerClassName, refuse, refused }: {
  value: AgentKind;
  agents: readonly AgentInfo[] | null;
  choose: (kind: AgentKind) => void;
  /** The mode the request runs in: an agent that works without asking can't be chosen in Always Ask. */
  mode?: ModeID;
  compact?: boolean;
  label?: string;
  /** Where the list opens: below its trigger unless the trigger sits at the bottom of the window. */
  place?: "below-left" | "above-left";
  /** The person's saved presets, under the agents; absent when there are none. */
  presets?: ReactNode;
  /** The trigger's own classes, where it stands in a form instead of a composer. */
  triggerClassName?: string;
  /** Why an agent can't be chosen for what the picker is for (a bot's sources), or null; and the one sentence that says so
   *  under the list when a listed agent is one of them. */
  refuse?: (kind: AgentKind) => string | null;
  refused?: string;
}) {
  const [, store] = useStore();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const total = agentLists(agents).rest.length;
  const { installed, rest } = agentLists(agents, query);
  const searching = !!query.trim();
  // The ones picked in setup come first; the others on this computer stay one heading below.
  const mine = useComfort().settings.agents;
  const first = mine ? installed.filter((kind) => mine.includes(kind) || kind === value) : installed;
  const also = installed.filter((kind) => !first.includes(kind));
  const pick = (kind: AgentKind) => { setQuery(""); setAll(false); choose(kind); };
  const row = (kind: AgentKind) => <PickerRow key={kind} kind={kind} value={value} agents={agents} mode={mode} refusal={refuse?.(kind) ?? null} toolless={!!refuse} choose={pick} />;
  const listed = [...installed, ...(all || searching ? rest : [])];
  const levels = [...new Set(listed.flatMap((kind) => agentLevel(kind, agents) ?? []))];
  const someRefused = !!refused && listed.some((kind) => refuse?.(kind));
  return (
    <Menu label={`${label}: ${agentName(value, agents)}`} panelLabel={label} width="w-80" place={place}
      panelClassName="max-h-[min(560px,70vh)] overflow-y-auto"
      triggerClassName={triggerClassName ? `${triggerClassName} cursor-pointer` : compact ? `${PICKER_SM} text-fg` : `${COMPOSER_CONTROL} font-medium text-fg`}
      trigger={<>
        {!compact && <span className="flex scale-90"><ProductMark kind={value} /></span>}
        {triggerClassName ? <span className="min-w-0 flex-1 truncate">{agentName(value, agents)}</span> : agentName(value, agents)}
        <ChevronDown size={compact ? 11 : 12} className="shrink-0 text-fg-secondary" />
      </>}>
      {total > 0 && (
        <input type="search" aria-label="Find an agent" placeholder="Find an agent" value={query} spellCheck={false} autoComplete="off"
          onChange={(event) => setQuery(event.target.value)} className={`${FIELD} mb-1 w-full text-[13px]`} />
      )}
      {installed.length > 0 && (
        <div role="group" aria-label="Installed">
          {first.length > 0 && also.length > 0 ? <p className={HEADING}>Yours</p> : total > 0 && <p className={HEADING}>Installed</p>}
          {first.map(row)}
          {first.length > 0 && also.length > 0 && <p className={HEADING}>Also installed</p>}
          {also.map(row)}
        </div>
      )}
      {total > 0 && !installed.length && !searching && <p className="px-2 py-1.5 text-xs text-fg-secondary">No agent found on {THIS_HOST.inSentence} yet.</p>}
      {searching && !installed.length && !rest.length && <p className="px-2 py-1.5 text-xs text-fg-secondary">No agent has that name. You can add one in Settings.</p>}
      {(all || searching) && rest.length > 0 && (
        <div role="group" aria-label="Not installed">
          <p className={HEADING}>Not installed</p>
          {rest.map(row)}
        </div>
      )}
      {!searching && presets && <div role="group" aria-label="Presets"><p className={HEADING}>Presets</p>{presets}</div>}
      {!searching && total > 0 && (
        <button type="button" aria-expanded={all} onMouseDown={(event) => event.preventDefault()} onClick={() => setAll(!all)}
          className="mt-1 flex min-h-7 w-full items-center gap-1.5 rounded-row px-2 text-left text-xs text-fg-secondary hover:bg-hover hover:text-fg">
          <ChevronRight aria-hidden size={12} className={all ? "-rotate-90" : "rotate-90"} />
          {all ? "Installed only" : "More agents"}{!all && <span className="text-fg-tertiary">{total}</span>}
        </button>
      )}
      {((refuse ? someRefused : levels.length > 0) || total > 0) && (
        <div className="mt-1 border-t border-hairline px-2 pt-2 pb-1 text-xs leading-4 text-fg-tertiary">
          {/* A bot's agent asks nothing and changes nothing: only why the sandboxed ones are out is said there. */}
          {!refuse && levels.map((level) => <p key={level} className="mb-1.5"><span className="text-fg-secondary">{LEVELS[level].word}.</span> {LEVELS[level].detail}</p>)}
          {someRefused && <p className="mb-1.5 text-fg-secondary">{refused}</p>}
          {total > 0 && (
            <button type="button" className="rounded-control text-fg-secondary underline-offset-2 hover:text-fg hover:underline"
              onClick={(event) => { closeMenu(event.currentTarget); store.show({ kind: "settings", section: "agents" }); }}>
              Install or add an agent in Settings
            </button>
          )}
        </div>
      )}
    </Menu>
  );
}

const HEADING = "px-2 pt-1.5 pb-0.5 text-xs text-fg-tertiary";

/** One agent in the picker: chosen only when this computer can run it in this mode; otherwise its line says why. What a
 *  level means is said once, below the list; one that isn't installed is under that heading, with its steps in Settings. */
function PickerRow({ kind, value, agents, mode, refusal, toolless, choose }: {
  kind: AgentKind; value: AgentKind; agents: readonly AgentInfo[] | null; mode?: ModeID; refusal: string | null; /** For a bot, which edits, runs and publishes nothing: what the agent can't do of those says nothing here. */ toolless: boolean; choose: (kind: AgentKind) => void;
}) {
  const info = agents?.find((agent) => agent.kind === kind);
  const state = agentState(kind, agents, mode);
  const level = agentLevel(kind, agents);
  const plain = info?.status !== "found" && info?.status !== "notOffered" && !info?.installed && !!agents || level === "sandboxed" && state.usable;
  return (
    <div>
      <MenuItem role="menuitemradio" aria-checked={value === kind} disabled={!state.usable || !!refusal} title={refusal ?? undefined} onClick={() => choose(kind)}>
        <span className="flex scale-90"><ProductMark kind={kind} /></span>
        <span className="min-w-0 flex-1 truncate">{state.name}</span>
        {level && (!toolless || level === "sandboxed") && <span className="shrink-0 text-xs text-fg-tertiary" title={LEVELS[level].detail}>{LEVELS[level].word}</span>}
        {info?.version && <code className="text-xs text-fg-tertiary">{info.version}</code>}
        {value === kind && <Check size={13} className="shrink-0 text-accent" />}
      </MenuItem>
      {state.note && !plain && !(toolless && state.tone === "limited") && (
        <p className={`px-7 pb-1 text-xs leading-4 ${state.tone === "limited" ? "text-fg-secondary" : "text-fg-tertiary"}`}>{state.note}</p>
      )}
      {state.updateHint && <p className="px-7 pb-1.5"><code className="selectable text-xs text-fg-secondary">{state.updateHint}</code></p>}
    </div>
  );
}

/** A model menu's rows as a Select takes them (what the CLI says about a model is its row's title), wide enough for the
 *  names in it, with a search field over a long one. */
export function modelSelect(options: readonly ModelOption[], value: string) {
  const rows = modelRows(options, value);
  return {
    options: rows.map(({ id, label, detail, group }) => ({
      value: id, label: detail ? <span title={detail}>{label}</span> : label, text: label === id ? label : `${label} ${id}`, ...(group ? { group } : {}),
    })),
    width: rows.some((row) => row.id.includes("/")) ? "w-88" : "w-52",
    ...(rows.length > 8 ? { find: "Find a model" } : {}),
  };
}

/** The model menu for the chosen agent: Claude's models with Auto first, or the agent's own default, then what its CLI
 *  offers. */
export function ModelPicker({ options, value, choose, agent, thread, compact = false }: {
  options: readonly ModelOption[];
  value: string;
  choose: (id: string) => void;
  agent: AgentKind;
  /** The lane it's for, when there is one. */
  thread?: string;
  compact?: boolean;
}) {
  useAgentModels(agent, thread);
  const rows = modelRows(options, value);
  const current = rows.find((option) => option.id === value) ?? rows[0];
  const only = rows.length < 2;
  // Auto routes the model; beside the permission mode (also Auto) the trigger says which Auto it is.
  const shown = current?.id !== "" ? current?.label : current.label === "Auto" ? "Auto model" : current.detail ? `Default · ${modelLabel(current.detail)}` : current.label;
  const title = `Model for ${agentName(agent)}${current?.id.includes("/") ? `: ${current.id}` : ""}`;
  return (
    only ? (
      <span className={compact ? "flex h-6 min-w-0 items-center gap-1 px-1.5" : COMPOSER_CONTROL.replace("hover:bg-hover", "")} title={`Model for ${agentName(agent)}`}>
        <span className="max-w-36 truncate text-fg-secondary">{shown}</span>
      </span>
    ) : (
      <Select label={`Model for ${agentName(agent)}`} title={title} value={current?.id ?? ""} onChange={choose}
        triggerClassName={compact ? "flex h-6 min-w-0 items-center gap-1 rounded-control px-1.5 hover:bg-hover" : `${COMPOSER_CONTROL} text-fg-secondary`}
        trigger={<><span className="max-w-48 min-w-0 truncate">{shown}</span><ChevronDown size={compact ? 11 : 12} className="shrink-0 text-fg-tertiary" /></>}
        {...modelSelect(options, value)} />
    )
  );
}

/** The agent and model a request to another computer asks for, among those its owner offers. Nothing where it offers none:
 *  its owner's choice runs. One the owner decided reads as plain words. */
export function ComputerAgent({ computer, pick, choose }: { computer: HostComputer; pick: AgentPick; choose: (pick: AgentPick) => void }) {
  const offered = computer.agents.find((each) => each.backend === pick.backend)!;
  const plain = COMPOSER_CONTROL.replace("hover:bg-hover", "");
  const face = <><span className="flex scale-90"><ProductMark kind={offered.agent} /></span>{agentName(offered.agent)}</>;
  const models = offered.models.length > 1 ? [{ value: "", label: offered.agent === "claudeCode" ? "Auto model" : "Default" }, ...offered.models.map(({ id, label }) => ({ value: id, label }))] : [];
  return (
    <>
      {computer.agents.length > 1 ? (
        <Select label={`Agent on ${computer.label}`} value={pick.backend} onChange={(backend) => choose(agentPick(computer, { backend })!)}
          options={computer.agents.map((each) => ({ value: each.backend, label: agentName(each.agent) }))} width="w-52"
          triggerClassName={`${COMPOSER_CONTROL} font-medium text-fg`} trigger={<>{face}<ChevronDown size={12} aria-hidden className="shrink-0 text-fg-secondary" /></>} />
      ) : <span className={`${plain} font-medium text-fg`} title={`${computer.person || "You"} chose this agent for requests to ${computer.label}`}>{face}</span>}
      {models.length > 0 ? (
        <Select label={`Model for ${agentName(offered.agent)}`} value={pick.model} onChange={(model) => choose({ ...pick, model })} options={models} width="w-52"
          {...(models.length > 8 ? { find: "Find a model" } : {})} triggerClassName={`${COMPOSER_CONTROL} text-fg-secondary`}
          trigger={<><span className="max-w-48 min-w-0 truncate">{models.find((model) => model.value === pick.model)?.label}</span><ChevronDown size={12} aria-hidden className="shrink-0 text-fg-tertiary" /></>} />
      ) : offered.models[0] && <span className={`${plain} text-fg-secondary`}>{offered.models[0].label}</span>}
    </>
  );
}
