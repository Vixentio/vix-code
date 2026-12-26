import { FileCode2, ListChecks, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { laneFiles, terminals as terminalCalls } from "../ipc.ts";
import type { TodoItem } from "../model/agentWork.ts";
import { mentionAt, otherOptions, parseLaneFiles, todoMention, type MentionOption, type TerminalOutput } from "../model/mentions.ts";

// The composer's `@` (model/mentions.ts): the lane's files, its terminals' last output and the agent's to-do list, in a
// list above the box. ↑ ↓ move, ↩ or Tab puts the chosen one in place of the `@word`, Esc closes it until the next `@`.

export interface MentionSource {
  /** `lane_files`' answer for the words after `@`. */
  files(query: string): Promise<unknown>;
  /** The lane's terminals with their scrollback. */
  terminals(): Promise<TerminalOutput[]>;
  todos: readonly TodoItem[] | null;
}

/** A lane's source: its copy's files and terminals through Rust, and the to-do list the thread holds. */
export function laneMentions(thread: string, todos: readonly TodoItem[] | null | undefined): MentionSource {
  return {
    files: (query) => laneFiles(thread, query),
    terminals: async () => (await terminalCalls.tabs(thread)).map((tab) => ({ id: tab.id, title: tab.title, text: tab.scrollback })),
    todos: todos ?? null,
  };
}

export interface Mention {
  open: boolean;
  options: MentionOption[];
  active: number;
  loading: boolean;
  key(event: React.KeyboardEvent<HTMLTextAreaElement>): boolean;
  caret(at: number): void;
  choose(option: MentionOption): void;
}

export function useMention(source: MentionSource | undefined, text: string,
  insert: (option: MentionOption, at: { start: number; query: string }) => void): Mention {
  const [caret, setCaret] = useState(text.length);
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [files, setFiles] = useState<{ query: string; paths: string[] } | null>(null);
  const [terminals, setTerminals] = useState<TerminalOutput[] | null>(null);
  const asked = useRef(0);
  // The source is made anew with each render of its lane; the reads use the latest one without re-running for it.
  const latest = useRef(source);
  latest.current = source;
  const has = !!source;
  const at = source ? mentionAt(text, Math.min(caret, text.length)) : null;
  const typing = !!at && closedAt !== at.start;
  const query = at?.query ?? "";

  // Files for the words typed, a moment after the last key; an answer for older words is dropped.
  useEffect(() => {
    if (!typing || !latest.current) return;
    const ask = ++asked.current;
    const timer = window.setTimeout(() => {
      latest.current?.files(query).then((answer) => {
        if (ask === asked.current) setFiles({ query, paths: parseLaneFiles(answer).files });
      }, () => { if (ask === asked.current) setFiles({ query, paths: [] }); });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [typing, query, has]);
  // The terminals once per `@`: their output doesn't need to follow each key.
  useEffect(() => {
    if (!typing || !latest.current) { setTerminals(null); return; }
    let live = true;
    latest.current.terminals().then((list) => { if (live) setTerminals(list); }, () => { if (live) setTerminals([]); });
    return () => { live = false; };
  }, [typing, at?.start, has]);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => { if (!at) setClosedAt(null); }, [at === null]);

  const options: MentionOption[] = typing && source
    ? [...otherOptions(query, terminals ?? [], source.todos), ...(files?.paths ?? []).map((path) => ({ kind: "file" as const, path }))]
    : [];
  const loading = typing && files?.query !== query;
  const open = typing && (options.length > 0 || loading);
  const index = Math.min(active, Math.max(0, options.length - 1));
  const choose = (option: MentionOption) => { if (at) insert(option, at); };
  return {
    open, options, active: index, loading, choose, caret: setCaret,
    key(event) {
      if (!open) return false;
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && options.length) {
        setActive((index + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      } else if (((event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) || event.key === "Tab") && options.length) {
        choose(options[index]!);
      } else if (event.key === "Escape") {
        setClosedAt(at!.start);
      } else return false;
      event.preventDefault();
      return true;
    },
  };
}

function OptionRow({ option }: { option: MentionOption }) {
  if (option.kind === "file") {
    const slash = option.path.lastIndexOf("/");
    return <>
      <FileCode2 size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
      <span className="min-w-0 flex-1 truncate font-mono text-xs">
        <span className="text-fg">{option.path.slice(slash + 1)}</span>
        {slash > 0 && <span className="pl-2 text-fg-tertiary">{option.path.slice(0, slash)}</span>}
      </span>
    </>;
  }
  if (option.kind === "terminal") {
    return <>
      <SquareTerminal size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
      <span className="min-w-0 flex-1 truncate text-[13px] text-fg">Output of “{option.terminal.title}”</span>
      <span className="shrink-0 text-xs text-fg-tertiary">its last lines</span>
    </>;
  }
  return <>
    <ListChecks size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
    <span className="min-w-0 flex-1 truncate text-[13px] text-fg">The agent’s to-do list</span>
    <span className="shrink-0 text-xs text-fg-tertiary" title={todoMention(option.items)}>{option.items.length} items</span>
  </>;
}

const optionKey = (option: MentionOption) => option.kind === "file" ? `f:${option.path}` : option.kind === "terminal" ? `t:${option.terminal.id}` : "todos";

export function MentionList({ mention, id }: { mention: Mention; id: string }) {
  if (!mention.open) return null;
  return (
    <div className="absolute bottom-full left-0 z-20 mb-2 w-[min(32rem,100%)] rounded-panel border border-edge bg-surface-raised p-1 shadow-raised">
      <p className="px-2 pt-1 pb-1.5 text-xs text-fg-tertiary">Add to the message: files in this agent’s copy, terminal output, the to-do list</p>
      {mention.options.length ? (
        <ul id={id} role="listbox" aria-label="Add to the message" className="max-h-64 overflow-auto">
          {mention.options.map((option, index) => (
            <li key={optionKey(option)} id={`${id}-${index}`} role="option" aria-selected={index === mention.active}
              className={`flex min-h-7 cursor-default items-center gap-2 rounded-row px-2 py-1 ${index === mention.active ? "bg-selection" : "hover:bg-hover"}`}
              onMouseDown={(event) => { event.preventDefault(); mention.choose(option); }}>
              <OptionRow option={option} />
            </li>
          ))}
        </ul>
      ) : <p className="px-2 py-1.5 text-xs text-fg-secondary" role="status">Looking for files…</p>}
      <p className="px-2 pt-1.5 pb-1 text-[11px] text-fg-tertiary">↑ ↓ to move, ↩ to add it, Esc to close</p>
    </div>
  );
}
