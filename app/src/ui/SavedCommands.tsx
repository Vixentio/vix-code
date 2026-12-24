// Saved commands (terminal/savedCommands.ts): the person's own, to run in a new terminal of the project's folder.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, DIALOG, FIELD, ICON_TRIGGER_SM, SCRIM, Select, MenuItem, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { Bookmark, Pencil, Play, Plus, X } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";

import { runSavedCommand } from "../terminal/actions.ts";
import { savedCommands } from "../terminal/live.ts";
import { COMMAND_LIMITS, commandProblem, commandsFor, type SavedCommand } from "../terminal/savedCommands.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { projectOfTerminal } from "./palette/items.ts";
import { useStore } from "./useStore.ts";

const EVERY = "every";
const EMPTY = { name: "", command: "", project: EVERY };

export function SavedCommands() {
  useSyncExternalStore(savedCommands.subscribe, savedCommands.version);
  return savedCommands.open() ? <Sheet /> : null;
}

/** The + menu's rows: the few a person reaches for in the project in front, and the sheet with all of them. */
export function SavedCommandRows() {
  const [state, store] = useStore();
  useSyncExternalStore(savedCommands.subscribe, savedCommands.version);
  const here = projectOfTerminal(state);
  return <>
    {commandsFor(savedCommands.list(), here).slice(0, 6).map((one) => (
      <MenuItem key={one.id} title={one.command} onClick={() => void runSavedCommand(store, here, one)}><Play size={14} aria-hidden /><span className="truncate">{one.name}</span></MenuItem>
    ))}
    <MenuItem onClick={() => savedCommands.show(true)}><Bookmark size={14} aria-hidden />Saved commands…</MenuItem>
  </>;
}

function Sheet() {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const list = savedCommands.list();
  const here = projectOfTerminal(state);
  /** The one being changed, "new", or null. */
  const [editing, setEditing] = useState<string | null>(list.length ? null : "new");
  const [form, setForm] = useState(EMPTY);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const close = () => savedCommands.show(false);
  const nameOf = (project: string | null) => project === null ? "Every project" : state.projects.find((each) => each.id === project)?.name ?? "A project that isn’t here";

  const edit = (one: SavedCommand | null) => {
    setRemoving(null);
    setProblem(null);
    setForm(one ? { name: one.name, command: one.command, project: one.project ?? EVERY } : EMPTY);
    setEditing(one?.id ?? "new");
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const why = commandProblem(form.name, form.command);
    const project = form.project === EVERY ? null : form.project;
    if (why || !savedCommands.save({ ...(editing === "new" ? {} : { id: editing! }), name: form.name, command: form.command, project })) {
      return setProblem(why ?? `Vix Code keeps ${COMMAND_LIMITS.list} commands. Remove one first.`);
    }
    setProblem(null);
    setEditing(null);
  };
  const run = (one: SavedCommand) => { close(); void runSavedCommand(store, one.project ?? here, one); };

  const fields = (
    <form aria-label={editing === "new" ? "Save a command" : "Edit the command"} className="py-3" onSubmit={save}>
      <div className="flex gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-fg-secondary">Name
          <input autoFocus className={`${FIELD} w-full`} value={form.name} placeholder="Reset the database" maxLength={COMMAND_LIMITS.name} autoComplete="off"
            onChange={(event) => setForm({ ...form, name: event.target.value })} />
        </label>
        <div className="flex flex-col gap-1 text-xs text-fg-secondary">For
          <Select label="Which projects offer it" value={form.project} onChange={(project) => setForm({ ...form, project })} className="h-8 w-44 justify-between"
            options={[{ value: EVERY, label: "Every project" }, ...state.projects.map((project) => ({ value: project.id, label: project.name }))]} />
        </div>
      </div>
      <label className="mt-3 flex flex-col gap-1 text-xs text-fg-secondary">Command
        <input className={`${FIELD} w-full font-mono text-[12px]`} value={form.command} placeholder="npm run db:reset" spellCheck={false} autoComplete="off" autoCapitalize="off"
          onChange={(event) => setForm({ ...form, command: event.target.value })} />
      </label>
      {problem && <p role="alert" className="mt-2 text-xs text-danger">{problem}</p>}
      <div className="mt-3 flex justify-end gap-2">
        {list.length > 0 && <Button size="sm" variant="plain" onClick={() => setEditing(null)}>Cancel</Button>}
        <Button type="submit" size="sm" variant="primary" disabled={!form.name.trim() || !form.command.trim()}>Save</Button>
      </div>
    </form>
  );
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget && !editing) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="commands-title" aria-describedby="commands-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[12vh] left-1/2 max-h-[80vh] -translate-x-1/2 overflow-y-auto ${DIALOG} w-[min(560px,calc(100vw-48px))]`}>
        <h2 id="commands-title" className={SHEET_TITLE}>Saved commands</h2>
        <p id="commands-body" className={`mt-1.5 ${SHEET_TEXT}`}>
          Each runs in a new terminal in the project’s folder, exactly as it’s written here. Only you can add or run one; agents can’t.
        </p>
        {list.length > 0 && (
          <ul aria-label="Your commands" className="mt-4 border-t border-hairline">
            {list.map((one) => (
              <li key={one.id} className="flex min-h-12 items-center gap-2.5 border-b border-hairline py-1.5">
                {editing === one.id ? <div className="min-w-0 flex-1">{fields}</div> : removing === one.id ? <>
                  <span className="min-w-0 flex-1 text-xs text-fg">Remove “{one.name}”?</span>
                  <Button size="sm" variant="danger" onClick={() => { setRemoving(null); savedCommands.remove(one.id); }}>Remove</Button>
                  <Button size="sm" autoFocus onClick={() => setRemoving(null)}>Keep</Button>
                </> : <>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2"><span className="truncate text-[13px] text-fg">{one.name}</span><span className="shrink-0 text-xs text-fg-tertiary">{nameOf(one.project)}</span></span>
                    <code className="selectable block font-mono text-[11px] break-all text-fg-secondary">{one.command}</code>
                  </span>
                  <Button size="sm" disabled={!(one.project ?? here) || !state.projects.some((project) => project.id === (one.project ?? here))}
                    aria-label={`Run ${one.name}`} onClick={() => run(one)}><Play size={12} aria-hidden />Run</Button>
                  <Tooltip content="Edit"><button type="button" className={ICON_TRIGGER_SM} aria-label={`Edit ${one.name}`} onClick={() => edit(one)}><Pencil size={13} aria-hidden /></button></Tooltip>
                  <Tooltip content="Remove"><button type="button" className={ICON_TRIGGER_SM} aria-label={`Remove ${one.name}`} onClick={() => { setEditing(null); setRemoving(one.id); }}><X size={13} aria-hidden /></button></Tooltip>
                </>}
              </li>
            ))}
          </ul>
        )}
        {editing === "new" ? fields : !editing && (
          <Button size="sm" variant="plain" className="mt-2 -ml-2" onClick={() => edit(null)}><Plus size={13} aria-hidden />Save a command</Button>
        )}
        <div className={SHEET_ACTIONS}><Button onClick={close}>Close</Button></div>
      </div>
    </div>
  );
}
