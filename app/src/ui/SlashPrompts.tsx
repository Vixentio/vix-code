import { AlertTriangle, BookOpen, ScrollText, Terminal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { slashCommands } from "../ipc.ts";
import { registryEntry } from "../model/agentRegistry.ts";
import {
  emptyLocation,
  expandCommandBody,
  filterSlashItems,
  mergeSlashItems,
  needsArguments,
  noMatchWords,
  parseSlashBody,
  parseSlashList,
  SLASH_WORDS,
  SOURCE_LABEL,
  type SlashItem,
  type SlashItemKind,
  type SlashTarget,
} from "../model/slashCommands.ts";
import { slashAt, type TeamPrompt } from "../model/teamSetup.ts";
import { InlineMarkdown } from "./Markdown.tsx";

// The composer's `/`: project commands and skills, personal ones ("Yours", names and descriptions only until chosen),
// and the team's saved prompts ("Team"). ↑ ↓ move, ↩ or Tab inserts the chosen command's words visibly (filling in
// `$ARGUMENTS` or `{{args}}` when needed), Esc closes it. File content is always rendered as plain text, never HTML,
// and `!` shell lines are never run by Vix Code.

export interface SlashConfig {
  prompts?: readonly TeamPrompt[] | null;
  target: SlashTarget | null;
  agent: string | null;
}

export type SlashInput = readonly TeamPrompt[] | SlashConfig | null | undefined;

export function slashConfig(
  prompts: readonly TeamPrompt[] | null | undefined,
  target: SlashTarget | null,
  agent: string | null,
): SlashConfig {
  return { prompts: prompts ?? null, target, agent };
}

interface PendingArgs {
  item: SlashItem;
  body: string;
  hasShell: boolean;
  truncated: boolean;
  slash: { start: number; query: string };
}

export interface SlashNotice {
  tone: "warning" | "info";
  text: string;
}

export interface Slash {
  /** The command list is open for the `/word` at the caret. */
  open: boolean;
  matches: SlashItem[];
  totalItems: number;
  totalMatches: number;
  query: string;
  active: number;
  loading: boolean;
  readingId: string | null;
  agent: string | null;
  hasLocalTarget: boolean;
  pendingArgs: PendingArgs | null;
  notice: SlashNotice | null;
  /** Handles the list's keys; true when it took the key. */
  key(event: React.KeyboardEvent<HTMLTextAreaElement>): boolean;
  /** Where the caret is now (after typing, a click or an arrow). */
  caret(at: number): void;
  choose(item: SlashItem): void;
  submitArgs(args: string): void;
  cancelArgs(): void;
  dismissNotice(): void;
}

function normalizeInput(input: SlashInput): {
  enabled: boolean;
  legacy: boolean;
  prompts: readonly TeamPrompt[] | null;
  target: SlashTarget | null;
  agent: string | null;
} {
  if (!input) {
    return { enabled: false, legacy: true, prompts: null, target: null, agent: null };
  }
  if (Array.isArray(input)) {
    return { enabled: input.length > 0, legacy: true, prompts: input, target: null, agent: null };
  }
  const config = input as SlashConfig;
  return {
    enabled: true,
    legacy: false,
    prompts: config.prompts ?? null,
    target: config.target,
    agent: config.agent,
  };
}

function targetKey(target: SlashTarget | null, agent: string | null): string | null {
  if (!target || !agent) return null;
  return target.kind === "project" ? `project:${target.project}:${agent}` : `lane:${target.thread}:${agent}`;
}

export function useSlash(
  input: SlashInput,
  text: string,
  insert: (prompt: { body: string }, slash: { start: number; query: string; caret?: number }) => void,
): Slash {
  const { enabled, legacy, prompts, target, agent } = normalizeInput(input);
  const [caret, setCaret] = useState(text.length);
  const [active, setActive] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{ key: string; items: SlashItem[] } | null>(null);
  const [readingId, setReadingId] = useState<string | null>(null);
  const [pendingArgs, setPendingArgs] = useState<PendingArgs | null>(null);
  const [notice, setNotice] = useState<SlashNotice | null>(null);

  const listReq = useRef(0);
  const readReq = useRef(0);
  const targetRef = useRef(target);
  targetRef.current = target;
  const insertRef = useRef(insert);
  insertRef.current = insert;

  const scopeKey = targetKey(target, agent);
  const slash = enabled ? slashAt(text, Math.min(caret, text.length)) : null;
  const typing = !!slash && closedAt !== slash.start && !pendingArgs;
  const query = slash?.query ?? "";

  // Fetch project and personal commands once when `/` opens for a target+agent (not on every keystroke).
  useEffect(() => {
    if (!typing || !scopeKey || !targetRef.current || !agent) return;
    const req = ++listReq.current;
    const currentTarget = targetRef.current;
    const currentAgent = agent;
    slashCommands.list(currentTarget, currentAgent).then(
      (answer) => {
        if (req !== listReq.current) return;
        setLoaded({ key: scopeKey, items: parseSlashList(answer).items });
      },
      () => {
        if (req !== listReq.current) return;
        setLoaded({ key: scopeKey, items: [] });
      },
    );
  }, [typing, slash?.start, scopeKey, agent]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (!slash) {
      setClosedAt(null);
      setPendingArgs(null);
    }
  }, [slash === null]);
  useEffect(() => {
    if (!text) setNotice(null);
  }, [text]);

  const diskItems = scopeKey && loaded?.key === scopeKey ? loaded.items : [];
  const loading = typing && !!scopeKey && loaded?.key !== scopeKey;
  const allItems = useMemo(() => mergeSlashItems(diskItems, prompts), [diskItems, prompts]);
  const filtered = useMemo(() => filterSlashItems(allItems, query, 50), [allItems, query]);
  const open = typing && (!legacy || filtered.items.length > 0);
  const at = Math.min(active, Math.max(0, filtered.items.length - 1));

  const applyBody = (
    body: string,
    hasShell: boolean,
    truncated: boolean,
    atSlash: { start: number; query: string },
    caretOffset?: number,
  ) => {
    insertRef.current({ body }, caretOffset === undefined ? atSlash : { ...atSlash, caret: caretOffset });
    if (hasShell) {
      setNotice({ tone: "warning", text: SLASH_WORDS.shellNotice });
    } else if (truncated) {
      setNotice({ tone: "info", text: SLASH_WORDS.truncatedNotice });
    } else {
      setNotice(null);
    }
  };

  const choose = (item: SlashItem) => {
    if (!slash) return;
    if (item.source === "team" && item.body !== undefined) {
      applyBody(item.body, false, false, slash);
      return;
    }
    const req = ++readReq.current;
    const atSlash = { ...slash };
    setReadingId(item.id);
    slashCommands.read(item.id).then(
      (answer) => {
        if (req !== readReq.current) return;
        setReadingId(null);
        const read = parseSlashBody(answer);
        if (!read) {
          setNotice({ tone: "warning", text: SLASH_WORDS.readFailed });
          return;
        }
        if (needsArguments(read.body, item.argumentHint)) {
          setPendingArgs({
            item,
            body: read.body,
            hasShell: read.hasShell,
            truncated: read.truncated,
            slash: atSlash,
          });
          return;
        }
        applyBody(read.body, read.hasShell, read.truncated, atSlash);
      },
      () => {
        if (req !== readReq.current) return;
        setReadingId(null);
        setNotice({ tone: "warning", text: SLASH_WORDS.readFailed });
      },
    );
  };

  const submitArgs = (rawArgs: string) => {
    if (!pendingArgs) return;
    const expanded = expandCommandBody(pendingArgs.body, rawArgs);
    const current = pendingArgs;
    setPendingArgs(null);
    applyBody(expanded.text, current.hasShell, current.truncated, current.slash, expanded.caret);
  };

  const cancelArgs = () => {
    setPendingArgs(null);
  };

  return {
    open,
    matches: filtered.items,
    totalItems: allItems.length,
    totalMatches: filtered.totalMatches,
    query,
    active: at,
    loading,
    readingId,
    agent,
    hasLocalTarget: !!target,
    pendingArgs,
    notice,
    caret: setCaret,
    choose,
    submitArgs,
    cancelArgs,
    dismissNotice: () => setNotice(null),
    key(event) {
      if (!open) return false;
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && filtered.items.length > 0) {
        setActive((at + (event.key === "ArrowDown" ? 1 : filtered.items.length - 1)) % filtered.items.length);
      } else if (
        ((event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) || event.key === "Tab")
        && filtered.items.length > 0
      ) {
        choose(filtered.items[at]!);
      } else if (event.key === "Escape") {
        setClosedAt(slash!.start);
      } else return false;
      event.preventDefault();
      return true;
    },
  };
}

