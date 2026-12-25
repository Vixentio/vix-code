// A lane's model and how hard its agent works (engine `laneOptionsV1`, gaps 2.6 and 2.7), changed mid-chat from the
// composer's row, and the line a lane shows when its agent stopped on a usage limit (gap 2.14). Only what the engine
// says the lane's agent takes is offered; a change applies from the next turn, which the menu says.

import { Check, ChevronDown, Clock, CreditCard, Gauge, KeyRound, Play } from "lucide-react";
import { Button, Menu, MenuItem, PICKER_SM } from "@vixentio/ui";

import { agentName, modelsForAgent, modelSupport, type AgentInfo, type AgentKind } from "../model/agents.ts";
import {
  choiceSummary, effortLabel, fitChoice, hasOptions, resetWords, renewalFailed, signInMissing, usageLimitReset, type LaneChoice, type OptionSupport,
} from "../model/laneOptions.ts";
import type { TaskInfo } from "../model/thread.ts";
import { ModelPicker } from "./AgentPicker.tsx";
import { COMPOSER_CONTROL } from "./Composer.tsx";

/** The lane's model menu and, for an agent that takes them, its effort, thinking and fast mode. */
export function LaneChoiceControls({ kind, thread, choice, agents, change, disabled = false }: {
  kind: AgentKind;
  thread: string;
  choice: LaneChoice;
  agents: readonly AgentInfo[] | null;
  change: (choice: LaneChoice) => void;
  disabled?: boolean;
}) {
  const support = modelSupport(kind, agents, choice.model, thread);
  const models = modelsForAgent(kind, agents, thread);
  const set = (next: Partial<LaneChoice>) => {
    const chosen = { ...choice, ...next };
    change(fitChoice(chosen, modelSupport(kind, agents, chosen.model, thread)));
  };
  return (
    <span className={`flex min-w-0 items-center gap-0.5 ${disabled ? "pointer-events-none opacity-60" : ""}`}>
      <ModelPicker compact options={models} value={choice.model ?? ""} agent={kind} thread={thread} choose={(id) => set({ model: id || null })} />
      {hasOptions(support) && <OptionsMenu kind={kind} choice={choice} support={support} set={set} />}
    </span>
  );
}

/** A new request's effort, thinking and fast mode, beside its model; nothing for an agent that takes none. */
export function StartOptionsPicker({ kind, choice, agents, change }: { kind: AgentKind; choice: LaneChoice; agents: readonly AgentInfo[] | null; change: (choice: LaneChoice) => void }) {
  const support = modelSupport(kind, agents, choice.model);
  if (!hasOptions(support)) return null;
  return <OptionsMenu kind={kind} choice={choice} support={support} set={(next) => change(fitChoice({ ...choice, ...next }, support))} first />;
}

function OptionsMenu({ kind, choice, support, set, first = false }: {
  kind: AgentKind; choice: LaneChoice; support: OptionSupport; set: (next: Partial<LaneChoice>) => void;
  /** A new request's: it applies from the first turn. */
  first?: boolean;
}) {
  const summary = choiceSummary(choice);
  return (
    // In a narrow composer the gauge alone stands for the choice (the trigger's name and title say it in full).
    <Menu label={`How hard ${agentName(kind)} works: ${summary || "default effort"}`} place="above-right" width="w-56" className="min-w-0" triggerClassName={first ? COMPOSER_CONTROL : `${PICKER_SM} min-w-0`}
      trigger={<><Gauge size={12} aria-hidden className="shrink-0 text-fg-tertiary" />
        {(summary || !first) && <span className="max-w-28 min-w-0 truncate text-fg-secondary @max-[30rem]:hidden" title={summary || "Default effort"}>{summary || "Default effort"}</span>}
        <ChevronDown size={11} aria-hidden className="shrink-0 text-fg-tertiary" /></>}>
      {support.efforts.length > 0 && (
        <>
          <p className="px-2 pt-1 pb-0.5 text-xs text-fg-tertiary">Effort</p>
          <Option on={choice.effort === null} label={`${agentName(kind)}'s default`} pick={() => set({ effort: null })} />
          {support.efforts.map((word) => <Option key={word} on={choice.effort === word} label={effortLabel(word)} pick={() => set({ effort: word })} />)}
        </>
      )}
      {support.efforts.length > 0 && (support.thinking || support.fast) && <div aria-hidden className="mx-2 my-1 h-px bg-hairline" />}
      {support.thinking && <Option checkbox on={choice.thinking === true} label="Extended thinking" pick={() => set({ thinking: choice.thinking ? null : true })} />}
      {support.fast && <Option checkbox on={choice.fast === true} label="Fast mode" pick={() => set({ fast: choice.fast ? null : true })} />}
      <p className="px-2 pt-1 pb-1 text-xs leading-4 text-fg-tertiary">{first ? "Applies from the first turn." : "Applies from the next turn."}</p>
    </Menu>
  );
}

