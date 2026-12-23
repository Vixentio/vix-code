// What a pull request's page and a GitLab merge request's share (PullRequestPage.tsx, MergeRequestPage.tsx): the shell
// with its head and two columns, a person's face, the description, the rows of what stops it, and the size of a change.
// Everything a host says is content: drawn only through the safe Markdown components, and the window loads nothing from it.
// A person is their initials, under the picture Rust fetched when GitHub has one (avatars.rs); an agent is its own mark.

import { PaneTabs, StateGlyph, type GlyphKind } from "@vixentio/ui";
import { Bot, Check, ChevronDown, CircleAlert, CircleCheck, CircleDot, CircleX, Clock, FilePenLine, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X } from "lucide-react";
import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { useWindow } from "@vixentio/ui/window";

import type { Failure } from "../ipc.ts";
import { shortAge } from "../model/localBots.ts";
import type { PageCheck } from "../model/pullPage.ts";
import { HEAD_WORDS, tally, tallyWords, type Decision, type HeadState, type Person } from "../model/pullTalk.ts";
import { shownWords } from "../model/pullWords.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import "./pull.css";

export const WELL = "w-full rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";
const words = (failure: unknown) => (failure as Failure | null)?.message || "Something went wrong.";

/** A button's send: idle, on its way, sent, or why not. */
export function useSend() {
  const [status, setStatus] = useState<{ state: "idle" | "sending" | "sent" | "failed"; error?: string }>({ state: "idle" });
  async function run(send: () => Promise<boolean | void>, failed = "Couldn’t send.") {
    if (status.state === "sending") return;
    setStatus({ state: "sending" });
    try {
      const ok = await send();
      setStatus(ok === false ? { state: "failed", error: failed } : { state: "sent" });
    } catch (error) {
      setStatus({ state: "failed", error: words(error) });
    }
  }
  return { status, run, reset: () => setStatus({ state: "idle" }) };
}

/** A send that didn't go, under what was pressed. */
export function Failed({ send, className = "" }: { send: ReturnType<typeof useSend>; className?: string }) {
  return send.status.state === "failed" ? <p role="alert" className={`text-xs leading-5 text-danger wrap-anywhere ${className}`}>{send.status.error}</p> : null;
}

export function Ago({ at, className = "" }: { at: string | null | undefined; className?: string }) {
  const time = at ? Date.parse(at) : NaN;
  return Number.isFinite(time) ? <time dateTime={at!} title={new Date(time).toLocaleString()} className={`shrink-0 text-xs text-fg-tertiary tabular-nums ${className}`}>{shortAge(time, Date.now())}</time> : null;
}

// MARK: The shell

const STATE_LOOK: Record<HeadState, { icon: typeof GitMerge; look: string }> = {
  open: { icon: GitPullRequest, look: "bg-hover text-fg-secondary" },
  ready: { icon: CircleCheck, look: "bg-success-wash text-success" },
  blocked: { icon: CircleX, look: "bg-danger-wash text-danger" },
  draft: { icon: GitPullRequestDraft, look: "bg-hover text-fg-secondary" },
  merged: { icon: GitMerge, look: "bg-success-wash text-success" },
  closed: { icon: GitPullRequestClosed, look: "bg-hover text-fg-secondary" },
};

/** The page: its head stays, its body is the change at the left and the talk about it at the right. Under about 1000 px
 *  the talk is a tab of its own; both stay drawn, so a half-written comment and the place read to are kept. */