function ItemIcon({ kind }: { kind: SlashItemKind }) {
  if (kind === "prompt") return <ScrollText size={13} aria-hidden className="mt-0.5 shrink-0 text-fg-tertiary" />;
  if (kind === "skill") return <BookOpen size={13} aria-hidden className="mt-0.5 shrink-0 text-fg-tertiary" />;
  return <Terminal size={13} aria-hidden className="mt-0.5 shrink-0 text-fg-tertiary" />;
}

/** Renders an empty-state sentence with path literals styled in Geist Mono. */
function EmptyHint({ agent, hasLocalTarget }: { agent: string | null; hasLocalTarget: boolean }) {
  const loc = emptyLocation(agent, hasLocalTarget);
  if (!loc.paths.length) return <>{loc.text}</>;
  const parts: ReactNode[] = [];
  let rest = loc.text;
  let key = 0;
  while (rest) {
    let bestIndex = -1;
    let bestPath = "";
    for (const path of loc.paths) {
      const idx = rest.indexOf(path);
      if (idx >= 0 && (bestIndex < 0 || idx < bestIndex)) {
        bestIndex = idx;
        bestPath = path;
      }
    }
    if (bestIndex < 0) {
      parts.push(rest);
      break;
    }
    if (bestIndex > 0) parts.push(rest.slice(0, bestIndex));
    parts.push(<code key={key++} className="font-mono text-[11px] text-fg">{bestPath}</code>);
    rest = rest.slice(bestIndex + bestPath.length);
  }
  return <>{parts}</>;
}

