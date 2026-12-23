import { Button, OBJECT, Select } from "@vixentio/ui";
import { ChevronDown, Folder, Play, Plus, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { agentName } from "../model/agents.ts";
import { shortAge } from "../model/localBots.ts";
import { TODO_LIMITS, type Todo } from "../model/todo.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { BOARD_COLUMNS, type BoardCards } from "./board.ts";
import { Glyph } from "./PageTable.tsx";
import type { TaskOpen, TaskRow } from "./taskRows.ts";
import { useStore } from "./useStore.ts";

const CARD_BOX = `${OBJECT} block w-full px-3 py-2.5 text-left`;

/** The board: a request sits where its own state puts it (ui/board.ts), so there is nothing to drag. To do holds the
 *  drafts written here; Start opens New request with one. */
export function BoardView({ cards, todos, project, filtered, open, showAll }: {
  cards: BoardCards;
  todos: readonly Todo[];
  /** The project the page is filtered to, by id: where a new draft goes; null: the person picks. */
  project: string | null;
  filtered: boolean;
  open: (target: TaskOpen) => void;
  showAll: () => void;
}) {
  const [{ projects }] = useStore();
  return (
    <div className="flex h-full min-w-0 gap-3 overflow-x-auto px-6 pt-4 pb-5">
      {BOARD_COLUMNS.map((column) => {
        const rows = cards.columns[column.id];
        const drafts = column.id === "todo" ? todos : [];
        const count = rows.length + drafts.length + (column.id === "done" ? cards.olderDone : 0);
        return (
          <section key={column.id} aria-label={column.label} className="flex h-full min-w-[212px] flex-1 flex-col">
            <h2 className="flex h-8 shrink-0 items-center gap-2 px-1 text-xs font-medium text-fg-secondary">
              {column.label}<span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{count}</span>
            </h2>
            <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
              {column.id === "todo" && projects.length > 0 && <NewTodo project={project} />}
              {count > 0 ? (
                <ul aria-label={column.label} className="flex flex-col gap-2">
                  {drafts.map((todo) => <li key={todo.id}><TodoCard todo={todo} showProject={!project} /></li>)}
                  {rows.map((row) => <li key={row.key}><RequestCard row={row} showProject={!project} open={open} /></li>)}
                </ul>
              ) : <p className="px-1 py-2 text-xs text-fg-tertiary">{filtered ? "Nothing here matches." : column.empty}</p>}
              {column.id === "done" && cards.olderDone > 0 && (
                <Button size="sm" variant="plain" className="mt-2" onClick={showAll}>{cards.olderDone} older in Requests</Button>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function RequestCard({ row, showProject, open }: { row: TaskRow; showProject: boolean; open: (target: TaskOpen) => void }) {
  const about = [showProject ? row.project : null, row.where, row.by].filter(Boolean).join(" · ");
  return (
    <button type="button" onClick={() => open(row.open)} className={`${CARD_BOX} transition-colors duration-150 hover:bg-hover`}>
      <span className="line-clamp-2 text-[13px] leading-[18px] text-fg wrap-anywhere" title={row.title}>{row.title}</span>
      {about && <span className="mt-1 block truncate text-xs text-fg-tertiary">{about}</span>}
      <span className="mt-2 flex min-w-0 items-center gap-1.5 text-xs text-fg-secondary">
        <Glyph tone={row.state.tone} />
        <span className="min-w-0 truncate">{row.state.word}</span>
        {row.number !== null && <span className="shrink-0 font-mono text-[11px] text-fg-tertiary">#{row.number}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-1" title={row.agents.map((kind) => agentName(kind)).join(", ") || undefined}>
          {row.agents.slice(0, 3).map((kind) => <ProductMark key={kind} kind={kind} size={12} />)}
          <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{row.updatedAt ? shortAge(row.updatedAt, Date.now()) : ""}</span>
        </span>
      </span>
    </button>
  );
}

/** A field that grows with its words, up to a third of the window. */
function Words({ value, edit, label, placeholder, focus, onKeyDown, onBlur }: {
  value: string; edit: (text: string) => void; label: string; placeholder?: string; focus?: boolean;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void; onBlur?: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight}px`;
  }, [value]);
  useEffect(() => {
    if (!focus) return;
    field.current?.focus();
    field.current?.setSelectionRange(field.current.value.length, field.current.value.length);
  }, [focus]);
  return (
    <textarea ref={field} rows={1} value={value} aria-label={label} placeholder={placeholder} maxLength={TODO_LIMITS.length}
      onChange={(event) => edit(event.target.value)} onKeyDown={onKeyDown} onBlur={onBlur}
      className="selectable block max-h-[33vh] w-full resize-none bg-transparent text-[13px] leading-[18px] text-fg outline-none placeholder:text-fg-tertiary" />
  );
}

/** Writes a draft: ↩ keeps it, ⇧↩ is a new line. */
function NewTodo({ project }: { project: string | null }) {
  const [{ projects, composerProject }, store] = useStore();
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const known = (id: string | null | undefined) => (id && projects.some((each) => each.id === id) ? id : null);
  const target = known(project) ?? known(picked) ?? known(composerProject?.id) ?? projects[0]!.id;
  const add = () => {
    if (!text.trim()) return;
    const refused = store.todo.add(target, text);
    setProblem(refused);
    if (!refused) setText("");
  };
  return (
    <div className={`${CARD_BOX} mb-2 transition-colors duration-150 focus-within:border-control`}>
      <Words value={text} edit={(next) => { setText(next); setProblem(null); }} label="Write a request for later" placeholder="Write a request for later…"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          add();
        }} />
      {text.trim() && (
        <div className="mt-2 flex min-w-0 items-center gap-1">
          {!project && projects.length > 1 && (
            <Select label="Project" size="sm" value={target} onChange={setPicked} width="w-52"
              triggerClassName="-ml-1.5 flex h-6 min-w-0 items-center gap-1 rounded-control px-1.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg"
              trigger={<><Folder size={12} aria-hidden className="shrink-0" /><span className="truncate">{projects.find((each) => each.id === target)?.name}</span><ChevronDown size={11} aria-hidden className="shrink-0" /></>}
              options={projects.map((each) => ({ value: each.id, label: each.name }))} />
          )}
          <Button size="sm" variant="quiet" className="ml-auto shrink-0" title="Keep it in To do (↩)" onClick={add}><Plus size={12} aria-hidden />Add</Button>
        </div>
      )}
      {problem && <p role="alert" className="mt-1.5 text-xs text-warning">{problem}</p>}
    </div>
  );
}

function TodoCard({ todo, showProject }: { todo: Todo; showProject: boolean }) {
  const [{ projects }, store] = useStore();
  const [words, setWords] = useState<string | null>(null);
  const project = projects.find((each) => each.id === todo.project);
  const keep = () => {
    if (words !== null) store.todo.edit(todo.id, words);
    setWords(null);
  };
  return (
    <div className={`${CARD_BOX} group focus-within:border-control`}>
      {words === null ? (
        <button type="button" title="Edit" onClick={() => setWords(todo.text)} className="block w-full text-left">
          <span className="line-clamp-4 text-[13px] leading-[18px] whitespace-pre-wrap text-fg wrap-anywhere">{todo.text}</span>
        </button>
      ) : (
        <Words value={words} edit={setWords} label="The request’s words" focus onBlur={keep}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") { event.stopPropagation(); setWords(null); }
            else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); keep(); }
          }} />
      )}
      <div className="mt-2 flex min-w-0 items-center gap-1 text-xs text-fg-tertiary">
        <span className="min-w-0 flex-1 truncate">{showProject ? project?.name ?? "Its project was removed" : "Not started"}</span>
        <button type="button" aria-label="Delete this draft" title="Delete" onClick={() => store.todo.remove(todo.id)}
          className="grid size-6 shrink-0 place-items-center rounded-control hover:bg-hover hover:text-fg"><Trash2 size={12} aria-hidden /></button>
        <Button size="sm" variant="quiet" className="shrink-0" disabled={!project} title="Open it in New request, to choose the agent and send it"
          onMouseDown={(event) => event.preventDefault()} onClick={() => { keep(); store.todo.open(todo.id); }}><Play size={10} fill="currentColor" aria-hidden />Start</Button>
      </div>
    </div>
  );
}