export function PullShell({ state, mark, title, at, by, tools, action, notice, talk, count, children }: {
  state: HeadState | null; mark: string; title: string; at?: string | null; by: ReactNode; tools: ReactNode; action: ReactNode; notice?: ReactNode;
  talk: ReactNode; count: number; children: ReactNode;
}) {
  const [tab, setTab] = useState<"change" | "talk">("change");
  const { icon: Icon, look } = STATE_LOOK[state ?? "open"];
  return (
    <div className="@container flex h-full min-h-0 flex-col">
      <header className="shrink-0 border-b border-hairline px-6 pt-3 pb-4">
        <div className="flex min-h-7 flex-wrap items-center gap-x-2.5 gap-y-1">
          {state && <span className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full pr-2.5 pl-2 text-xs font-medium ${look}`}><Icon size={13} aria-hidden />{HEAD_WORDS[state]}</span>}
          {mark && <span className="font-mono text-xs text-fg-tertiary tabular-nums">{mark}</span>}
          <Ago at={at} />
          <div className="-mr-2 ml-auto flex shrink-0 items-center">{tools}</div>
        </div>
        <div className="mt-1.5 flex flex-wrap items-end gap-x-8 gap-y-3">
          <div className="min-w-0 flex-1 basis-80">
            <h2 title={title} className="selectable line-clamp-3 text-[24px] leading-[31px] font-semibold tracking-[-0.6px] text-balance text-fg wrap-anywhere">{title}</h2>
            <div className="mt-2 flex min-w-0 items-center gap-2 text-[13px] text-fg-secondary">{by}</div>
          </div>
          <div className="flex max-w-full min-w-0 flex-col items-end gap-1.5 @max-[640px]:w-full @max-[640px]:items-start">{action}</div>
        </div>
      </header>
      {notice}
      <PaneTabs className="@min-[940px]:hidden" label="The pull request’s views" value={tab} onChange={setTab}
        tabs={[{ value: "change", label: "Change" }, { value: "talk", label: count ? `Conversation ${count}` : "Conversation" }]} />
      <div className="flex min-h-0 flex-1">
        <div className={`min-h-0 min-w-0 flex-1 overflow-auto ${tab === "talk" ? "@max-[940px]:hidden" : ""}`}>
          <div className="mx-auto max-w-[800px] px-6 pt-6 pb-16">{children}</div>
        </div>
        <aside aria-label="People and conversation"
          className={`flex min-h-0 w-full min-w-0 flex-col border-hairline @min-[940px]:w-[380px] @min-[940px]:shrink-0 @min-[940px]:border-l @min-[1240px]:w-[440px] ${tab === "change" ? "@max-[940px]:hidden" : ""}`}>
          {talk}
        </aside>
      </div>
    </div>
  );
}

/** "ada wants to merge 6 commits into main": who, what and where in one sentence, with the branch it comes from after it. */
export function ByLine({ author, face, verb, base, head }: { author: string | null; face: ReactNode; verb: string; base: string | null; head: string | null }) {
  return <>
    {face}
    <span className="min-w-0 wrap-anywhere">
      <span className="font-medium text-fg">{author ?? "Someone"}</span> {verb} <code className="font-mono text-xs text-fg">{base ?? "its base branch"}</code>
      {head && <> from <code className="font-mono text-xs">{head}</code></>}
    </span>
  </>;
}

// MARK: Faces

const HUES = 6;
/** The same person is the same hue on every page. */
export function hueOf(name: string): number {
  let sum = 0;
  for (const char of name.toLowerCase()) sum = (sum * 31 + char.codePointAt(0)!) % 9973;
  return sum % HUES;
}

export function initialsOf(name: string): string {
  const parts = name.replace(/\[bot\]$/, "").split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts.at(-1)].map((part) => Array.from(part!)[0]) : Array.from(parts[0] ?? "?").slice(0, 2);
  return letters.join("").toLocaleUpperCase();
}

const DECISIONS: Record<Decision, { icon: typeof Check; look: string }> = {
  approved: { icon: Check, look: "bg-success" }, changes: { icon: X, look: "bg-danger" }, waiting: { icon: Clock, look: "bg-warning" },
};
const FACES = {
  sm: { box: "size-6 text-[9.5px]", mark: 14, badge: "-right-1.5 -bottom-1.5 size-3.5 border", sign: 8 },
  md: { box: "size-8 text-[11.5px]", mark: 18, badge: "-right-1 -bottom-1 size-4 border-2", sign: 9 },
};

/** The pictures of a page's people that have come, by login (`useFaces`). */
export const Faces = createContext<ReadonlyMap<string, string>>(new Map());

/** Who it is at a glance: a person's picture or initials, an agent's own mark, a bot's icon in a square. Its name stands
 *  beside it. The picture covers the initials in the same place, so nothing moves when it comes. */
export function PullFace({ name, kind, agent, decision = null, size = "sm" }: Pick<Person, "name" | "kind" | "agent"> & { decision?: Decision | null; size?: keyof typeof FACES }) {
  const { box, mark, badge: place, sign } = FACES[size];
  const badge = decision && DECISIONS[decision];
  const picture = useContext(Faces).get(name);
  return (
    <span aria-hidden className="relative inline-flex shrink-0">
      {kind === "person" ? <span data-hue={hueOf(name)} className={`pull-face relative inline-flex items-center justify-center overflow-hidden rounded-full font-semibold ${box}`}>
        {initialsOf(name)}
        {picture && <img src={picture} alt="" draggable={false} className="absolute inset-0 size-full bg-surface-raised object-cover" />}
      </span>
        : <span className={`inline-flex items-center justify-center border border-edge bg-surface-raised text-fg-secondary ${kind === "agent" ? "rounded-full" : "rounded-control"} ${box}`}>
          {kind === "agent" ? <ProductMark kind={agent!} size={mark} /> : <Bot size={mark} />}
        </span>}
      {badge && <span className={`absolute flex items-center justify-center rounded-full border-surface-content text-surface-content ${place} ${badge.look}`}><badge.icon size={sign} strokeWidth={3.5} /></span>}
    </span>
  );
}

// MARK: Reading

/** Something long, folded after `room` with Show more. What takes the focus under the fold opens it. */
export function Fold({ room, children }: { room: "screen" | "message"; children: ReactNode }) {
  const win = useWindow();
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    const [area, words] = [box.current, inner.current];
    if (!area || !words) return;
    // A little over isn't worth a button.
    const measure = () => setLong(words.offsetHeight > (room === "screen" ? 460 : 340) + 80);
    measure();
    if (typeof win.ResizeObserver === "undefined") return;
    const watch = new win.ResizeObserver(measure);
    watch.observe(words);
    return () => watch.disconnect();
  }, [room, win]);
  const folded = long && !open;
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (folded && box.current && event.target.getBoundingClientRect().bottom > box.current.getBoundingClientRect().bottom - 40) setOpen(true);
  };
  return (
    <>
      <div ref={box} id={id} onFocus={onFocus} className={folded ? `pull-fold overflow-hidden ${room === "screen" ? "max-h-[460px]" : "max-h-[340px]"}` : ""}><div ref={inner}>{children}</div></div>
      {long && (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
          className="-ml-1.5 mt-1.5 flex h-7 items-center gap-1 rounded-control px-1.5 text-[13px] font-medium text-fg-secondary hover:bg-hover hover:text-fg">
          {open ? "Show less" : "Show more"}<ChevronDown size={14} aria-hidden className={open ? "rotate-180" : ""} />
        </button>
      )}
    </>
  );
}

export function Description({ body }: { body: string }) {
  const shown = shownWords(body);
  return (
    <section aria-label="Description">
      {shown ? <Fold room="screen"><Markdown className="selectable md-read" text={shown} /></Fold> : <p className="text-[15px] text-fg-tertiary">No description.</p>}
    </section>
  );
}

// MARK: What stops it

const ROW_ICONS = {
  good: { icon: CircleCheck, look: "text-success" }, bad: { icon: CircleX, look: "text-danger" }, warn: { icon: CircleAlert, look: "text-warning" },
  wait: { icon: Clock, look: "text-warning" }, quiet: { icon: CircleDot, look: "text-fg-tertiary" }, edit: { icon: FilePenLine, look: "text-fg-secondary" },
} as const;

/** One thing to know, in one line: its sign, its words, and what can be done about it at the right. */
export function StatusRow({ sign, title, detail, action, children }: {
  sign: keyof typeof ROW_ICONS | ReactNode; title: ReactNode; detail?: ReactNode; action?: ReactNode; children?: ReactNode;
}) {
  const known = typeof sign === "string" && sign in ROW_ICONS ? ROW_ICONS[sign as keyof typeof ROW_ICONS] : null;
  return (
    <div>
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center">{known ? <known.icon size={18} aria-hidden className={known.look} /> : sign as ReactNode}</span>
        <div className="min-w-0 flex-1 basis-52">
          <p className="font-medium text-fg wrap-anywhere">{title}</p>
          {detail && <div className="mt-0.5 text-xs leading-[18px] text-fg-secondary wrap-anywhere">{detail}</div>}
        </div>
        {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
      </div>
      {children}
    </div>
  );
}

const RING = [["failing", "text-danger"], ["running", "text-accent"], ["passing", "text-success"]] as const;

/** The checks as one ring: each result's share of those that ran. The line beside it says the numbers. */
export function CheckRing({ checks }: { checks: readonly Pick<PageCheck, "result">[] }) {
  const count = tally(checks);
  const all = checks.length - count.skipped;
  const parts = RING.filter(([result]) => count[result]);
  const gap = parts.length > 1 ? 4 : 0;
  let from = 0;
  return (
    <svg viewBox="0 0 36 36" aria-hidden className="size-6 shrink-0 -rotate-90">
      <circle cx="18" cy="18" r="14" fill="none" stroke="currentColor" strokeWidth="6" className="text-fill-hover" />
      {parts.map(([result, look]) => {
        const share = (count[result] / all) * 100;
        const at = from;
        from += share;
        return <circle key={result} cx="18" cy="18" r="14" fill="none" stroke="currentColor" strokeWidth="6" pathLength={100} className={look}
          strokeDasharray={`${Math.max(1, share - gap)} 100`} strokeDashoffset={-(at + gap / 2)} />;
      })}
    </svg>
  );
}

const CHECK_LOOK: Record<PageCheck["result"], { tone: GlyphKind; word: string }> = {
  failing: { tone: "failed", word: "Failing" }, running: { tone: "running", word: "Running" }, passing: { tone: "review", word: "Passed" }, skipped: { tone: "waiting", word: "Skipped" },
};
const CHECK_ORDER = { failing: 0, running: 1, passing: 2, skipped: 3 };

/** The checks as one row: the failing ones open under it, the rest a press away. */
export function ChecksRow<C extends { name: string; result: PageCheck["result"] }>({ checks, empty, detail, row }: {
  checks: readonly C[]; empty: string; detail?: ReactNode;
  /** What can be done about one, and what opens under it. */
  row: (check: C) => { action?: ReactNode; note?: ReactNode; under?: ReactNode };
}) {
  const [all, setAll] = useState(false);
  const id = useId();
  if (!checks.length) return <StatusRow sign="quiet" title={empty} />;
  const count = tally(checks);
  const sorted = [...checks].sort((a, b) => CHECK_ORDER[a.result] - CHECK_ORDER[b.result]);
  const shown = all ? sorted : sorted.filter((check) => check.result === "failing");
  const rest = sorted.length - count.failing;
  return (
    <StatusRow sign={<CheckRing checks={checks} />} title={tallyWords(count)}
      detail={detail ?? (count.failing && count.running ? `${count.running} still running` : null)}
      action={rest > 0 && (
        <button type="button" aria-expanded={all} aria-controls={id} onClick={() => setAll(!all)}
          className="flex h-7 items-center gap-1 rounded-control px-2 text-xs font-medium text-fg-secondary hover:bg-hover hover:text-fg">
          {all ? (count.failing ? "Only failing" : "Hide") : "Show all"}<ChevronDown size={14} aria-hidden className={all ? "rotate-180" : ""} />
        </button>
      )}>
      <ul id={id} aria-label="Checks" className="pb-1.5 empty:hidden">
        {shown.map((check, index) => <CheckLine key={`${check.name}:${index}`} check={check} {...row(check)} />)}
      </ul>
    </StatusRow>
  );
}

function CheckLine({ check, action, note, under }: { check: { name: string; result: PageCheck["result"] }; action?: ReactNode; note?: ReactNode; under?: ReactNode }) {
  const { tone, word } = CHECK_LOOK[check.result];
  return (
    <li className="pr-4 pl-[60px]">
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 border-t border-hairline py-1">
        <span className="-ml-6 flex size-4 shrink-0 items-center justify-center"><StateGlyph kind={tone} /></span>
        <span className="sr-only">{word}: </span>
        <span className="min-w-0 flex-1 basis-32 truncate text-[13px] text-fg" title={check.name}><InlineMarkdown text={check.name || "Unnamed check"} compact /></span>
        {note && <span className="shrink-0 text-xs text-fg-tertiary">{note}</span>}
        {action}
      </div>
      {under}
    </li>
  );
}

// MARK: The change's size

/** Added against removed, as one bar; `most` is the length the longest one has. */
export function SizeBar({ added, removed, most, className = "" }: { added: number; removed: number; most?: number; className?: string }) {
  const all = Math.max(1, most ?? added + removed);
  // Something that small still shows.
  const wide = (lines: number) => (lines ? Math.max(1.5, (lines / all) * 100) : 0);
  return (
    <svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden className={`h-1.5 overflow-hidden rounded-full ${className}`}>
      <rect width="100" height="6" fill="currentColor" className="text-fill-hover" />
      <rect width={wide(added)} height="6" fill="currentColor" className="text-success" />
      <rect x={wide(added)} width={wide(removed)} height="6" fill="currentColor" className="text-danger" />
    </svg>
  );
}

/** "+96 −41"; a side with nothing on it isn't said. */
export const Lines = ({ added, removed }: { added: number; removed: number }) => (
  <span className="shrink-0 font-mono text-xs tabular-nums">
    {(added > 0 || !removed) && <span className="text-success"><span className="sr-only">added </span><span aria-hidden>+</span>{added.toLocaleString("en")}</span>}
    {added > 0 && removed > 0 && " "}
    {removed > 0 && <span className="text-danger"><span className="sr-only">removed </span><span aria-hidden>−</span>{removed.toLocaleString("en")}</span>}
  </span>
);
