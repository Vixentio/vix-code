import { Button, FIELD, OBJECT, Segmented, Select, StateGlyph } from "@vixentio/ui";
import { Brain, Check, ChevronRight, Pencil, Plus, RefreshCw, RotateCcw, Undo2, UserRound, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import {
  authorWord, deciderWord, draftProblem, earlierWord, editDraft, EMPTY_DRAFT, hiddenNote, kindWord, MEMORY_LIMITS, MEMORY_TOPICS, mayWrite, memoryGroups,
  proposeOutcome, reasonWord, type MemoryDraft, type MemoryItem, type MemoryTopic,
} from "../model/teamMemory.ts";
import { ago } from "../model/words.ts";
import { memoryKey, type MemoryPage as Page } from "../teamMemoryStore.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { InlineMarkdown } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

// A team project's memory: what its agents and people have taught each other, which every agent run of the team reads
// before it starts. What waits for a decision comes first (Save and Refuse for approvers, never on their own items;
// Withdraw for its author), then the team's saved facts and rules (Edit proposes a change that supersedes the item;
// Retire takes it out), then run logs and earlier items, folded. People's and agents' words are content: rendered only
// through the safe Markdown components.

const WELL = "w-full rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";
const HEADING = "flex items-baseline gap-2 text-xs font-medium text-fg-secondary";
const TOPIC_OPTIONS = [{ value: "", label: "No topic" }, ...MEMORY_TOPICS.map((topic) => ({ value: topic, label: kindWord({ kind: "fact", topic }) }))];

export function MemoryPage({ share, project }: { share: string; project: string }) {
  const [state, store] = useStore();
  const link = state.teamProjects.find((each) => each.share === share && each.project === project) ?? null;
  const page: Page | undefined = state.teamMemory.pages[memoryKey(share, project)];
  const signedIn = !!state.account?.signedIn;
  const me = state.account?.userId ?? null;
  const [draft, setDraft] = useState<MemoryDraft | null>(null);

  useEffect(() => {
    if (signedIn) void store.teamMemory.load(share, project);
  }, [signedIn, share, project, store]);

  const memory = page?.memory ?? null;
  const off = state.teamMemory.feature === false;
  const writes = mayWrite(memory, link?.role ?? null, state.teamMemory.feature);
  const hidden = hiddenNote(memory, link?.role ?? null);
  const groups = memoryGroups(memory?.items ?? []);
  const names = page?.names ?? {};
  const busy = page?.pending ?? null;
  const problemOf = (id: string) => (page?.problem?.id === id ? page.problem.words : null);
  const title = link?.name ?? "Team project";

  const header = (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1">
        <h1 className="title-pane">Memory</h1>
        <p className="mt-1 truncate text-fg-secondary">{title}{link?.teamTitle ? ` · ${link.teamTitle}` : ""}</p>
      </div>
      {page?.loadedAt != null && <span className="text-xs text-fg-tertiary">Updated {ago(page.loadedAt)}</span>}
      <Button size="sm" variant="plain" aria-label="Refresh" title="Refresh" disabled={!signedIn || page?.loading}
        onClick={() => void store.teamMemory.load(share, project, true)}>
        <RefreshCw size={13} className={page?.loading ? "motion-safe:animate-spin" : ""} />
      </Button>
      {writes && !draft && <Button variant="primary" onClick={() => setDraft(EMPTY_DRAFT)}><Plus size={14} />Add a fact or rule</Button>}
    </header>
  );

  let body: ReactNode;
  if (!signedIn) {
    body = <EmptyState className="mt-16" icon={Brain} title="Sign in to see your team’s memory">What your team’s agents and people have learned about this project lives on your team’s Vixentio account.</EmptyState>;
  } else if (!memory && state.teamMemory.available === false) {
    body = <EmptyState className="mt-16" icon={Brain} title="Team memory needs a newer Vixentio server">Your team’s server doesn’t offer team memory yet. This page fills in once it does.</EmptyState>;
  } else if (!memory && page?.failure) {
    body = <p role="alert" className="mt-6 text-danger">{page.failure}</p>;
  } else if (!memory) {
    body = <p className="mt-6 text-fg-secondary">Reading the team’s memory…</p>;
  } else {
    const empty = !groups.waiting.length && !groups.saved.length && !groups.logs.length;
    body = <>
      {page?.failure && <p role="alert" className="mt-4 text-danger">{page.failure}</p>}
      {off && !empty && <p className="mt-4 text-fg-secondary">Team memory isn’t on for your account yet, so you can read what’s here but not add to it.</p>}
      {draft && !off && <DraftForm draft={draft} setDraft={setDraft} role={link?.role ?? null} busy={busy === "propose"} problem={problemOf("propose")}
        onSend={async () => { if (await store.teamMemory.propose(share, project, draft)) setDraft(null); }}
        onCancel={() => { setDraft(null); store.teamMemory.clearProblem(share, project); }} />}
      {empty && off && (
        <EmptyState className="mt-16" icon={Brain} title="Team memory isn’t on for your account yet">
          Vixentio turns team memory on in stages. Once it’s on for you, the facts and rules your team’s agents and people add show here, and every agent run of this team reads them first.
        </EmptyState>
      )}
      {empty && !off && !draft && (
        <EmptyState className="mt-16" icon={Brain} title="Nothing in the team’s memory yet"
          action={writes ? <Button onClick={() => setDraft(EMPTY_DRAFT)}><Plus size={14} />Add a fact or rule</Button> : undefined}>
          Facts and rules your team’s agents learn on runs, and ones people add, show here. Every agent run of this team reads them first.
        </EmptyState>
      )}
      {groups.waiting.length > 0 && (
        <Section title="Waiting for a decision" count={memory.counts.asked || groups.waiting.length}>
          {groups.waiting.map((entry) => (
            <Row key={entry.id} entry={entry} names={names} me={me} problem={problemOf(entry.id)} busy={busy === entry.id}
              actions={<>
                {entry.mayDecide && <>
                  <Button size="sm" disabled={!!busy} onClick={() => void store.teamMemory.decide(share, project, entry.id, "save")}><Check size={13} />Save</Button>
                  <Button size="sm" variant="plain" disabled={!!busy} onClick={() => void store.teamMemory.decide(share, project, entry.id, "dismiss")}><X size={13} />Refuse</Button>
                </>}
                {entry.mayWithdraw && <Button size="sm" variant="plain" disabled={!!busy}
                  onClick={() => void store.teamMemory.decide(share, project, entry.id, "withdraw")}><Undo2 size={13} />Withdraw</Button>}
              </>}
              note={entry.mayDecide ? null : "Waits for an approver"} />
          ))}
        </Section>
      )}
      {groups.saved.length > 0 && (
        <Section title="Team memory" count={groups.saved.length}>
          {groups.saved.map((entry) => (
            <Row key={entry.id} entry={entry} names={names} me={me} problem={problemOf(entry.id)} busy={busy === entry.id}
              actions={<>
                {writes && entry.text && <Button size="sm" variant="plain" disabled={!!busy || !!draft} aria-label={`Edit: ${entry.text}`}
                  onClick={() => setDraft(editDraft(entry))}><Pencil size={13} />Edit</Button>}
                {entry.mayDecide && <Button size="sm" variant="plain" disabled={!!busy}
                  onClick={() => void store.teamMemory.decide(share, project, entry.id, "undo")}>Retire</Button>}
              </>} />
          ))}
        </Section>
      )}
      {groups.logs.length > 0 && (
        <Fold title="Run logs" count={groups.logs.length} note="What each run did, kept for 30 days">
          {groups.logs.slice(0, 30).map((entry) => <Row key={entry.id} entry={entry} names={names} me={me} problem={null} busy={false} />)}
        </Fold>
      )}
      {groups.earlier.length > 0 && (
        <Fold title="Earlier" count={groups.earlier.length} note="Refused, retired, withdrawn, changed or expired">
          {groups.earlier.slice(0, 50).map((entry) => (
            <Row key={entry.id} entry={entry} names={names} me={me} problem={problemOf(entry.id)} busy={busy === entry.id} quiet
              actions={entry.state === "undone" && entry.mayDecide
                ? <Button size="sm" variant="plain" disabled={!!busy} onClick={() => void store.teamMemory.decide(share, project, entry.id, "redo")}><RotateCcw size={13} />Bring back</Button>
                : undefined} />
          ))}
        </Fold>
      )}
      {hidden && <p className="mt-6 text-xs text-fg-tertiary">{hidden}</p>}
    </>;
  }

  return (
    <section aria-label={`Memory of ${title}`} className="h-full overflow-auto px-8">
      <div className="mx-auto w-full max-w-[720px] pt-6 pb-24">
        {header}
        <p className="mt-3 max-w-[64ch] text-fg-secondary">What your team’s agents and people have learned about this project. Every agent run of this team reads it before it starts.</p>
        {body}
      </div>
    </section>
  );
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-8">
      <h2 className={HEADING}>{title}<span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{count}</span></h2>
      <ul className={`mt-2 divide-y divide-hairline ${OBJECT}`}>{children}</ul>
    </section>
  );
}