function ArgumentsBar({ slash }: { slash: Slash }) {
  const pending = slash.pendingArgs!;
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [pending.item.id]);

  return (
    <div className="absolute bottom-full left-0 z-20 mb-2 w-[min(32rem,100%)] rounded-panel border border-edge bg-surface-raised p-2.5 shadow-raised">
      <div className="mb-2 flex items-baseline gap-2">
        <span className="truncate font-mono text-[13px] text-fg">/{pending.item.name}</span>
        {pending.item.argumentHint && (
          <span className="truncate font-mono text-[11px] text-fg-tertiary">{pending.item.argumentHint}</span>
        )}
        <span className="ml-auto shrink-0 text-[11px] text-fg-tertiary">{SOURCE_LABEL[pending.item.source]}</span>
      </div>
      {pending.hasShell && (
        <p role="status" className="mb-2 flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle size={13} aria-hidden className="mt-0.5 shrink-0" />
          <span>{SLASH_WORDS.shellNotice}</span>
        </p>
      )}
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          type="text"
          value={value}
          aria-label={`Arguments for /${pending.item.name}`}
          placeholder={pending.item.argumentHint ?? SLASH_WORDS.argsPlaceholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              slash.submitArgs(value);
            } else if (event.key === "Escape") {
              event.preventDefault();
              slash.cancelArgs();
            }
          }}
          className="min-w-0 flex-1 rounded-control border border-edge bg-surface-content px-2.5 py-1.5 text-[13px] text-fg outline-none placeholder:text-fg-tertiary focus:border-control"
        />
        <button
          type="button"
          onClick={() => slash.submitArgs(value)}
          className="h-8 shrink-0 rounded-control bg-fg px-3 text-xs text-surface-content transition-opacity hover:opacity-90">
          Insert
        </button>
      </div>
      <p className="mt-1.5 text-[11px] text-fg-tertiary">{SLASH_WORDS.argsFooter}</p>
    </div>
  );
}

