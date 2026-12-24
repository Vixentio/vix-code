import { Segmented, Select, StatusDot } from "@vixentio/ui";
import { Search, SearchX } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { agentKindOf, agentName, listedAgents, type AgentKind } from "../model/agents.ts";
import { searchWords, WHO_WORDS } from "../model/chatSearch.ts";
import { indexWords, markedParts, messageWords, SINCE_WORDS, type SearchFilter, type SearchSince, type SessionHit, type SessionLine } from "../model/sessionSearch.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import type { View } from "../store.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { laneFind } from "./laneFind.ts";
import { rightPanel } from "./rightPanel.ts";
import { clockTime } from "./selectors.ts";
import { SessionSearchCard, useSessionIndex } from "./SessionIndex.tsx";
import { useStore } from "./useStore.ts";

// Search sessions (model/sessionSearch.ts): what was said in any session on this computer, in one list grouped by
// session: Vix Code's own lanes and requests, and the person's Claude Code and Codex sessions from elsewhere once they
// turned that on. A line of a lane opens it at that message, with the lane's find bar on it; an outside session opens
// read-only (SessionPage.tsx). Nothing leaves this computer.

const PAUSE_MS = 180;
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** The snippet with the words marked (as plain text: no HTML is ever made from it). */
export function Marked({ text, words }: { text: string; words: string }) {
  return <>{markedParts(text, words).map((part, index) => part.hit
    ? <mark key={index} className="rounded-[3px] bg-transparent font-medium text-fg underline decoration-fg-tertiary underline-offset-3">{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>)}</>;
}

type Found = Awaited<ReturnType<ReturnType<typeof useStore>[1]["searchSessions"]>> & { words: string };

export function SessionSearch({ view }: { view: Extract<View, { kind: "search" }> }) {
  const [state, store] = useStore();
  const index = useSessionIndex();
  const [text, setText] = useState(view.query ?? "");
  const request = view.request ? state.requests[view.request] : undefined;
  const project = request?.projectId ?? state.composing ?? null;
  const projectName = request?.projectName ?? state.projects.find((each) => each.id === project)?.name;
  const [chosen, setChosen] = useState(view.filter ?? { scope: "all" as const, agent: "any" as const, since: "any" as const });
  const scope = (chosen.scope === "request" && !request) || (chosen.scope === "project" && !projectName) ? "all" : chosen.scope;
  const { agent, since } = chosen;
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const asked = useRef(0);
  const words = searchWords(text);
  const requestId = request?.id;

  // Opened, or asked for again while open: the field has the keys, its words selected to type over.
  useEffect(() => { field.current?.focus(); field.current?.select(); }, [view]);
  // Outside sessions read since the last answer may hold the words too.
  const outside = index.state?.outside ?? false;
  const known = index.state && outside ? `${index.state.readAt ?? 0}` : "";
  useEffect(() => {
    if (!words) { asked.current += 1; setFound(null); setBusy(false); return; }
    const ask = ++asked.current;
    setBusy(true);
    const timer = window.setTimeout(() => {
      const filter: SearchFilter = { scope, agent, since, ...(requestId ? { request: requestId } : {}), ...(project ? { project } : {}) };
      void store.searchSessions(words, filter).then((answer) => {
        if (ask !== asked.current) return;
        setFound({ words, ...answer });
        setActive(0);
        setBusy(false);
      });
    }, PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [words, scope, agent, since, requestId, project, known, store]);

  // One choice per line, or per session when only its title says the words: what the arrows walk.
  const hits = useMemo(() => found?.hits ?? [], [found]);
  const choices = useMemo(() => hits.flatMap((hit): { hit: SessionHit; line: SessionLine | null }[] => (hit.lines.length ? hit.lines : [null]).map((line) => ({ hit, line }))), [hits]);
  const at = Math.min(active, choices.length - 1);
  const optionId = (index: number) => `session-search-${index}`;
  const move = (to: number) => {
    setActive(to);
    list.current?.querySelector(`#${optionId(to)}`)?.scrollIntoView({ block: "nearest" });
  };

  const open = async (hit: SessionHit, line: SessionLine | null) => {
    // Back comes to these words and filters again.
    store.show({ kind: "search", query: text, ...(requestId ? { request: requestId } : {}), filter: { scope, agent, since } });
    if (hit.source === "outside") return store.show({ kind: "session", agent: hit.agent, session: hit.session, ...(line ? { at: Number(line.key) } : {}) });
    const result = hit.results.find((each) => each.key === line?.key);
    if (!result) return store.show({ kind: "thread", id: hit.request });
    setOpening(hit.id + result.key);
    const there = await store.openChatResult(result);
    setOpening(null);
    rightPanel.goTo(store, result.requestId, result.threadId);
    // The lane's stream mounts on the next frames; its find bar then starts at this row.
    await frame();
    await frame();
    // Find looks for one phrase: for words said apart from each other, the longest of them.
    const said = found?.words ?? text;
    laneFind.open({ query: result.whole ? said : said.split(" ").sort((a, b) => b.length - a.length)[0]!, ...(there ? { key: result.key } : {}) });
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !choices.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move((at + (event.key === "ArrowDown" ? 1 : choices.length - 1)) % choices.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const choice = choices[at]!;
      void open(choice.hit, choice.line);
    }
  };

  const now = Date.now();
  const narrowed = scope !== "all" || agent !== "any" || since !== "any";
  const reading = index.state ? indexWords(index.state) : null;
  const status = !words ? (text.trim() ? "Type at least two characters." : "")
    : busy && !found ? "Searching…"
    : found?.hits.length ? `${found.hits.length}${found.truncated ? "+" : ""} ${found.hits.length === 1 ? "session" : "sessions"}` : "";
  const missed = [
    ...(found?.failed ? ["Earlier messages on disk couldn’t be read, so only recent ones of Vix Code’s are listed."] : []),
    ...(found?.outsideFailed && reading?.tone !== "failed" ? ["Your Claude Code and Codex sessions couldn’t be searched."] : []),
  ];
  let option = -1;
  return (
    <section aria-label="Search sessions" className="h-full overflow-auto px-5 sm:px-8">
      <div className="mx-auto w-full max-w-[840px] pt-6 pb-24">
        <header className="flex min-h-7 items-center gap-3">
          <h1 className="title-pane">Search sessions</h1>
          <span className="ml-auto text-xs text-fg-tertiary">On {THIS_HOST.inSentence} only</span>
        </header>
        <label className="mt-4 flex h-9 items-center gap-2 rounded-control border border-hairline bg-surface-raised px-3 focus-within:border-control">
          <Search size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
          <input ref={field} type="search" value={text} maxLength={200} aria-label="Search sessions" placeholder="What you or an agent said"
            role="combobox" aria-expanded={choices.length > 0} aria-controls="session-search-results" aria-autocomplete="list"
            aria-activedescendant={choices.length ? optionId(at) : undefined}
            onChange={(event) => setText(event.target.value)} onKeyDown={onKey}
            className="selectable h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
        </label>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {(request || projectName) && (
            <Segmented label="Where to search" value={scope} onChange={(next) => setChosen({ ...chosen, scope: next })} options={[
              ...(request ? [{ value: "request" as const, label: "This request", title: request.title || request.instruction.slice(0, 80) }] : []),
              ...(projectName ? [{ value: "project" as const, label: "This project", title: projectName }] : []),
              { value: "all" as const, label: "All" },
            ]} />
          )}
          <Select<string> label="Agent" size="sm" value={agent} onChange={(next) => setChosen({ ...chosen, agent: agentKindOf(next) ?? "any" })}
            options={[{ value: "any", label: "Any agent" }, ...listedAgents(state.agents).map((kind) => ({
              value: kind, text: agentName(kind, state.agents), label: <span className="flex items-center gap-2"><ProductMark kind={kind} size={13} />{agentName(kind, state.agents)}</span>,
            }))]} />
          <Select<SearchSince> label="When" size="sm" value={since} onChange={(next) => setChosen({ ...chosen, since: next })}
            options={(Object.keys(SINCE_WORDS) as SearchSince[]).map((value) => ({ value, label: SINCE_WORDS[value] }))} />
          <span className="ml-auto flex min-h-6 items-center gap-3 text-xs text-fg-secondary tabular-nums">
            {reading && (reading.tone === "failed"
              ? <button type="button" className="rounded-control px-1 hover:bg-hover" title="Try again" onClick={index.read}>
                <StatusDot tone="failed" word="Claude Code and Codex sessions couldn’t be read" /></button>
              : <StatusDot tone="running" word={`${reading.word} sessions`} />)}
            <span role="status">{status}</span>
          </span>
        </div>
        {missed.map((line) => <p key={line} role="alert" className="mt-2 text-xs text-warning">{line}</p>)}
        <SessionSearchCard index={index} />
        {words && found && !found.hits.length && !busy && (
          <EmptyState icon={SearchX} className="mt-20" title={`Nothing says “${found.words}”`}>
            {reading?.tone === "running" ? "Your Claude Code and Codex sessions are still being read. What they say shows up here by itself."
              : narrowed ? "Try All, any agent or any time." : "Try fewer or other words."}
          </EmptyState>
        )}
        <div id="session-search-results" ref={list} role="listbox" aria-label="Sessions" aria-busy={busy} className={`mt-4 flex flex-col gap-1 ${busy && found ? "opacity-60" : ""}`}>
          {hits.map((hit) => {
            const lines = hit.lines.length ? hit.lines : [null];
            const first = option + 1;
            option += lines.length;
            return (
              <div key={hit.id} role="group" aria-label={hitName(hit)} className="rounded-card border border-hairline">
                <div className="flex min-w-0 items-center gap-2 px-3 pt-2 pb-1 text-xs text-fg-tertiary">
                  <ProductMark kind={hit.agent} size={14} />
                  <span className="min-w-0 truncate text-[13px] font-medium text-fg" title={hit.title}><Marked text={hit.title} words={found!.words} /></span>
                  {hit.source === "lane" && hit.laneName && <span className="max-w-40 shrink-0 truncate" title={hit.laneName}>{hit.laneName}</span>}
                  <span className="max-w-40 shrink-0 truncate" title={hit.place}>{hit.place}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 pl-2 tabular-nums">
                    {hit.source === "outside" && <span className="max-[1100px]:hidden" title={`Not started in Vix Code. It opens read-only.`}>From {agentName(hit.agent)}</span>}
                    {messageWords(hit) && <span>{messageWords(hit)}</span>}
                    <time dateTime={new Date(hit.updated).toISOString()} title={clockTime(hit.updated, now)}>{ago(hit.updated, now)}</time>
                  </span>
                </div>
                {lines.map((line, offset) => {
                  const own = first + offset;
                  return (
                    <div key={line?.key ?? "title"} id={optionId(own)} role="option" aria-selected={own === at}
                      onMouseMove={() => { if (own !== at) setActive(own); }} onClick={() => void open(hit, line)}
                      title={line?.at === undefined ? undefined : clockTime(line.at, now)}
                      className={`flex min-w-0 cursor-default items-baseline gap-2 px-3 py-1.5 text-[13px] last:rounded-b-card last:pb-2 ${own === at ? "bg-selection" : ""}`}>
                      <span className="w-12 shrink-0 truncate text-xs text-fg-tertiary">{line ? WHO_WORDS[line.who] : "Title"}</span>
                      <span className="min-w-0 flex-1 text-fg-secondary wrap-anywhere">
                        {line ? <Marked text={line.snippet} words={found!.words} /> : "Its name says it. Open it to read on."}
                      </span>
                      {line && opening === hit.id + line.key && <span role="status" className="shrink-0 text-xs text-fg-tertiary">Opening…</span>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function hitName(hit: SessionHit): string {
  return [hit.title, agentName(hit.agent as AgentKind), hit.place].filter(Boolean).join(", ");
}