function Option({ on, label, pick, checkbox = false }: { on: boolean; label: string; pick: () => void; checkbox?: boolean }) {
  return (
    <MenuItem role={checkbox ? "menuitemcheckbox" : "menuitemradio"} aria-checked={on} onClick={pick}>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {on && <Check size={13} aria-hidden className="shrink-0 text-accent" />}
    </MenuItem>
  );
}

/** A lane that failed for want of a sign-in, or of credit with the model's provider: the way to it, and another try. */
export function SignInLine({ kind, task, open, resume }: { kind: AgentKind; task: TaskInfo | null; open: () => void; resume: () => void }) {
  if (task?.status === "failed" && task.failure?.code === "noCredit") return (
    <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
      <CreditCard size={13} aria-hidden className="shrink-0 text-warning" />
      <span className="shrink-0 text-fg-secondary">No credit left</span>
      <span className="min-w-0 flex-1 truncate text-fg-tertiary">Once there is credit, or with another model, try again.</span>
      <Button size="sm" className="shrink-0" onClick={resume}>Try again</Button>
    </div>
  );
  if (renewalFailed(task)) return (
    <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
      <KeyRound size={13} aria-hidden className="shrink-0 text-warning" />
      <span className="shrink-0 text-fg-secondary">Sign-in not renewed</span>
      <span className="min-w-0 flex-1 truncate text-fg-tertiary">Waiting tasks start after it.</span>
      <Button size="sm" variant="primary" className="shrink-0" onClick={resume}>Try again</Button>
    </div>
  );
  const missing = task?.status === "failed" ? signInMissing(task.failure) : null;
  if (!missing) return null;
  const agent = agentName(kind);
  return (
    <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
      <KeyRound size={13} aria-hidden className="shrink-0 text-warning" />
      <span className="shrink-0 text-fg-secondary">Not signed in</span>
      <span className="min-w-0 flex-1 truncate text-fg-tertiary">{missing === "agent" ? `Sign in to ${agent}, then try again.` : `${agent} has no sign-in for this model.`}</span>
      {missing === "agent" && <Button size="sm" className="shrink-0" onClick={resume}>Try again</Button>}
      <Button size="sm" variant="primary" className="shrink-0" onClick={open}>Open AI accounts</Button>
    </div>
  );
}

/** A lane stopped on its agent's usage limit: when it resets (only when the agent said), and Resume then, or now. */
export function UsageLimitLine({ kind, task, scheduled, now, resume, schedule }: {
  kind: AgentKind;
  task: TaskInfo | null;
  /** When Vix Code resumes it by itself (ms), when the person asked it to. */
  scheduled: number | null;
  now: number;
  resume: () => void;
  schedule: (at: number | null) => void;
}) {
  const reset = usageLimitReset(task);
  if (reset === undefined) return null;
  const when = reset !== null && reset > now ? resetWords(reset, now) : null;
  return (
    <div className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs">
      <Clock size={13} aria-hidden className="shrink-0 text-warning" />
      <span className="shrink-0 text-fg-secondary">Usage limit</span>
      <span className="min-w-0 flex-1 truncate text-fg-tertiary">
        {scheduled ? `Resumes by itself at ${resetWords(scheduled, now)} while Vix Code is open.`
          : when ? `${agentName(kind)} said its limit resets at ${when}.`
            : `${agentName(kind)} reached its usage limit. Its changes so far are kept.`}
      </span>
      {scheduled ? (
        <Button size="sm" className="shrink-0" onClick={() => schedule(null)}>Cancel</Button>
      ) : when && reset !== null ? (
        <>
          <Button size="sm" className="shrink-0" onClick={resume}>Resume now</Button>
          <Button size="sm" variant="primary" className="shrink-0" onClick={() => schedule(reset)}><Play size={10} fill="currentColor" aria-hidden />Resume at {when}</Button>
        </>
      ) : (
        <Button size="sm" variant="primary" className="shrink-0" onClick={resume}><Play size={10} fill="currentColor" aria-hidden />Resume</Button>
      )}
    </div>
  );
}
