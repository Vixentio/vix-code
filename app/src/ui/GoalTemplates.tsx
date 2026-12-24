import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, FIELD, ICON_TRIGGER_SM, Select, SHEET_ACTIONS, SHEET_TEXT } from "@vixentio/ui";
import { ChevronDown, X } from "lucide-react";
import { useState } from "react";

import { GOAL_LIMITS, type Goal } from "../model/goals.ts";
import { BUILT_IN_TEMPLATES, type GoalTemplate } from "../model/goalTemplates.ts";
import { GrowingWords } from "./GoalTasks.tsx";
import { useStore } from "./useStore.ts";

const LABEL = "mb-1 block text-xs text-fg-secondary";

/** New goal's Start from: the built-in templates, then the person's own. Choosing one fills text to edit. */
export function TemplatePicker({ choose }: { choose: (template: GoalTemplate | null) => void }) {
  const [{ goals }, store] = useStore();
  const [chosen, setChosen] = useState("");
  const all = [...BUILT_IN_TEMPLATES, ...goals.templates];
  const template = all.find((each) => each.id === chosen);
  const mine = goals.templates.some((each) => each.id === chosen);
  const pick = (id: string) => { setChosen(id); choose(all.find((each) => each.id === id) ?? null); };
  return (
    <div className="mt-4"><span className={LABEL}>Start from</span>
      <div className="flex items-center gap-2">
        <Select label="Start from" value={template ? chosen : ""} onChange={pick} width="w-64"
          triggerClassName={`${FIELD} flex w-56 min-w-0 items-center gap-1.5 text-left`}
          trigger={<><span className="min-w-0 flex-1 truncate">{template?.name ?? "Nothing"}</span><ChevronDown size={12} aria-hidden /></>}
          options={[{ value: "", label: "Nothing" }, ...BUILT_IN_TEMPLATES.map((each) => ({ value: each.id, label: each.name })),
            ...goals.templates.map((each) => ({ value: each.id, label: each.name, group: "Yours" }))]} />
        {mine && <Button size="sm" variant="plain" title="Goals made from it stay" onClick={() => { store.goals.removeTemplate(chosen); setChosen(""); }}>Delete template</Button>}
      </div>
    </div>
  );
}

/** The tasks a template brought, each its own text to change or leave out. */
export function TemplateTasks({ tasks, edit }: { tasks: readonly string[]; edit: (tasks: readonly string[]) => void }) {
  if (!tasks.length) return null;
  return (
    <div role="group" aria-label="Its tasks" className="mt-3"><span className={LABEL}>Tasks. Change the words to fit, or take some out.</span>
      <ul className="divide-y divide-hairline rounded-control border border-hairline bg-surface-content">
        {tasks.map((task, at) => (
          <li key={at} className="flex items-start gap-1.5 py-1.5 pr-1 pl-2">
            <GrowingWords value={task} label={`Task ${at + 1}`} edit={(text) => edit(tasks.map((each, index) => (index === at ? text : each)))} keep={() => undefined} />
            <Tooltip content="Leave it out"><button type="button" aria-label={`Leave out task ${at + 1}`} className={ICON_TRIGGER_SM} onClick={() => edit(tasks.filter((_, index) => index !== at))}><X size={13} aria-hidden /></button></Tooltip>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Save as template: a name for it, and what goes in. */
export function SaveTemplateForm({ goal }: { goal: Goal }) {
  const [, store] = useStore();
  const [name, setName] = useState(goal.name);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form onSubmit={(event) => { event.preventDefault(); setProblem(store.goals.saveTemplate(goal.id, name)); }}>
      <p className={`mt-1 ${SHEET_TEXT}`}>Keeps the outcome and the words of {goal.tasks.length === 1 ? "its task" : `its ${goal.tasks.length} tasks`}. Its requests, results, notes, people, project, date and limit stay out.</p>
      <label className="mt-4 block"><span className={LABEL}>Name</span>
        <input autoFocus value={name} maxLength={GOAL_LIMITS.title} onChange={(event) => { setName(event.target.value); setProblem(null); }} className={`${FIELD} w-full`} /></label>
      {problem && <p role="alert" className="mt-3 text-xs text-danger">{problem}</p>}
      <div className={SHEET_ACTIONS}>
        <Button onClick={() => store.goals.sheet(null)}>Cancel</Button>
        <Button type="submit" variant="primary">Save template</Button>
      </div>
    </form>
  );
}
