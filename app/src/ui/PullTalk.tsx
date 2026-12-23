// The right side of a pull request's page: who is in it, then everything said and done as one conversation, oldest at
// the top and the newest in view, with the box to write in at the bottom. Its order, what is folded and who is an agent
// or a bot are model/pullTalk.ts's; what is sent is the page's own (gh or glab), on the person's press alone.

import { Button, OBJECT } from "@vixentio/ui";
import { ArrowUp, Check, ChevronDown, ChevronRight, CircleDot, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestClosed, UserPlus, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { kindOf, personWords, type Person, type TalkEvent, type TalkItem, type TalkThread } from "../model/pullTalk.ts";
import { shownWords } from "../model/pullWords.ts";
import { COMPOSER_BOX, sendClass } from "./Composer.tsx";
import { Stream } from "./Events.tsx";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import { Ago, Failed, Fold, PullFace, useSend, WELL } from "./PullParts.tsx";
import { useTyped } from "./useTyped.ts";

// MARK: People

const PEOPLE_SHOWN = 6;
const DECISION_LOOK = { approved: "text-success", changes: "text-danger", waiting: "text-warning" } as const;

export function PeopleSection({ people, ask }: {
  people: readonly Person[];
  /** Asking for a review: null once it can't be reviewed any more. */
  ask: { label: string; place: string; send: (names: string[]) => Promise<void>; after: () => Promise<void> } | null;
}) {
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState(false);
  const id = useId();
  const shown = all || people.length <= PEOPLE_SHOWN ? people : people.slice(0, PEOPLE_SHOWN);
  return (
    <section aria-labelledby={id} className="shrink-0 border-b border-hairline px-5 pt-4 pb-3.5">
      <div className="flex min-h-7 items-center">
        <h3 id={id} className="font-medium text-fg">People</h3>
        {ask && (
          <Button size="sm" variant="plain" className="-mr-2 ml-auto" aria-expanded={asking} onClick={() => setAsking(!asking)}><UserPlus size={13} aria-hidden />Ask for a review</Button>
        )}
      </div>
      {asking && ask && <AskForm {...ask} />}
      <ul className={`mt-2 grid grid-cols-2 gap-x-3 gap-y-2.5 ${all ? "max-h-56 overflow-auto" : ""}`}>
        {shown.map((person) => {
          const words = personWords(person);
          return (
            <li key={person.name} className="flex min-w-0 items-center gap-2.5">
              <PullFace {...person} size="md" />
              <span className="min-w-0">
                <span className="block truncate text-[13px] leading-[17px] text-fg" title={person.name}>{person.name}{person.you && <span className="text-fg-tertiary"> (you)</span>}</span>
                {words && <span className={`block truncate text-xs leading-4 ${person.decision && !person.author ? DECISION_LOOK[person.decision] : "text-fg-tertiary"}`}>{words}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {people.length > PEOPLE_SHOWN && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="-ml-1.5 mt-2 flex h-6 items-center rounded-control px-1.5 text-xs text-fg-secondary hover:bg-hover hover:text-fg">
          {all ? "Show fewer" : `Show all ${people.length}`}
        </button>
      )}
    </section>
  );
}

/** Asking more people: on GitHub by login or team, on GitLab by username. */
function AskForm({ label, place, send, after }: { label: string; place: string; send: (names: string[]) => Promise<void>; after: () => Promise<void> }) {
  const [text, setText] = useState("");
  const sender = useSend();
  const names = text.split(/[\s,]+/).map((name) => name.trim()).filter(Boolean);
  const busy = sender.status.state === "sending";
  return (
    <form className="mt-1.5 mb-3" onSubmit={(event) => {
      event.preventDefault();
      if (names.length) void sender.run(async () => { await send(names); setText(""); await after(); });
    }}>
      <div className="flex items-center gap-2">
        <input autoFocus aria-label={label} value={text} onChange={(event) => { setText(event.target.value); sender.reset(); }} placeholder={place} maxLength={400}
          className={`${WELL} h-7 py-0`} disabled={busy} />
        <Button type="submit" disabled={!names.length || busy}>{busy ? "Asking…" : "Ask"}</Button>
      </div>
      <Failed send={sender} className="mt-1" />
      {sender.status.state === "sent" && <p role="status" className="mt-1 text-xs text-fg-secondary">Asked.</p>}
    </form>
  );
}

// MARK: The conversation

type Reply = { place: (to: string) => string; send: (to: string, body: string) => Promise<void> };
interface Talk {
  items: readonly TalkItem[];
  viewer: string | null;
  bots: readonly string[];
  /** Null when nothing more can be said here. */
  reply: Reply | null;
}

export function Conversation({ talk, note, action, box }: { talk: Talk; note?: ReactNode; action?: ReactNode; box: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-7 shrink-0 flex-wrap items-center gap-2 px-5 pt-3">
        <h3 id={id} className="font-medium text-fg">Conversation</h3>
        {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
      </div>
      {talk.items.length ? (
        <Stream>
          <ol className="-mx-1 pt-4 pb-4">
            {talk.items.map((item) => <TalkRow key={item.key} item={item} talk={talk} />)}
          </ol>
        </Stream>
      ) : <p className="flex flex-1 items-center justify-center px-6 text-center text-fg-tertiary">{note ?? "Nobody has said anything yet."}</p>}
      {talk.items.length > 0 && note && <p className="shrink-0 px-5 pb-2 text-xs text-fg-tertiary">{note}</p>}
      {box}
    </section>
  );
}

function TalkRow({ item, talk }: { item: TalkItem; talk: Talk }) {
  switch (item.kind) {
    case "said": return <Bubble item={item} talk={talk} />;
    case "thread": return <ThreadCard item={item} talk={talk} />;
    case "event": return <EventLine item={item} />;
    case "bots": return <BotLine item={item} />;
  }
}

const same = (a: string | null, b: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Someone's message: the person's own at the right, everyone else's beside their face. */
function Bubble({ item, talk }: { item: Extract<TalkItem, { kind: "said" }>; talk: Talk }) {
  const { author, at, follows } = item;
  const mine = same(author, talk.viewer);
  const name = author ?? "Someone";
  const words = <Fold room="message"><Markdown className="selectable md-talk" text={shownWords(item.body)} /></Fold>;
  const answer = item.reply && talk.reply && <ReplyBox label={`Reply to ${name}`} place={talk.reply.place(item.reply)} onSend={(body) => talk.reply!.send(item.reply!, body)} />;
  if (mine) {
    return (
      <li className={`flex flex-col items-end ${follows ? "mt-1" : "mt-5"}`}>
        {!follows && <p className="mb-1 flex items-center gap-1.5 px-1 text-xs"><span className="sr-only">You</span><Ago at={at} /></p>}
        <div className="max-w-[88%] min-w-0 rounded-card rounded-br-[4px] bg-selection px-3.5 py-2">{words}</div>
      </li>
    );
  }
  return (
    <li className={`flex gap-2.5 ${follows ? "mt-1" : "mt-5"}`}>
      <span className="w-6 shrink-0">{!follows && <PullFace name={name} {...kindOf({ bots: [...talk.bots] }, name)} />}</span>
      <div className="min-w-0 max-w-[88%]">
        {follows ? <span className="sr-only">{name}</span> : <p className="mb-1 flex min-w-0 items-center gap-1.5 px-1 text-xs"><span className="truncate font-medium text-fg">{name}</span><Ago at={at} /></p>}
        <div className={`${OBJECT} w-fit max-w-full rounded-tl-[4px] px-3.5 py-2`}>{words}</div>
        {answer}
      </div>
    </li>
  );
}

const EVENTS: Record<TalkEvent, { icon: typeof Check; look: string }> = {
  opened: { icon: GitPullRequest, look: "text-fg-tertiary" }, commits: { icon: GitCommitHorizontal, look: "text-fg-tertiary" }, approved: { icon: Check, look: "text-success" },
  changes: { icon: X, look: "text-danger" }, dismissed: { icon: CircleDot, look: "text-fg-tertiary" }, merged: { icon: GitMerge, look: "text-success" }, closed: { icon: GitPullRequestClosed, look: "text-fg-tertiary" },
};

/** Something that happened, small and in the middle. One commit says what it is; several open. */
function EventLine({ item }: { item: Extract<TalkItem, { kind: "event" }> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { icon: Icon, look } = EVENTS[item.event];
  const one = item.event === "commits" && item.titles.length === 1 ? item.titles[0]! : null;
  const many = !one && item.titles.length > 0;
  const line = <>
    <Icon size={13} strokeWidth={2.25} aria-hidden className={`shrink-0 ${look}`} />
    <span className="min-w-0 truncate" title={one ?? undefined}>{item.who && <span className="font-medium text-fg">{item.who} </span>}{item.words}{one && <> “<InlineMarkdown text={one} compact />”</>}</span>
    {many && <ChevronDown size={12} aria-hidden className={`shrink-0 ${open ? "rotate-180" : ""}`} />}
    <Ago at={item.at} />
  </>;
  const look2 = "flex max-w-full min-w-0 items-center gap-1.5 rounded-full px-2.5 h-6 text-xs text-fg-secondary";
  return (
    <li className="mt-5 flex flex-col items-center">
      {many ? <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={`${look2} hover:bg-hover`}>{line}</button> : <p className={look2}>{line}</p>}
      {many && <ul id={id} hidden={!open} className="mt-1 max-w-full space-y-0.5 text-xs text-fg-tertiary">
        {item.titles.map((title, index) => <li key={index} className="truncate" title={title}><InlineMarkdown text={title} compact /></li>)}
      </ul>}
    </li>
  );
}

/** What bots posted, in one line until it's asked for. */
function BotLine({ item }: { item: Extract<TalkItem, { kind: "bots" }> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const names = item.names.length > 2 ? `${item.names[0]} and ${item.names.length - 1} more bots` : item.names.join(" and ");
  return (
    <li className="mt-5">
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="flex min-h-7 w-full min-w-0 items-center gap-2.5 rounded-row text-left text-xs text-fg-secondary hover:text-fg">
        <PullFace name={item.names[0]!} kind="bot" agent={null} />
        <span className="min-w-0 truncate">{names} · {item.items.length === 1 ? "1 comment" : `${item.items.length} comments`}</span>
        <Ago at={item.at} /><ChevronRight size={13} aria-hidden className={`shrink-0 ${open ? "rotate-90" : ""}`} />
      </button>
      <ul id={id} hidden={!open} className="space-y-1.5 pt-1.5 pl-[34px]">
        {open && item.items.map((each, index) => (
          <li key={index} className={`${OBJECT} px-3.5 py-2`}>
            {item.names.length > 1 && <p className="mb-1 text-xs font-medium text-fg-secondary">{each.author}</p>}
            <Fold room="message"><Markdown className="selectable" text={shownWords(each.body)} /></Fold>
          </li>
        ))}
      </ul>
    </li>
  );
}

const fileOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A comment on the code: the file, the lines it is about, what was said and the answers. Settled ones are one line. */
function ThreadCard({ item, talk }: { item: Extract<TalkItem, { kind: "thread" }>; talk: Talk }) {
  const { thread, reply } = item;
  const settled = thread.resolved ? "Resolved" : thread.outdated ? "Outdated" : null;
  const [open, setOpen] = useState(!settled);
  const id = useId();
  const where = thread.path ? `${fileOf(thread.path)}${thread.line ? `:${thread.line}` : ""}` : settled ? "A discussion" : "";
  const count = thread.comments.length === 1 ? "1 comment" : `${thread.comments.length} comments`;
  const about = <span className={`min-w-0 truncate ${thread.path ? "font-mono text-fg" : ""}`} title={thread.path ?? undefined}>{where}</span>;
  return (
    <li className={`${OBJECT} mt-5 overflow-hidden`}>
      {settled ? (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
          className="flex min-h-9 w-full min-w-0 items-center gap-2 px-3 text-left text-xs text-fg-secondary outline-offset-[-2px] hover:bg-hover">
          {thread.resolved ? <Check size={13} strokeWidth={2.25} aria-hidden className="shrink-0 text-success" /> : <CircleDot size={13} aria-hidden className="shrink-0 text-fg-tertiary" />}
          {about}
          <span className="ml-auto shrink-0">{settled} · {count}</span><ChevronRight size={13} aria-hidden className={`shrink-0 ${open ? "rotate-90" : ""}`} />
        </button>
      ) : where && <p className="flex min-h-9 min-w-0 items-center gap-2 px-3 text-xs text-fg-secondary">{about}</p>}
      <div id={id} hidden={!open}>
        {open && <ThreadBody thread={thread} talk={talk}>
          {reply && talk.reply && <ReplyBox label={thread.path ? `Reply about ${thread.path}` : "Reply"} place={talk.reply.place(reply)} onSend={(body) => talk.reply!.send(reply, body)} />}
        </ThreadBody>}
      </div>
    </li>
  );
}

function ThreadBody({ thread, talk, children }: { thread: TalkThread; talk: Talk; children: ReactNode }) {
  return <>
    {!!thread.code?.length && (
      <pre aria-label="The code it is about" tabIndex={0} className="pull-code selectable border-y border-hairline bg-surface-content py-1 text-fg-secondary">
        {thread.code.map((line, index) => <span key={index} data-mark={line[0]}>{line}</span>)}
      </pre>
    )}
    <ul className={`space-y-3 px-3 pt-2.5 ${children ? "" : "pb-3"} ${thread.path && !thread.code?.length ? "border-t border-hairline" : ""}`}>
      {thread.comments.map((comment, index) => {
        const name = comment.author ?? "Someone";
        return (
          <li key={index} className="flex gap-2.5">
            <PullFace name={name} {...kindOf({ bots: [...talk.bots] }, name)} />
            <div className="min-w-0 flex-1">
              <p className="mb-0.5 flex min-h-5 min-w-0 items-center gap-1.5 text-xs"><span className="truncate font-medium text-fg">{same(name, talk.viewer) ? "You" : name}</span><Ago at={comment.at} /></p>
              <Fold room="message"><Markdown className="selectable" text={shownWords(comment.body)} /></Fold>
            </div>
          </li>
        );
      })}
    </ul>
    {children && <div className="px-3 pt-1 pb-2 pl-[38px]">{children}</div>}
  </>;
}

// MARK: Writing

/** An answer in a thread: what's typed is kept until it's posted. */
function ReplyBox({ place, onSend, label }: { place: string; onSend: (body: string) => Promise<void>; label: string }) {
  const [text, setText] = useTyped(place);
  const [open, setOpen] = useState(!!text);
  const send = useSend();
  const busy = send.status.state === "sending";
  if (!open) return <Button size="sm" variant="plain" aria-label={label} onClick={() => setOpen(true)}>Reply</Button>;
  const go = () => { if (text.trim()) void send.run(async () => { await onSend(text); setText(""); setOpen(false); }); };
  return (
    <form className="mt-1 mb-1 space-y-2" onSubmit={(event) => { event.preventDefault(); go(); }}>
      <textarea aria-label={label} rows={3} autoFocus={!text} value={text} maxLength={20_000} disabled={busy} onKeyDown={(event) => sends(event, go)}
        onChange={(event) => setText(event.target.value)} placeholder="Write a reply" className={`${WELL} min-h-16 resize-y`} />
      <Failed send={send} />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="plain" onClick={() => setOpen(false)}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!text.trim() || busy}>{busy ? "Posting…" : "Reply"}</Button>
      </div>
    </form>
  );
}

/** Everyone who can see the change reads a comment, so Return starts a line and ⌘Return posts. */
function sends(event: KeyboardEvent<HTMLTextAreaElement>, go: () => void) {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
  event.preventDefault();
  go();
}

/** The box at the bottom: a comment on the whole change, as tall as its words up to a point. */
export function TalkBox({ place, label, host, onSend }: { place: string; label: string; host: string; onSend: (body: string) => Promise<void> }) {
  const [text, setText] = useTyped(place);
  const send = useSend();
  const area = useRef<HTMLTextAreaElement>(null);
  const busy = send.status.state === "sending";
  const ready = !busy && !!text.trim();
  const go = () => { if (ready) void send.run(async () => { await onSend(text); setText(""); }); };
  useLayoutEffect(() => {
    const box = area.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 220)}px`;
  }, [text]);
  return (
    <form className="shrink-0 px-4 pt-2 pb-4" onSubmit={(event) => { event.preventDefault(); go(); }}>
      <div className={`${COMPOSER_BOX} flex items-end gap-2 p-1.5 pl-4`}>
        <textarea ref={area} aria-label={label} rows={1} value={text} maxLength={20_000} disabled={busy} onKeyDown={(event) => sends(event, go)}
          onChange={(event) => { setText(event.target.value); if (!busy) send.reset(); }} placeholder={`Comment on ${host}`}
          className="min-h-8 min-w-0 flex-1 resize-none bg-transparent py-[5px] text-[14px] leading-[22px] text-fg outline-none placeholder:text-fg-tertiary disabled:opacity-60" />
        <button type="submit" aria-label={busy ? "Posting…" : "Comment"} title="Comment (⌘Return)" disabled={!ready} className={sendClass(ready)}><ArrowUp size={16} strokeWidth={2.25} aria-hidden /></button>
      </div>
      <Failed send={send} className="mt-1.5 px-1" />
    </form>
  );
}