function Fold({ title, count, note, children }: { title: string; count: number; note: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={title} className="mt-8">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${HEADING} rounded-control hover:text-fg`}>
        <ChevronRight size={12} className={`self-center transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        {title}<span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{count}</span>
        <span className="font-normal text-fg-tertiary">{note}</span>
      </button>
      {open && <ul className={`mt-2 divide-y divide-hairline ${OBJECT}`}>{children}</ul>}
    </section>
  );
}

/** Who wrote it: a person's mark and name, or the agent's own mark and name. */
function Author({ entry, names, me }: { entry: MemoryItem; names: Readonly<Record<string, string>>; me: string | null }) {
  const word = authorWord(entry, names, me);
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={entry.author === "person" ? `Written by ${word}` : `Learned by ${word} on a run${entry.model ? ` (${entry.model})` : ""}`}>
      {entry.author === "person"
        ? <UserRound aria-hidden size={12} className="shrink-0 text-fg-secondary" />
        : <ProductMark kind={entry.agent ?? ""} size={12} tone="quiet" />}
      <span className="truncate">{entry.author === "person" ? word : `${word}, on a run`}</span>
    </span>
  );
}

function Row({ entry, names, me, actions, note, problem, busy, quiet = false }: {
  entry: MemoryItem; names: Readonly<Record<string, string>>; me: string | null; actions?: ReactNode; note?: string | null;
  problem: string | null; busy: boolean; quiet?: boolean;
}) {
  const reason = entry.author === "agent" ? reasonWord(entry) : entry.supersedes ? "Changes a saved item" : null;
  const decider = deciderWord(entry, names, me);
  const when = entry.decidedAt ?? entry.createdAt;
  const where = entry.anchors ? [...entry.anchors.paths, ...entry.anchors.components, ...entry.anchors.routes].slice(0, 3) : [];
  return (
    <li className={`flex flex-col gap-1.5 px-4 py-3 ${quiet ? "text-fg-secondary" : ""}`} aria-busy={busy || undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-tertiary">
        <span className="font-medium text-fg-secondary">{kindWord(entry)}</span>
        <Author entry={entry} names={names} me={me} />
        {reason && <span>{reason}</span>}
        {quiet && <span className="flex items-center gap-1.5"><StateGlyph kind="waiting" />{earlierWord(entry)}{decider ? ` by ${decider}` : ""}</span>}
        {!quiet && entry.state === "saved" && decider && entry.author === "agent" && <span>Saved by {decider}</span>}
        {when !== null && <span className="ml-auto font-mono text-[11px]">{ago(when)}</span>}
      </div>
      {entry.text
        ? <p className="min-w-0 break-words text-[13px] text-fg"><InlineMarkdown text={entry.text} /></p>
        : <p className="text-[13px] text-fg-tertiary">Its words are about code you can’t read here.</p>}
      {entry.rationale && <p className="text-xs text-fg-secondary"><InlineMarkdown text={entry.rationale} compact /></p>}
      {where.length > 0 && <p className="flex flex-wrap gap-x-2 font-mono text-[11px] text-fg-tertiary">{where.map((place) => <span key={place} className="truncate">{place}</span>)}</p>}
      {(actions || note) && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {actions}
          {note && <span className="text-xs text-fg-tertiary">{note}</span>}
        </div>
      )}
      {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
    </li>
  );
}

/** A person's own fact or rule, or a change of a saved one: what it is, its words and why, then Save or Propose. */
function DraftForm({ draft, setDraft, role, busy, problem, onSend, onCancel }: {
  draft: MemoryDraft; setDraft: (draft: MemoryDraft) => void; role: string | null; busy: boolean; problem: string | null;
  onSend: () => void; onCancel: () => void;
}) {
  const local = draftProblem(draft);
  const owner = role === "owner";
  const editing = draft.supersedes !== null;
  return (
    <form aria-label={editing ? "Change a saved item" : "Add a fact or rule"} className={`mt-6 flex flex-col gap-3 p-4 ${OBJECT}`}
      onSubmit={(event) => { event.preventDefault(); if (!local && !busy) onSend(); }}>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<"fact" | "rule"> label="What it is" value={draft.kind}
          options={[{ value: "fact", label: "Fact" }, { value: "rule", label: "Rule" }]}
          onChange={(kind) => setDraft({ ...draft, kind, topic: kind === "rule" ? null : draft.topic })} />
        {draft.kind === "fact" && (
          <Select label="Topic" value={draft.topic ?? ""} options={TOPIC_OPTIONS} onChange={(topic: string) => setDraft({ ...draft, topic: (topic || null) as MemoryTopic | null })} />
        )}
        <span className="text-xs text-fg-tertiary">{draft.kind === "rule" ? "Something agents must always do or never do." : "Something true about this project."}</span>
      </div>
      <textarea aria-label={draft.kind === "rule" ? "The rule" : "The fact"} className={`${WELL} min-h-16 resize-y`} rows={2} autoFocus
        placeholder={draft.kind === "rule" ? "Never edit generated files under src/generated." : "Tests run with npm test from the app folder."}
        maxLength={MEMORY_LIMITS.text * 2} value={draft.text} disabled={busy} onChange={(event) => setDraft({ ...draft, text: event.target.value })} />
      <input aria-label="Why (optional)" className={`${FIELD} w-full`} placeholder="Why (optional)" maxLength={MEMORY_LIMITS.rationale * 2}
        value={draft.rationale} disabled={busy} onChange={(event) => setDraft({ ...draft, rationale: event.target.value })} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || !!local}>{owner ? "Save" : "Propose"}</Button>
        <Button type="button" variant="plain" disabled={busy} onClick={onCancel}>Cancel</Button>
        <span className="text-xs text-fg-tertiary">{editing ? `${proposeOutcome(role)} It replaces the saved item.` : proposeOutcome(role)}</span>
        <span className="ml-auto font-mono text-[11px] text-fg-tertiary tabular-nums">{[...draft.text.trim()].length}/{MEMORY_LIMITS.text}</span>
      </div>
      {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
    </form>
  );
}
