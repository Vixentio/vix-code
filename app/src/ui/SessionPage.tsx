import { Button, OBJECT } from "@vixentio/ui";
import { FileX, FolderPlus, SquarePen, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { agentName, agentVoice, type AgentKind } from "../model/agents.ts";
import { joinPages, messageWords, type OutsidePage } from "../model/sessionSearch.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import { continueSession } from "../terminal/actions.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { isFailure } from "../ipc.ts";
import { Markdown, OwnWords } from "./Markdown.tsx";
import { clockTime } from "./selectors.ts";
import { useStore } from "./useStore.ts";

// A Claude Code or Codex session from outside Vix Code, read-only: what the person and the agent said, from the index
// (session_index.rs), opened at the message a search found. Continue here goes on in a copy of it, in its own agent and
// its project's folder; where that isn't possible the page says why and offers what is.

const PAGE = 60;
/** Messages shown before the one the search found. */
const BEFORE = 12;

export function SessionPage({ agent, session, at }: { agent: AgentKind; session: string; at?: number }) {
  const [state, store] = useStore();
  const [page, setPage] = useState<OutsidePage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<"earlier" | "later" | "continue" | "request" | null>(null);
  const [refused, setRefused] = useState<{ reason: string; error: string } | null>(null);
  const target = useRef<HTMLLIElement>(null);
  const projects = state.projects.length;

  useEffect(() => {
    let live = true;
    store.readSession(agent, session, at === undefined ? undefined : Math.max(0, at - BEFORE), PAGE).then(
      (read) => { if (live) { setPage(read); setProblem(null); } },
      (error) => { if (live) setProblem(isFailure(error) ? error.message : "This session couldn’t be read."); });
    return () => { live = false; };
    // A project added meanwhile may be this session's.
  }, [agent, session, at, store, projects]);
  const loaded = !!page;
  useEffect(() => { if (loaded) target.current?.scrollIntoView({ block: "center" }); }, [loaded]);

  const name = agentName(agent);
  if (problem) return (
    <section aria-label="Session" className="grid h-full place-items-center px-8">
      <EmptyState icon={FileX} title="This session can’t be shown" action={<Button size="sm" onClick={() => store.show({ kind: "search" })}>Search sessions</Button>}>{problem}</EmptyState>
    </section>
  );
  if (!page) return <p role="status" className="px-8 pt-8 text-xs text-fg-secondary">Reading the session…</p>;

  const facts = page.session;
  const shownFirst = page.items[0]?.n ?? page.first;
  const shownLast = page.items.at(-1)?.n ?? page.last;
  const more = async (which: "earlier" | "later") => {
    setBusy(which);
    try {
      const read = await store.readSession(agent, session, which === "earlier" ? Math.max(0, shownFirst - PAGE) : shownLast + 1, PAGE);
      setPage((now) => now && { ...read, items: joinPages(now.items, read.items) });
    } catch (error) {
      setProblem(isFailure(error) ? error.message : "This session couldn’t be read.");
    } finally {
      setBusy(null);
    }
  };
  const goOn = async () => {
    setBusy("continue");
    setRefused(null);
    setRefused(await continueSession(store, agent, session));
    setBusy(null);
  };
  const request = async () => {
    setBusy("request");
    await store.requestFromSession(facts);
  };
  const outside = facts.project === null;
  const now = Date.now();
  return (
    <section aria-label={facts.title} className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline px-5 py-3 sm:px-8">
        <ProductMark kind={agent} size={18} />
        <div className="min-w-0 flex-1 basis-64">
          <h1 className="truncate font-medium text-fg" title={facts.title}>{facts.title}</h1>
          <p className="truncate text-xs text-fg-secondary tabular-nums">{[name, facts.place, messageWords(facts), ago(facts.updated, now), "Read-only"].filter(Boolean).join(" · ")}</p>
        </div>
        <span className="flex shrink-0 items-center gap-2">
          <Button size="sm" disabled={busy !== null} title="Starts a new request with a short quote of this session" onClick={() => void request()}><SquarePen size={13} aria-hidden />New request from it</Button>
          {!outside && (
            <Button size="sm" variant="primary" disabled={busy !== null} title={`Opens a copy of this session in ${name}, in a terminal in ${facts.place}. This one stays as it is.`} onClick={() => void goOn()}>
              <SquareTerminal size={13} aria-hidden />{busy === "continue" ? "Opening…" : "Continue here"}</Button>
          )}
        </span>
        {(outside || refused) && (
          <div role={refused ? "alert" : undefined} className="flex w-full flex-wrap items-center gap-x-3 gap-y-2 text-xs text-fg-secondary">
            <span className="min-w-0">{refused?.error ?? "The folder it worked in isn’t one of your projects, so it can’t go on here yet."}{refused && refused.reason !== "projectNotFound" && " A new request can pick up from it."}</span>
            {(outside || refused?.reason === "projectNotFound") && <Button size="sm" onClick={() => store.newProject.open({ way: "open", then: () => undefined })}><FolderPlus size={13} aria-hidden />Open its folder…</Button>}
          </div>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-5 sm:px-8">
        <div className="mx-auto w-full max-w-[760px] pt-5 pb-24">
          {shownFirst > page.first && <p className="mb-4 text-center"><Button size="sm" variant="plain" disabled={busy !== null} onClick={() => void more("earlier")}>{busy === "earlier" ? "Reading…" : "Earlier messages"}</Button></p>}
          {shownFirst === page.first && page.first > 0 && <p className="mb-4 text-center text-xs text-fg-tertiary">A long session: only its newest messages are kept in the index.</p>}
          <ol className="flex flex-col gap-4">
            {page.items.map((item) => (
              <li key={item.n} ref={item.n === at ? target : undefined} aria-current={item.n === at || undefined}
                className={`${item.you ? "flex justify-end" : ""} ${item.n === at ? "rounded-card outline-1 outline-offset-6 outline-control" : ""}`}>
                {item.you ? (
                  <div className={`${OBJECT} selectable max-w-[80%] px-3.5 py-2 text-[14px] leading-[22px] whitespace-pre-wrap wrap-anywhere`} title={item.at === undefined ? "You" : `You · ${clockTime(item.at, now)}`}>
                    <span className="sr-only">You: </span><OwnWords text={item.text} />{item.cut && <Cut />}
                  </div>
                ) : (
                  <div title={item.at === undefined ? undefined : clockTime(item.at, now)}>
                    <span className="sr-only">{agentVoice(agent)}: </span><Markdown className="selectable md-talk wrap-anywhere" text={item.text} />{item.cut && <Cut />}
                  </div>
                )}
              </li>
            ))}
          </ol>
          {shownLast < page.last && <p className="mt-4 text-center"><Button size="sm" variant="plain" disabled={busy !== null} onClick={() => void more("later")}>{busy === "later" ? "Reading…" : "Later messages"}</Button></p>}
          <p className="mt-8 text-center text-[11px] text-fg-tertiary">What was said, without the agent’s tools and without passwords and keys Vix Code recognised. On {THIS_HOST.inSentence} only.</p>
        </div>
      </div>
    </section>
  );
}

const Cut = () => <span className="block text-xs text-fg-tertiary">A long message, cut here.</span>;