export function SlashList({ slash, id }: { slash: Slash; id: string }) {
  const activeRef = useRef<HTMLLIElement>(null);

  useEffect(() => {
    if (slash.open) {
      activeRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [slash.open, slash.active]);

  const agentName = slash.agent ? registryEntry(slash.agent)?.name ?? slash.agent : null;
  const heading = slash.hasLocalTarget
    ? (agentName ? `${SLASH_WORDS.heading} · ${agentName}` : SLASH_WORDS.heading)
    : SLASH_WORDS.teamOnlyHeading;

  if (slash.pendingArgs) {
    return <ArgumentsBar slash={slash} />;
  }

  if (!slash.open) {
    if (!slash.notice) return null;
    return (
      <div role="status" className="mb-2 flex items-start gap-2 rounded-row border border-hairline bg-surface-raised px-3 py-2 text-xs">
        <AlertTriangle size={13} aria-hidden className={`mt-0.5 shrink-0 ${slash.notice.tone === "warning" ? "text-warning" : "text-fg-tertiary"}`} />
        <span className={`min-w-0 flex-1 ${slash.notice.tone === "warning" ? "text-warning" : "text-fg-secondary"}`}>{slash.notice.text}</span>
        <button type="button" aria-label="Dismiss notice" onClick={slash.dismissNotice}
          className="grid size-5 shrink-0 place-items-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg">
          <X size={12} aria-hidden />
        </button>
      </div>
    );
  }

  return (
    <div className="absolute bottom-full left-0 z-20 mb-2 w-[min(32rem,100%)] rounded-panel border border-edge bg-surface-raised p-1 shadow-raised">
      <div className="flex items-center justify-between gap-2 px-2 pt-1 pb-1.5 text-xs text-fg-tertiary">
        <p className="truncate">{heading}</p>
        {slash.totalMatches > slash.matches.length && (
          <span className="shrink-0 text-[11px]">Showing {slash.matches.length} of {slash.totalMatches}</span>
        )}
      </div>

      {slash.loading ? (
        <p role="status" className="px-2 py-2 text-xs text-fg-secondary">{SLASH_WORDS.loading}</p>
      ) : slash.matches.length > 0 ? (
        <ul id={id} role="listbox" aria-label={heading} className="max-h-72 overflow-auto">
          {slash.matches.map((item, index) => {
            const selected = index === slash.active;
            const reading = slash.readingId === item.id;
            return (
              <li
                key={item.id}
                ref={selected ? activeRef : undefined}
                id={`${id}-${index}`}
                role="option"
                aria-selected={selected}
                aria-busy={reading || undefined}
                className={`flex cursor-default items-start gap-2 rounded-row px-2 py-1.5 ${selected ? "bg-selection" : "hover:bg-hover"}`}
                onMouseDown={(event) => { event.preventDefault(); slash.choose(item); }}>
                <ItemIcon kind={item.kind} />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className={`truncate text-[13px] text-fg ${item.source === "team" ? "" : "font-mono"}`}>
                      {item.source === "team" ? item.name : `/${item.name}`}
                    </span>
                    {item.argumentHint && (
                      <span className="truncate font-mono text-[11px] text-fg-tertiary">{item.argumentHint}</span>
                    )}
                    <span className="ml-auto shrink-0 text-[11px] text-fg-tertiary">{SOURCE_LABEL[item.source]}</span>
                  </span>
                  {item.description && (
                    <span className="block truncate text-xs text-fg-secondary">
                      {item.source === "team" ? <InlineMarkdown text={item.description} compact /> : item.description}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : slash.totalItems > 0 && slash.query ? (
        <div role="status" className="px-2 py-2 text-xs text-fg-secondary">
          <p>{noMatchWords(slash.query)}</p>
          <p className="mt-0.5 text-[11px] text-fg-tertiary">{SLASH_WORDS.emptyHint}</p>
        </div>
      ) : (
        <div role="status" className="px-2 py-2 text-xs text-fg-secondary">
          <p className="text-[13px] text-fg">{SLASH_WORDS.emptyTitle}</p>
          <p className="mt-1 leading-relaxed text-fg-secondary">
            <EmptyHint agent={slash.agent} hasLocalTarget={slash.hasLocalTarget} />
          </p>
        </div>
      )}

      <p className="px-2 pt-1.5 pb-1 text-[11px] text-fg-tertiary">
        {slash.matches.length > 0 ? SLASH_WORDS.footer : "Esc to close"}
      </p>
    </div>
  );
}
