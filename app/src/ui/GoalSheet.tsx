import { Button, DIALOG, FIELD, SCRIM, Select, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { ChevronDown } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { readLimit } from "../model/goalLimit.ts";
import { GOAL_LIMITS, goalRequests, removeNote, type GoalWords } from "../model/goals.ts";
import { THIS_HOST } from "../model/words.ts";
import { refusalWords } from "../model/goalShare.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { ArchivedSheet, ShareSheet } from "./GoalShare.tsx";
import { SaveTemplateForm, TemplatePicker, TemplateTasks } from "./GoalTemplates.tsx";
import { useStore } from "./useStore.ts";

/** New goal, Edit goal and Remove goal, over whatever is on screen. */
export function GoalSheet() {
  const [{ goals }] = useStore();
  const { sheet } = goals;
  if (!sheet) return null;
  if (sheet.kind === "remove" && sheet.note) return <RemoveNote key={sheet.note} id={sheet.id} note={sheet.note} />;
  if (sheet.kind === "remove") return <Remove key={sheet.id} id={sheet.id} />;
  if (sheet.kind === "share") return <ShareSheet key={sheet.id} id={sheet.id} />;
  if (sheet.kind === "archived") return <ArchivedSheet />;
  if (sheet.kind === "template") return <SaveTemplate key={sheet.id} id={sheet.id} />;
  return <Words key={sheet.kind === "edit" ? sheet.id : "new"} />;
}

export function Sheet({ title, role = "dialog", children }: { title: string; role?: "dialog" | "alertdialog"; children: ReactNode }) {
  const [, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget && role === "alertdialog") store.goals.sheet(null); }}>
      <div ref={box} role={role} aria-modal="true" aria-labelledby="goal-sheet-title"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); store.goals.sheet(null); } else trap(event); }}
        className={`absolute top-[8vh] left-1/2 max-h-[84vh] -translate-x-1/2 overflow-auto ${DIALOG}`}>
        <h2 id="goal-sheet-title" className={SHEET_TITLE}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

const LABEL = "mb-1 block text-xs text-fg-secondary";

function Words() {
  const [{ goals, projects, account }, store] = useStore();
  const { sheet, list } = goals;
  const editing = sheet?.kind === "edit" ? list.find((goal) => goal.id === sheet.id) : undefined;
  const from = sheet?.kind === "new" ? sheet : null;
  const [start] = useState(editing);
  const [words, setWords] = useState<GoalWords>(() => {
    const { name, outcome, due, project } = editing ?? from!.from;
    return { name, outcome, due, project };
  });
  const [tasks, setTasks] = useState<readonly string[]>([]);
  const [limit, setLimit] = useState({ dollars: `${editing?.limit?.dollars ?? ""}`, requests: `${editing?.limit?.requests ?? ""}` });
  const [problem, setProblem] = useState<string | null>(null);
  const edit = (change: Partial<GoalWords>) => { setWords({ ...words, ...change }); setProblem(null); };
  const save = () => {
    if (!words.name.trim()) return setProblem("Give the goal a name.");
    const read = readLimit(limit.dollars, limit.requests);
    if (typeof read === "string") return setProblem(read);
    if (editing?.share && start && (editing.name !== start.name || editing.outcome !== start.outcome || editing.due !== start.due)) {
      // A teammate changed the same words since this opened; saving would undo that.
      const words = refusalWords("stale_revision", { key: editing.id, what: { kind: "goal", name: editing.name } }, goals.team.reads[editing.id] ?? null, account?.userId ?? null);
      return setProblem(`${words} Copy your words, close this and look at theirs.`);
    }
    if (editing) { store.goals.edit(editing.id, words); store.goals.limit(editing.id, read); store.goals.sheet(null); }
    else setProblem(store.goals.create(words, from?.request, from?.plan, { tasks, limit: read }));
  };
  return (
    <Sheet title={editing ? "Edit goal" : "New goal"}>
      <form onSubmit={(event) => { event.preventDefault(); save(); }}>
        <p className={`mt-1 ${SHEET_TEXT}`}>
          {from?.request ? `“${from.request.title}” becomes its first task.${from.plan ? " Its plan goes into the notes." : ""}` : "One outcome that takes several requests."}
        </p>
        {from && !from.request && <TemplatePicker choose={(template) => { edit({ outcome: template?.outcome ?? "" }); setTasks(template?.tasks ?? []); }} />}
        <label className="mt-4 block"><span className={LABEL}>Name</span>
          <input autoFocus value={words.name} maxLength={GOAL_LIMITS.name} placeholder="Move billing to the new API" onChange={(event) => edit({ name: event.target.value })} className={`${FIELD} w-full`} /></label>
        <label className="mt-3 block"><span className={LABEL}>Outcome: what is true when it’s done</span>
          <textarea value={words.outcome} rows={4} maxLength={GOAL_LIMITS.outcome} onChange={(event) => edit({ outcome: event.target.value })}
            className="selectable block w-full resize-y rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none focus:border-control" /></label>
        <div className="mt-3 flex flex-wrap gap-3">
          <label className="block"><span className={LABEL}>Date (optional)</span>
            <input type="date" value={words.due ?? ""} onChange={(event) => edit({ due: event.target.value || null })} className={`${FIELD} w-40`} /></label>
          {projects.length > 0 && (
            <div className="min-w-0 flex-1"><span className={LABEL}>Project (optional)</span>
              <Select label="Project" value={words.project ?? ""} onChange={(project) => edit({ project: project || null })} width="w-56"
                triggerClassName={`${FIELD} flex w-full min-w-0 items-center gap-1.5 text-left`}
                trigger={<><span className="min-w-0 flex-1 truncate">{projects.find((each) => each.id === words.project)?.name ?? "Any project"}</span><ChevronDown size={12} aria-hidden /></>}
                options={[{ value: "", label: "Any project" }, ...projects.map((each) => ({ value: each.id, label: each.name }))]} /></div>
          )}
        </div>
        {!editing && <TemplateTasks tasks={tasks} edit={setTasks} />}
        <fieldset className="mt-3">
          <legend className={LABEL}>Limit (optional)</legend>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px] text-fg-secondary">
            <label className="flex items-center gap-1.5">$<input value={limit.dollars} inputMode="decimal" maxLength={10} aria-label="Most dollars its agents may report" placeholder="20"
              onChange={(event) => { setLimit({ ...limit, dollars: event.target.value }); setProblem(null); }} className={`${FIELD} w-20 tabular-nums`} />reported by agents</label>
            <label className="flex items-center gap-1.5"><input value={limit.requests} inputMode="numeric" maxLength={5} aria-label="Most requests" placeholder="10"
              onChange={(event) => { setLimit({ ...limit, requests: event.target.value }); setProblem(null); }} className={`${FIELD} w-16 tabular-nums`} />requests</label>
          </div>
          <p className="mt-1.5 text-xs text-fg-tertiary">At the limit nothing new starts from the goal until you raise it. Agents already running go on. Not every agent reports a cost.</p>
        </fieldset>
        {editing?.share && <p className="mt-3 text-xs text-fg-tertiary">The team sees the name, the outcome and the date. The project and the limit are only yours, on {THIS_HOST.inSentence}.</p>}
        {!editing && <p className="mt-3 text-xs text-fg-tertiary">It stays on {THIS_HOST.inSentence}. Teammates don’t see it.</p>}
        {problem && <p role="alert" className="mt-3 text-xs text-danger">{problem}</p>}
        <div className={SHEET_ACTIONS}>
          <Button onClick={() => store.goals.sheet(null)}>Cancel</Button>
          <Button type="submit" variant="primary">{editing ? "Save" : "Create goal"}</Button>
        </div>
      </form>
    </Sheet>
  );
}

