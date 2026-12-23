import { History, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { promptsOf, searchPrompts, type PromptEntry } from "../model/promptHistory.ts";
import { ago } from "../model/words.ts";
import { useStore } from "./useStore.ts";

// What the person sent before in this project (model/promptHistory.ts): Up in an empty composer brings it back, and
// this list, over the box, finds one by its words. Choosing one only puts it in the box; nothing is sent.

export interface PromptHistoryControl {
  entries: readonly PromptEntry[];
  remember(text: string): void;
  /** One prompt, or (no words) all of this project's. */
  forget(text?: string): void;
}

/** A project's history for its composers; undefined where there's no project to keep it under. */
export function usePromptHistory(project: string | null | undefined): PromptHistoryControl | undefined {
  const [state, store] = useStore();
  const entries = promptsOf(state.prompts, project);
  return useMemo(() => project ? {
    entries,
    remember: (text) => store.prompts.remember(project, text),
    forget: (text) => store.prompts.forget(project, text),
  } : undefined, [entries, project, store]);
}

/** The list over the composer. `close(null)` puts nothing in the box; `"left"` says the person went somewhere else. */
export function PromptHistoryList({ history, limit, close }: {
  history: PromptHistoryControl;
  /** The box's longest message: a longer one can't go here, so it isn't listed. */
  limit: number;
  close: (text: string | null, how?: "left") => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const usable = history.entries.filter((entry) => entry.text.length <= limit);
  const found = searchPrompts(usable, query);
  const at = Math.min(active, Math.max(0, found.length - 1));
  useEffect(() => { field.current?.focus(); }, []);
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);

  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && found.length) {
      setActive((at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    } else if (event.key === "Enter" && found.length) {
      close(found[at]!.text);
    } else if (event.key === "Escape") {
      close(null);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div role="group" aria-label="Earlier messages"
      // A press inside keeps the search field's focus, so losing it means the person clicked or tabbed elsewhere.
      onMouseDown={(event) => { if (event.target !== field.current) event.preventDefault(); }}
      onBlur={(event) => { if (event.currentTarget.ownerDocument.hasFocus() && !event.currentTarget.contains(event.relatedTarget as Node | null)) close(null, "left"); }}
      className="absolute bottom-full left-0 z-20 mb-2 w-[min(36rem,100%)] rounded-panel border border-edge bg-surface-raised p-1 shadow-raised">
      <label className="flex h-8 items-center gap-2 px-2 text-fg-tertiary">
        <Search size={13} aria-hidden className="shrink-0" />
        <input ref={field} type="text" value={query} maxLength={200} aria-label="Search earlier messages" placeholder="Search what you sent in this project"
          role="combobox" aria-expanded={found.length > 0} aria-controls={id} aria-activedescendant={found.length ? `${id}-${at}` : undefined}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={key}
          className="selectable h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
      </label>
      {found.length ? (
        <ul ref={list} id={id} role="listbox" aria-label="Earlier messages" className="max-h-72 overflow-auto border-t border-hairline pt-1">
          {found.map((entry, index) => (
            <li key={entry.text} id={`${id}-${index}`} role="option" aria-selected={index === at} title={entry.text.length > 400 ? `${entry.text.slice(0, 400)}…` : entry.text}
              className={`group flex min-h-7 cursor-default items-center gap-2 rounded-row py-1 pr-1 pl-2 ${index === at ? "bg-selection" : "hover:bg-hover"}`}
              onMouseDown={(event) => { event.preventDefault(); close(entry.text); }}>
              <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{entry.text.replace(/\s+/gu, " ")}</span>
              <span className="shrink-0 text-xs text-fg-tertiary">{ago(entry.at)}</span>
              <button type="button" tabIndex={-1} aria-label="Forget this message" title="Forget this message"
                onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); history.forget(entry.text); }}
                className={`grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg ${index === at ? "" : "invisible group-hover:visible"}`}>
                <X size={12} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : <p role="status" className="border-t border-hairline px-2 py-2 text-xs text-fg-secondary">{query.trim() ? "Nothing you sent here has those words." : "Nothing sent here yet."}</p>}
      <p className="flex items-center gap-3 px-2 pt-1.5 pb-1 text-[11px] text-fg-tertiary">
        <span className="min-w-0 flex-1 truncate">↩ to put it in the box, Esc to close. Kept on this computer only.</span>
        {usable.length > 0 && <button type="button" className="shrink-0 hover:text-fg" onClick={() => { history.forget(); close(null); }}>Clear all</button>}
      </p>
    </div>
  );
}

export { History as PromptHistoryIcon };