function SaveTemplate({ id }: { id: string }) {
  const [{ goals }] = useStore();
  const goal = goals.list.find((each) => each.id === id);
  return goal ? <Sheet title="Save as template"><SaveTemplateForm goal={goal} /></Sheet> : null;
}

function RemoveNote({ id, note }: { id: string; note: string }) {
  const [{ goals }, store] = useStore();
  const goal = goals.list.find((each) => each.id === id), shared = goal?.share, found = goal?.notes.find((each) => each.id === note);
  if (!found) return null;
  return (
    <Sheet title="Delete this note?" role="alertdialog">
      <p className={`mt-2 ${SHEET_TEXT}`}>“{found.title}” goes{shared && !found.here ? " for everyone in the team" : ""}. This can’t be undone.</p>
      <div className={SHEET_ACTIONS}>
        <Button autoFocus onClick={() => store.goals.sheet(null)}>Cancel</Button>
        <Button variant="danger" onClick={() => { store.goals.change(id, (goal) => removeNote(goal, note)); store.goals.sheet(null); }}>Delete note</Button>
      </div>
    </Sheet>
  );
}

function Remove({ id }: { id: string }) {
  const [{ goals }, store] = useStore();
  const goal = goals.list.find((each) => each.id === id);
  if (!goal) return null;
  if (goal.share) {
    return (
      <Sheet title="Archive this goal for the team?" role="alertdialog">
        <p className={`mt-2 ${SHEET_TEXT}`}>“{goal.name}” leaves everyone’s list and can’t be changed. Its requests stay as they are. Anyone who can change goals can bring it back from Archived team goals.</p>
        <div className={SHEET_ACTIONS}>
          <Button autoFocus onClick={() => store.goals.sheet(null)}>Cancel</Button>
          <Button variant="danger" onClick={() => store.goals.remove(goal.id)}>Archive goal</Button>
        </div>
      </Sheet>
    );
  }
  const requests = goalRequests(goal).length;
  const written = goal.tasks.filter((task) => !task.request).length;
  const goes = [...(written ? [`${written} ${written === 1 ? "task" : "tasks"} without a request`] : []), ...(goal.notes.length ? [`${goal.notes.length} ${goal.notes.length === 1 ? "note" : "notes"}`] : [])];
  return (
    <Sheet title="Remove this goal?" role="alertdialog">
      <p className={`mt-2 ${SHEET_TEXT}`}>“{goal.name}” goes{goes.length ? `, with ${goes.join(" and ")}` : ""}. This can’t be undone.</p>
      <p className={`mt-2 ${SHEET_TEXT}`}>{requests === 0 ? "No request is removed." : requests === 1 ? "Its request stays, with its agents’ work." : `Its ${requests} requests stay, with their agents’ work.`}</p>
      <div className={SHEET_ACTIONS}>
        <Button autoFocus onClick={() => store.goals.sheet(null)}>Cancel</Button>
        <Button variant="danger" onClick={() => store.goals.remove(goal.id)}>Remove goal</Button>
      </div>
    </Sheet>
  );
}
