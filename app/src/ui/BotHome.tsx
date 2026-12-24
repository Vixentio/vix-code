import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { BrandMark, BusyRing, Button, FIELD, ICON_TRIGGER, OBJECT, PaneTabs, Select, StateGlyph, SwitchTrack, type PaneTab } from "@vixentio/ui";
import { COMPOSER_BOX, sendClass } from "./Composer.tsx";
import {
  ArrowUp, BookOpen, CalendarClock, Check, NotebookPen, ChevronDown, Circle, CircleAlert, CirclePause, CirclePlay, Gauge, House, Info, Lightbulb,
  MessagesSquare, MoonStar, Play, Plug, Search, Settings2, Square, ThumbsDown, ThumbsUp, Trash2, TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  botCharacter, capFor, chatRows, clockWord, conversation, formOf, formProblem, homeStateLine, LIMITS, openSuggestions, outcomeWord, readSources, readWords, recentRuns, ringOf,
  scheduleRows, setupSteps, shortAge, type ConversationItem, whenWord, type BotForm, type BotTexts, type BotMessage, type BotSchedule,
  type Cadence, type LocalBot, runningWord,
} from "../model/localBots.ts";
import { agentName, DEFAULT_AGENT } from "../model/agents.ts";
import { writtenBy } from "../model/botAgents.ts";
import { actionWord, suggestionStates, unanswered } from "../model/botChat.ts";
import { skipSwitchWords, unchangedLine } from "../model/botMemory.ts";
import { summariseRequest } from "../model/request.ts";
import type { BotTab } from "../store.ts";
import { useAgents } from "./AgentPicker.tsx";
import { BotAgentLine, BotAgentPicker, BotModelPicker } from "./BotAgent.tsx";
import { Answer, Asked, ChatComposer } from "./BotChat.tsx";
import { BotConnectors, SOURCE_ICONS } from "./BotConnectors.tsx";
import { MemoryTab, SwitchLine } from "./BotMemory.tsx";
import { useAvatarField } from "./AvatarPicker.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { Markdown } from "./Markdown.tsx";
import { TalkLoading } from "./PageLoading.tsx";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MINUTES = [0, 15, 30, 45];
const CAPS = Array.from({ length: LIMITS.cap }, (_, i) => i + 1);
const TIMES = HOURS.map((h) => clockWord(h, 0));
const CADENCE_WORDS: Record<Cadence, string> = { manual: "When I ask", hourly: "Every hour", daily: "Daily", weekdays: "Weekdays" };
const WELL = "rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control";
export const UPDATE_ENGINE = "Update the engine to use bots on this computer.";

/** A local bot's picture, with its state's ring; `plain` leaves the ring out where a word beside it already says the
 *  state (the palette's 16 px rows, where a ring boxes the picture in). */
export function LocalFace({ bot, size, label, plain = false }: { bot: LocalBot; size: number; label?: string; plain?: boolean }) {
  return <BotAvatar character={botCharacter(bot.face)} size={size} ring={plain ? undefined : ringOf(bot)} label={label} className="shrink-0" />;
}

/**
 * A bot's home (design § 20.5): its conversation (messages, the person's notes, quiet runs as one-line markers, a
 * composer that saves a note) beside a panel with Home, Connectors (what it reads), Chats and Settings. Run now and Stop are the panel's first icon button (and Run now, before its first message, the setup list's). What a bot
 * wrote is rendered only through the safe Markdown component; nothing it says opens, installs or sends anything.
 */
export function BotHome({ id, tab = "home" }: { id: string; tab?: BotTab }) {
  const [state, store] = useStore();
  const { localBots } = state;
  const available = state.engine.features?.bots === "available";
  const bot = localBots.list.find((b) => b.id === id) ?? null;

  useEffect(() => {
    if (available && bot) void store.localBots.open(id);
  }, [available, id, !!bot, store]);

  if (!available) return <Empty>{state.engine.state === "ready" ? UPDATE_ENGINE : "Waiting for the engine…"}</Empty>;
  if (!bot) {
    if (localBots.loadedAt === null) return <section className="h-full bg-surface-content px-8 pt-16"><TalkLoading label="Reading your bots…" className="mx-auto max-w-[720px]" /></section>;
    return <Empty>{localBots.failure ?? "This bot isn’t on this computer any more."}</Empty>;
  }
  // An older engine keeps no memory: the tab isn't there, and an address that names it opens Home.
  const tabs = state.engine.features?.botMemory === "available" ? PANEL_TABS : PANEL_TABS.filter((t) => t.value !== "memory");
  const shown = tabs.find((t) => t.value === tab) ?? tabs[0]!;
  return (
    <section aria-label={bot.name} className="flex h-full min-h-0 bg-surface-content">
      <Conversation bot={bot} />
      <aside aria-label={`${bot.name} details`} className="flex w-[clamp(300px,34%,400px)] shrink-0 flex-col border-l border-hairline">
        <PaneTabs label="Bot panel" value={shown.value} tabs={tabs} drag icons named onChange={(next) => store.show({ kind: "bot", id, tab: next })} />
        <div role="tabpanel" aria-label={shown.label} className="min-h-0 flex-1 overflow-auto px-3 pt-4 pb-10">
          {shown.value === "home" ? <HomeTab bot={bot} /> : shown.value === "sources" ? <BotConnectors key={bot.id} bot={bot} /> : shown.value === "chats" ? <ChatsTab bot={bot} />
            : shown.value === "memory" ? <MemoryTab key={bot.id} bot={bot} /> : <SettingsTab key={bot.id} bot={bot} />}
        </div>
      </aside>
    </section>
  );
}

// Icons, the chosen one named. "Connectors" is what a bot can reach (the `sources` view).
const PANEL_TABS: PaneTab<BotTab>[] = [
  { value: "home", label: "Home", icon: <House size={14} aria-hidden className="shrink-0" /> },
  { value: "sources", label: "Connectors", icon: <Plug size={14} aria-hidden className="shrink-0" /> },
  { value: "chats", label: "Chats", icon: <MessagesSquare size={14} aria-hidden className="shrink-0" /> },
  { value: "memory", label: "Memory", icon: <NotebookPen size={14} aria-hidden className="shrink-0" /> },
  { value: "settings", label: "Settings", icon: <Settings2 size={14} aria-hidden className="shrink-0" /> },
];

const intoView = (at: HTMLElement | null) => at?.scrollIntoView({ block: "nearest" });

// The answer to the last control, under the strip: a limit reached reads as a plain notice, something the person can
// fix asks them (the warning mark), and red is kept for what failed.
function Said({ word, tone }: { word: string; tone: string }) {
  const [Icon, mark, text] = tone === "failed" ? [CircleAlert, "text-danger", "text-danger"]
    : tone === "needs-you" ? [TriangleAlert, "text-warning", "text-fg"] : [Info, "text-fg-tertiary", "text-fg-secondary"];
  return (
    <p role="status" className={`flex items-start gap-2 border-b border-hairline px-5 py-2 text-xs ${text}`}>
      <Icon size={13} aria-hidden className={`mt-px shrink-0 ${mark}`} />{word}
    </p>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <section className="flex h-full items-center justify-center bg-surface-content px-8"><p className="max-w-[48ch] text-center text-fg-secondary">{children}</p></section>;
}

/** Run now, or Stop while it runs: the home panel's first icon button. */
function useRunAction(bot: LocalBot) {
  const [state, store] = useStore();
  const pending = !!state.localBots.pending[bot.id];
  return bot.state === "running"
    ? { label: "Stop", title: "Stop", Icon: Square, disabled: pending, run: () => void store.localBots.stop(bot.id) }
    : { label: "Run now", title: `Runs today: ${bot.runsToday} of ${bot.dailyCap}`, Icon: Play, disabled: pending, run: () => void store.localBots.run(bot.id) };
}

function Conversation({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const { localBots } = state;
  // Another agent's name comes from this computer's list.
  useAgents(bot.agent !== DEFAULT_AGENT);
  const now = Date.now();
  const thread = localBots.messages[bot.id];
  const runs = useMemo(() => recentRuns(bot, thread?.items ?? [], localBots.observed[bot.id] ?? [], 20),
    [bot, thread?.items, localBots.observed[bot.id]]);
  const items = useMemo(() => conversation(thread?.items ?? [], runs, agentName(bot.agent, state.agents)), [thread?.items, runs, bot.agent, state.agents]);
  const header = homeStateLine(bot, now);
  const said = localBots.said[bot.id];
  const end = useRef<HTMLDivElement>(null);
  // Also when the last message moves on: working, answered, or why not.
  const last = items[items.length - 1];
  const moved = last?.kind === "message" ? last.message.state : null;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
    // An answer taller than the pane is read from its beginning.
    const answer = last?.kind === "message" && last.message.kind === "answer" ? end.current?.previousElementSibling : null;
    const pane = end.current?.closest("[role=tabpanel]");
    if (answer && pane && answer.getBoundingClientRect().top < pane.getBoundingClientRect().top) answer.scrollIntoView({ block: "start" });
  }, [items.length, moved]);
  const chat = state.engine.features?.botChat === "available";
  // A message that arrives while the conversation is open is announced once, politely; the ones there when it opened
  // aren't.
  const latest = [...(thread?.items ?? [])].reverse().find((m) => m.from !== "person")?.id ?? null;
  const seen = useRef<{ bot: string; id: string | null } | null>(null);
  const [arrived, setArrived] = useState("");
  useEffect(() => {
    if (thread?.loading && !thread.items.length) return;
    if (seen.current?.bot === bot.id && latest && latest !== seen.current.id) setArrived(`${bot.name} wrote to you`);
    if (seen.current?.bot !== bot.id) setArrived("");
    seen.current = { bot: bot.id, id: latest };
  }, [bot.id, bot.name, latest, thread?.loading, thread?.items.length]);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <PaneTabs label={`${bot.name}’s views`} value="conversation" onChange={() => undefined} drag
        tabs={[{ value: "conversation", label: bot.name, title: `${bot.name} · ${header.word}`, busy: (bot.state === "running" && !bot.queued) || !!bot.answering,
          icon: <LocalFace bot={bot} size={16} plain /> }]} />
      {/* The state lives in the panel's top line; a change is said once here, wherever the panel is. */}
      <p role="status" className="sr-only">{`${bot.name}: ${header.word}`}</p>
      <p role="status" className="sr-only">{arrived}</p>
      {said && <Said word={said.word} tone={said.tone} />}
      {/* The top edge fades, so a row half scrolled under the strip reads as scrolled, not cut. */}
      <div role="tabpanel" aria-label={bot.name} className="min-h-0 flex-1 overflow-auto px-8 pt-3 pb-8 [mask-image:linear-gradient(to_bottom,transparent,black_24px)]">
        <div className="mx-auto flex max-w-[720px] flex-col">
          {thread?.more && (
            <Button size="sm" variant="plain" className="mt-4 self-center" disabled={thread.loading} onClick={() => void store.localBots.older(bot.id)}>
              Show earlier messages
            </Button>
          )}
          {thread?.error && <p role="alert" className="mt-4 text-danger">{thread.error}</p>}
          {!thread || (thread.loading && !thread.items.length) ? <TalkLoading label="Reading its messages…" className="mt-8" />
            : !items.length ? <Setup bot={bot} />
            : items.map((item) => item.kind === "marker"
              ? <p key={`m${item.at}`} data-chat={`m${item.at}`} tabIndex={-1} className="mt-6 flex min-h-7 scroll-mt-4 items-center gap-2.5 text-[13px] text-fg-secondary outline-none">
                  <span className="flex size-3.5 items-center justify-center"><StateGlyph kind={outcomeWord(item.outcome).tone} /></span>{item.text}
                </p>
              : item.message.kind === "answer" ? <Answer key={item.message.id} bot={bot} message={item.message} now={now} />
              : item.message.kind === "say" || item.message.kind === "do" ? <Asked key={item.message.id} bot={bot} message={item.message} now={now} />
              : item.message.from === "person"
                ? <Note key={item.message.id} message={item.message} now={now} />
                : <Digest key={item.message.id} bot={bot} message={item.message} now={now} />)}
          <div ref={end} />
        </div>
      </div>
      {chat ? <ChatComposer key={bot.id} bot={bot} /> : <NoteComposer bot={bot} />}
    </div>
  );
}

/**
 * A bot that hasn't written yet: its face and name, then a short setup list built from its own settings (made, what it
 * reads, when it runs, its first message) with Run now, and what a run may and may not do.
 */
function Setup({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const action = useRunAction(bot);
  const steps = setupSteps(bot);
  return (
    <div className="mt-20 flex flex-col items-center text-center">
      <LocalFace bot={bot} size={48} />
      <h2 className="title-section mt-3">{bot.name}</h2>
      <p className="mt-0.5 max-w-[52ch] text-[13px] text-fg-secondary">{bot.purpose.trim() || "Your new bot"} · runs with {agentName(bot.agent, state.agents)}</p>
      <ul aria-label="Setting up" className={`${OBJECT} mt-5 w-[min(340px,100%)] px-1.5 py-1.5 text-left`}>
        {steps.map((step) => (
          <li key={step.key} className="flex min-h-8 items-center gap-2.5 px-2 text-[13px]">
            <span className="flex size-4 shrink-0 items-center justify-center">
              {step.state === "done" ? <Check size={14} aria-hidden className="text-fg-secondary" />
                : step.state === "working" ? <BusyRing className="size-3" /> : <Circle size={12} aria-hidden className="text-fg-tertiary" />}
            </span>
            <span className={`min-w-0 flex-1 truncate ${step.state === "todo" ? "text-fg-secondary" : "text-fg"}`}>{step.word}</span>
            <span className="sr-only">{step.state === "done" ? "done" : step.state === "working" ? "in progress" : "not yet"}</span>
            {step.key === "reads" && step.state === "todo" && (
              <Button size="sm" variant="plain" className="-mr-1 shrink-0" onClick={() => store.show({ kind: "bot", id: bot.id, tab: "sources" })}>Connectors</Button>
            )}
            {step.key === "first" && step.state === "todo" && (
              <Button size="sm" variant="plain" className="-mr-1 shrink-0" disabled={action.disabled} onClick={action.run} title={action.title}><Play size={11} aria-hidden />Run now</Button>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-4 max-w-[48ch] text-xs leading-4 text-fg-tertiary">It reads only what this computer is already signed in to, and it can’t change, send or merge anything.</p>
    </div>
  );
}

function Digest({ bot, message, now }: { bot: LocalBot; message: BotMessage; now: number }) {
  const [state, store] = useStore();
  const { read, missed } = readWords(message.read);
  const chips = readSources(message.read);
  const by = writtenBy(message, state.agents);
  const started = (state.localBots.started[bot.id] ?? []).map((s) => s.suggestion);
  const chat = state.engine.features?.botChat === "available";
  const states = suggestionStates(state.localBots.messages[bot.id]?.items ?? []);
  const when = whenWord(message.at, now);
  return (
    <article aria-label={`${bot.name}, ${when}`} data-chat={message.id} tabIndex={-1} className="mt-8 scroll-mt-4 outline-none">
      <p className="mb-2 text-xs text-fg-tertiary"><time dateTime={new Date(message.at).toISOString()}>{when}</time>{by && ` · ${by}`}</p>
      <Markdown text={message.text} known={message.addresses} className="text-[14px] leading-6" />
      {message.suggestions.length > 0 && (
        <ul aria-label="Suggestions" className="mt-4 flex flex-col gap-2">
          {message.suggestions.map((suggestion, index) => {
            const key = `${message.id}:${index}`;
            const begun = started.includes(key);
            const done = begun || states[key] === "done";
            const word = begun ? "Started" : states[key] === "done" ? "Answered" : states[key] === "working" ? "Working on it…" : null;
            return (
              <li key={index} className={`${OBJECT} flex min-h-11 items-center gap-3 pr-2 pl-3.5`}>
                {done ? <Check size={14} aria-hidden className="shrink-0 text-fg-tertiary" /> : <Lightbulb size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
                <span className={`min-w-0 flex-1 truncate text-[13px] ${done ? "text-fg-secondary" : ""}`} title={suggestion.text}>{suggestion.title}</span>
                {word ? <span className="shrink-0 px-2 text-xs text-fg-tertiary">{word}</span>
                  : chat ? <Button size="sm" className="shrink-0" aria-label={`${actionWord(suggestion.kind)}: ${suggestion.title}`}
                    onClick={() => void store.localBots.act(bot.id, message.id, index)}>{actionWord(suggestion.kind)}</Button>
                  : <Button size="sm" className="shrink-0" aria-label={`Start a request: ${suggestion.title}`}
                    onClick={() => store.startFromSuggestion(bot.id, message.id, index, suggestion)}>Start a request…</Button>}
              </li>
            );
          })}
        </ul>
      )}
      <footer className="mt-3 flex min-h-7 flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-fg-secondary">
        {read && (
          <span className="flex flex-wrap items-center gap-1.5" title={read}>
            <BookOpen size={14} aria-hidden className="shrink-0 text-fg-tertiary" /><span>Read</span>
            {chips.map(({ kind, word, brand }) => {
              const Icon = SOURCE_ICONS[kind];
              return (
                <span key={word} className="inline-flex h-6 items-center gap-1.5 rounded-control border border-edge px-1.5 text-xs text-fg">
                  {brand ? <BrandMark kind={brand} size={12} className="text-fg-secondary" /> : <Icon size={12} aria-hidden className="shrink-0 text-fg-tertiary" />}{word}
                </span>
              );
            })}
          </span>
        )}
        {/* No leading dot: in a narrow column the note wraps to its own line, where a dot would start it. */}
        {missed.map((word) => <span key={word} className="ml-1 text-xs text-fg-tertiary">{word}</span>)}
        <span className="ml-auto flex items-center gap-0.5">
          <RateButton active={message.useful === true} label="Useful" onClick={() => void store.localBots.rate(bot.id, message.id, message.useful === true ? null : true)}>
            <ThumbsUp size={12} />
          </RateButton>
          <RateButton active={message.useful === false} label="Not useful" onClick={() => void store.localBots.rate(bot.id, message.id, message.useful === false ? null : false)}>
            <ThumbsDown size={12} />
          </RateButton>
        </span>
      </footer>
    </article>
  );
}

function RateButton({ active, label, onClick, children }: { active: boolean; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={active} aria-label={label} title={label} onClick={onClick}
      className={`flex h-6 items-center gap-1 rounded-control px-1.5 text-xs hover:bg-hover ${active ? "text-fg" : "text-fg-tertiary"}`}>
      {children}<span className={active ? "" : "sr-only"}>{label}</span>
    </button>
  );
}

/** The person's note: a quiet bubble at the right, the conversation's own shape; who and when are its name and title. */
function Note({ message, now }: { message: BotMessage; now: number }) {
  const when = whenWord(message.at, now);
  return (
    <article aria-label={`Your note, ${when}`} title={`Your note · ${when}`} className={`${OBJECT} mt-8 ml-auto max-w-[80%] px-3.5 py-2.5`}>
      <p className="text-[14px] leading-6 whitespace-pre-wrap">{message.text}</p>
    </article>
  );
}

/** The window's composer shape: one box, the text, and the round Save note button at its right; one muted line under. */
function NoteComposer({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const [text, setText] = useState("");
  const busy = !!state.localBots.pending[bot.id];
  const save = async () => {
    if (text.trim() && (await store.localBots.note(bot.id, text))) setText("");
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void save();
    }
  };
  const ready = !busy && !!text.trim();
  return (
    <div className="shrink-0 px-8 pt-2 pb-4">
      <div className={`${COMPOSER_BOX} mx-auto flex max-w-[720px] flex-col`}>
        <textarea aria-label={`Note for ${bot.name}`} rows={2} maxLength={LIMITS.note} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
          placeholder={`Tell ${bot.name} what you want more or less of…`}
          className="min-h-16 resize-none bg-transparent px-4 pt-3.5 text-[14px] leading-[22px] text-fg outline-none placeholder:text-fg-tertiary" />
        <div className="flex items-center justify-end px-2 pb-2">
          <button type="button" aria-label="Save note" title="Save note (Return)" disabled={!ready} onClick={() => void save()}
            className={sendClass(ready)}>
            <ArrowUp size={16} strokeWidth={2.25} aria-hidden />
          </button>
        </div>
      </div>
      <p className="mx-auto mt-2 max-w-[720px] px-1 text-xs text-fg-tertiary">Kept as your preference for its next runs. Nothing is sent anywhere.</p>
    </div>
  );
}

// ---- Home ----------------------------------------------------------------------------------------------------------

const RUNS_SHOWN = 5;
const AGE = "shrink-0 font-mono text-[11px] text-fg-tertiary tabular-nums";

function HomeTab({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const now = Date.now();
  const messages = state.localBots.messages[bot.id]?.items ?? [];
  const started = state.localBots.started[bot.id] ?? [];
  const chat = state.engine.features?.botChat === "available";
  const talking = messages.some(unanswered);
  const suggested = openSuggestions(messages, started.map((s) => s.suggestion));
  const requests = started.map((s) => state.requests[s.request]).filter((r) => !!r).reverse();
  const runs = useMemo(() => recentRuns(bot, messages, state.localBots.observed[bot.id] ?? [], 20), [bot, messages, state.localBots.observed[bot.id]]);
  const [allRuns, setAllRuns] = useState(false);
  const line = homeStateLine(bot, now);
  const unchanged = unchangedLine(bot, now);
  const action = useRunAction(bot);
  const busy = !!state.localBots.pending[bot.id];
  const settings = () => store.show({ kind: "bot", id: bot.id, tab: "settings" });
  const shownRuns = allRuns ? runs : runs.slice(0, RUNS_SHOWN);
  return (
    <>
      <div className="flex items-center gap-3 px-1">
        <LocalFace bot={bot} size={56} />
        <div className="min-w-0 flex-1">
          {/* The name shares its line with three quiet icon buttons; the state line under it has the column's whole width. */}
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="title-section min-w-0 flex-1 truncate" title={bot.name}>{bot.name}</h2>
            <div className="-my-1 -mr-1 flex shrink-0 items-center gap-0.5">
              <Tooltip content={action.title === action.label ? action.label : `${action.label} · ${action.title}`}><button type="button" className={ICON_TRIGGER} aria-label={action.label}
                disabled={action.disabled} onClick={action.run}><action.Icon size={15} aria-hidden /></button></Tooltip>
              <Tooltip content={bot.enabled ? "Pause its schedule: it runs only when you press Run now" : "Resume its schedule"}><button type="button" className={ICON_TRIGGER} aria-label={bot.enabled ? "Pause its schedule" : "Resume its schedule"}
                disabled={busy}
                onClick={() => void store.localBots.save({ ...formOf(bot), enabled: !bot.enabled })}>
                {bot.enabled ? <CirclePause size={15} aria-hidden /> : <CirclePlay size={15} aria-hidden />}
              </button></Tooltip>
              <Tooltip><button type="button" className={ICON_TRIGGER} aria-label="Settings" onClick={settings}><Settings2 size={15} aria-hidden /></button></Tooltip>
            </div>
          </div>
          <p className="mt-1 flex min-w-0 items-start gap-1.5 text-xs leading-4 text-fg-secondary" title={line.word}>
            <span className="flex h-4 shrink-0 items-center">{bot.state === "running" && !bot.queued ? <BusyRing className="size-3" /> : <StateGlyph kind={line.tone} />}</span>
            <span className="min-w-0">{line.word}</span>
          </p>
          {unchanged && <p className="mt-0.5 pl-4 text-xs leading-4 text-fg-tertiary" title="Nothing it reads changed, so no agent ran. Run now always runs it.">{unchanged}</p>}
        </div>
      </div>
      {bot.state === "running" && (
        <Group title="In progress">
          <Row titleText={bot.queued ? undefined : runningWord(bot)} glyph={bot.queued ? <StateGlyph kind="waiting" /> : <BusyRing className="size-3" />} end={bot.queued ? undefined : "now"}>
            {bot.queued ? "Waiting to run" : runningWord(bot)}
          </Row>
        </Group>
      )}
      {talking && (
        <Group title="Conversation"><Row glyph={<BusyRing className="size-3" />} end="now">Answering you</Row></Group>
      )}
      {suggested.length > 0 && (
        <Group title="Suggested">
          {suggested.slice(0, 6).map(({ message, index, suggestion }) => (
            <Row key={`${message}:${index}`} glyph={<StateGlyph kind="draft" />} titleText={suggestion.text}
              end={chat
                ? <Button size="sm" variant="plain" className="-mr-1 shrink-0" title={actionWord(suggestion.kind)} aria-label={`${actionWord(suggestion.kind)}: ${suggestion.title}`}
                  onClick={() => void store.localBots.act(bot.id, message, index)}>{actionWord(suggestion.kind, true)}</Button>
                : // The side pane is narrow: the suggestion keeps the room, and the button says the rest to a reader.
                <Button size="sm" variant="plain" className="-mr-1 shrink-0" title="Start a request from this suggestion" aria-label={`Start a request: ${suggestion.title}`}
                  onClick={() => store.startFromSuggestion(bot.id, message, index, suggestion)}>Start…</Button>
              }>
              {suggestion.title}
            </Row>
          ))}
        </Group>
      )}
      <Group title="Recent runs">
        {runs.length ? shownRuns.map((run) => {
          const word = outcomeWord(run.outcome);
          return <Row key={`${run.at}:${run.outcome}`} glyph={<StateGlyph kind={word.tone} />} end={shortAge(run.at, now)} titleText={whenWord(run.at, now)}>{word.word}</Row>;
        }) : <li className="flex min-h-9 items-center px-1 pl-7 text-[13px] text-fg-tertiary">No runs yet.</li>}
        {runs.length > RUNS_SHOWN && (
          <li><Button size="sm" variant="plain" className="ml-5" aria-expanded={allRuns} onClick={() => setAllRuns(!allRuns)}>
            {allRuns ? "Show fewer" : `Show ${runs.length - RUNS_SHOWN} more`}
          </Button></li>
        )}
      </Group>
      {requests.length > 0 && (
        <Group title="Requests it started">
          {requests.slice(0, 6).map((request) => {
            const word = summariseRequest(request!).state;
            const title = requestTitle(request!);
            return (
              <Row key={request!.id} glyph={<StateGlyph kind={word.tone} />} end={shortAge(request!.createdAt, now)} label={`${title}, ${word.word}`}
                titleText={`${title} · ${word.word}`} onClick={() => store.show({ kind: "thread", id: request!.id })}>
                {title}
              </Row>
            );
          })}
        </Group>
      )}
      <Group title="Schedule">
        {scheduleRows(bot).map((row, index) => (
          <Row key={row.label} glyph={[<CalendarClock key="c" size={14} aria-hidden />, <MoonStar key="m" size={14} aria-hidden />, <Gauge key="g" size={14} aria-hidden />][index]}
            end={row.value} label={`${row.label}: ${row.value}. Change it in Settings`} onClick={settings}>
            {row.label}
          </Row>
        ))}
      </Group>
    </>
  );
}

/** A group of the home panel: a small muted heading that folds it, then its rows. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(true);
  const list = useId();
  return (
    <section aria-label={title} className="mt-6">
      <h3>
        <button type="button" aria-expanded={open} aria-controls={list} onClick={() => setOpen(!open)}
          className="flex h-7 items-center gap-1.5 rounded-control pr-1.5 pl-1 text-xs font-medium text-fg-secondary hover:text-fg">
          <ChevronDown size={12} aria-hidden className={`shrink-0 transition-transform duration-150 ${open ? "" : "-rotate-90"}`} />{title}
        </button>
      </h3>
      {open && <ul id={list} className="mt-0.5">{children}</ul>}
    </section>
  );
}

/** A row of the home panel: a state glyph or icon, a title, and at the right an age, a value or one quiet button. */
function Row({ glyph, end, children, onClick, label, titleText }: {
  glyph: ReactNode; end?: ReactNode; children: ReactNode; onClick?: () => void; label?: string; titleText?: string;
}) {
  const body = (
    <>
      <span className="flex size-4 shrink-0 items-center justify-center text-fg-tertiary">{glyph}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{children}</span>
      {typeof end === "string" ? <span className={AGE}>{end}</span> : end}
    </>
  );
  return (
    <li title={titleText}>
      {onClick
        ? <button type="button" aria-label={label} onClick={onClick} className="flex min-h-9 w-full items-center gap-2.5 rounded-row px-1 text-left hover:bg-hover">{body}</button>
        : <div className="flex min-h-9 items-center gap-2.5 px-1">{body}</div>}
    </li>
  );
}

/** Cadence, hour, quiet hours and the daily cap, each saved as soon as it changes. */
function ScheduleEditor({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const busy = !!state.localBots.pending[bot.id];
  const save = (change: Partial<BotForm>) => void store.localBots.save({ ...formOf(bot), ...change });
  const schedule = (change: Partial<BotSchedule>) => save({ schedule: { ...bot.schedule, hour: bot.schedule.hour ?? 9, minute: bot.schedule.minute ?? 0, ...change } });
  const { cadence } = bot.schedule;
  return (
    <section aria-label="Schedule" className="px-1">
      <h2 className="mb-1 text-xs font-medium text-fg-secondary">Schedule</h2>
      <Field label="Runs">
        <Select label="Runs" disabled={busy} value={cadence} onChange={(c) => save({
          dailyCap: capFor(c, bot.dailyCap), schedule: { ...bot.schedule, cadence: c, hour: bot.schedule.hour ?? 9, minute: bot.schedule.minute ?? 0 },
        })}
          options={(Object.keys(CADENCE_WORDS) as Cadence[]).map((c) => ({ value: c, label: CADENCE_WORDS[c] }))} />
      </Field>
      {(cadence === "daily" || cadence === "weekdays") && (
        <Field label="At">
          <Select label="Hour" width="min-w-16" className="tabular-nums" disabled={busy} value={bot.schedule.hour ?? 9} onChange={(hour) => schedule({ hour })}
            options={HOURS.map((h) => ({ value: h, label: String(h).padStart(2, "0") }))} />
          <span className="text-fg-tertiary">:</span>
          <Select label="Minute" width="min-w-16" className="tabular-nums" disabled={busy} value={bot.schedule.minute ?? 0} onChange={(minute) => schedule({ minute })}
            options={[...new Set([...MINUTES, bot.schedule.minute ?? 0])].sort((a, b) => a - b).map((m) => ({ value: m, label: String(m).padStart(2, "0") }))} />
        </Field>
      )}
      {cadence === "hourly" && (
        <Field label="Minute">
          <Select label="Minute" width="min-w-16" className="tabular-nums" disabled={busy} value={bot.schedule.minute ?? 0} onChange={(minute) => schedule({ minute })}
            options={[...new Set([...MINUTES, bot.schedule.minute ?? 0])].sort((a, b) => a - b).map((m) => ({ value: m, label: `:${String(m).padStart(2, "0")}` }))} />
        </Field>
      )}
      <Field label="Quiet hours">
        <Select label="Quiet from" width="min-w-20" className="tabular-nums" disabled={busy} value={bot.quiet.from} onChange={(from) => save({ quiet: { ...bot.quiet, from } })}
          options={[...new Set([...TIMES, bot.quiet.from])].sort().map((t) => ({ value: t, label: t }))} />
        <span className="text-fg-tertiary">to</span>
        <Select label="Quiet to" width="min-w-20" className="tabular-nums" disabled={busy} value={bot.quiet.to} onChange={(to) => save({ quiet: { ...bot.quiet, to } })}
          options={[...new Set([...TIMES, bot.quiet.to])].sort().map((t) => ({ value: t, label: t }))} />
      </Field>
      <Field label="Daily cap">
        <Select label="Daily cap" disabled={busy} value={bot.dailyCap} onChange={(dailyCap) => save({ dailyCap })}
          options={CAPS.map((n) => ({ value: n, label: `${n} ${n === 1 ? "run" : "runs"}` }))} />
        <span className="text-xs text-fg-tertiary">{bot.runsToday} today</span>
      </Field>
      {cadence !== "manual" && state.engine.features?.botMemory === "available" && (
        <div className="mt-2 border-t border-hairline pt-3">
          <SwitchLine name="Skip when nothing changed" on={!!bot.skipUnchanged} words={skipSwitchWords(bot)} disabled={busy} onToggle={(skipUnchanged) => save({ skipUnchanged })} />
          <p className="mt-1.5 text-xs leading-4 text-fg-tertiary">It compares what it reads with its last run, without an agent. A skipped run doesn’t count toward the cap. It still runs at
            least once a day, and whenever it can’t tell.</p>
        </div>
      )}
      <p className="mt-2 text-xs text-fg-tertiary">Times are this computer’s. A run missed while Vix Code was closed happens once at the next launch, outside quiet hours.</p>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex min-h-9 items-center gap-2"><span className="w-24 shrink-0 text-fg-secondary">{label}</span>{children}</div>;
}

// ---- Chats ---------------------------------------------------------------------------------------------------------

/** Its runs as chats, newest first: what it said first, or what the run came to; choosing one brings it into view. */
function ChatsTab({ bot }: { bot: LocalBot }) {
  const [state] = useStore();
  const [query, setQuery] = useState("");
  const now = Date.now();
  const thread = state.localBots.messages[bot.id];
  // The same runs the conversation draws (20), so every chat has a place to go to.
  const runs = useMemo(() => recentRuns(bot, thread?.items ?? [], state.localBots.observed[bot.id] ?? [], 20),
    [bot, thread?.items, state.localBots.observed[bot.id]]);
  const items: ConversationItem[] = useMemo(() => conversation(thread?.items ?? [], runs, agentName(bot.agent, state.agents)), [thread?.items, runs, bot.agent, state.agents]);
  const rows = chatRows(items, query);
  const reveal = (key: string) => {
    const at = document.querySelector<HTMLElement>(`[data-chat="${CSS.escape(key)}"]`);
    at?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    at?.focus({ preventScroll: true });
  };
  return (
    <section aria-label="Chats" className="px-1">
      <label className={`${OBJECT} flex h-8 items-center gap-2 bg-surface-content px-2.5 focus-within:border-control`}>
        <Search size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search its chats" placeholder="Search its chats"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
      </label>
      {rows.length ? (
        <ul aria-label="Its runs" className="mt-2">
          {rows.map((row) => (
            <li key={row.key}>
              <button type="button" onClick={() => reveal(row.key)} title={`${whenWord(row.at, now)} · ${row.outcome.word}`}
                className="flex w-full items-start gap-2.5 rounded-row px-1.5 py-2 text-left hover:bg-hover">
                <span className="flex h-5 w-4 shrink-0 items-center justify-center"><StateGlyph kind={row.outcome.tone} /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{row.title}</span>
                    <span className={AGE}>{shortAge(row.at, now)}</span>
                  </span>
                  {row.line && <span className="mt-0.5 block truncate text-xs text-fg-secondary">{row.line}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 px-1 text-xs text-fg-tertiary">
          {query.trim() ? "No chat matches." : "No chats yet. Each run shows here: what it wrote, or that it found nothing new."}
        </p>
      )}
    </section>
  );
}

// ---- Settings ------------------------------------------------------------------------------------------------------

function SettingsTab({ bot }: { bot: LocalBot }) {
  const scheduleHint = useId();
  const [state, store] = useStore();
  const [deleting, setDeleting] = useState(false);
  const busy = !!state.localBots.pending[bot.id];
  // Choices save as soon as they're made, like the schedule above. Typed words wait for Save, kept when another tab is opened.
  const saved = formOf(bot);
  const form: BotForm = { ...saved, ...state.localBots.drafts[bot.id] };
  const problem = formProblem(form, state.projects, state.agents);
  const changed = form.name !== saved.name || form.purpose !== saved.purpose || form.instructions !== saved.instructions;
  const type = (change: Partial<BotTexts>) => store.localBots.draft(bot.id, { name: form.name, purpose: form.purpose, instructions: form.instructions, ...change });
  const choose = (change: Partial<BotForm>) => void store.localBots.save({ ...saved, ...change });
  const picture = useAvatarField(botCharacter(form.face), (face) => choose({ face }));
  return (
    <>
    <ScheduleEditor bot={bot} />
    <form aria-label="Bot" className="mt-6 flex flex-col gap-4 border-t border-hairline px-1 pt-5" onSubmit={(e) => { e.preventDefault(); if (!problem) void store.localBots.save(form); }}>
      {/* Its picture beside its name, as New bot has them; the picker opens in place beneath, as wide as the panel. */}
      <div className="flex items-end gap-3">
        {picture.trigger}
        <label className="flex min-w-0 flex-1 flex-col gap-1.5"><span className="text-xs font-medium text-fg-secondary">Name</span>
          <input className={FIELD} value={form.name} maxLength={LIMITS.name} onChange={(e) => type({ name: e.target.value })} />
        </label>
      </div>
      {picture.panel}
      <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-fg-secondary">What it is for</span>
        <input className={FIELD} value={form.purpose} maxLength={LIMITS.purpose} onChange={(e) => type({ purpose: e.target.value })} />
      </label>
      {state.engine.features?.botAgents === "available" && (
        <div role="group" aria-label="Agent and model" className="flex flex-col gap-1.5">
          <div className="grid grid-cols-2 gap-3">
            <div className="flex min-w-0 flex-col gap-1.5"><span className="text-xs font-medium text-fg-secondary">Agent</span>
              <BotAgentPicker value={form} sources={form.sources} choose={choose} /></div>
            <div className="flex min-w-0 flex-col gap-1.5"><span className="text-xs font-medium text-fg-secondary">Model</span>
              <BotModelPicker value={form} choose={choose} disabled={busy} /></div>
          </div>
          <BotAgentLine value={form} sources={form.sources} />
        </div>
      )}
      <label className="flex flex-col gap-1.5"><span className="text-xs font-medium text-fg-secondary">Instructions</span>
        <textarea className={`${WELL} min-h-40 resize-y`} value={form.instructions} maxLength={LIMITS.instructions} onChange={(e) => type({ instructions: e.target.value })} />
        <span className="text-xs text-fg-tertiary">{form.instructions.length.toLocaleString("en-US")} of 4,000</span>
      </label>
      <div className="flex flex-col items-start gap-1.5"><span className="text-xs font-medium text-fg-secondary">Project</span>
        <Select label="Project" mono disabled={busy} value={form.project ?? ""} onChange={(project) => choose({ project: project || null })}
          options={[{ value: "", label: "None" }, ...state.projects.map((p) => ({ value: p.id, label: p.name }))]} />
      </div>
      {/* One name for the switch, whatever its state (aria-checked says that); the sentence beside it describes it. */}
      <button type="button" role="switch" aria-checked={form.enabled} aria-label="Runs on its schedule" aria-describedby={scheduleHint}
        disabled={busy} onClick={() => choose({ enabled: !form.enabled })} className="flex items-center gap-3 text-left">
        <SwitchTrack on={form.enabled} /><span id={scheduleHint}>{form.enabled ? (form.schedule.cadence === "manual" ? "On: runs when you ask" : "On: runs on its schedule") : "Off: runs only when you press Run now"}</span>
      </button>
      {changed && problem && <p className="text-xs text-danger">{problem}</p>}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={!changed || !!problem || busy}>Save</Button>
        {changed && <Button size="sm" variant="plain" onClick={() => store.localBots.draft(bot.id, null)}>Discard</Button>}
        {!deleting && <Button size="sm" variant="plain" className="ml-auto" onClick={() => setDeleting(true)}><Trash2 size={12} />Delete</Button>}
      </div>
      {deleting && (
        // It opens under the button, past the panel's edge in a short window: brought into view.
        <div ref={intoView} role="group" aria-label={`Delete ${bot.name}`} className="flex flex-col gap-2 rounded-row bg-surface-raised px-3 py-2.5">
          <p>Delete {bot.name}? Its messages and your notes go with it. Requests started from its suggestions stay.</p>
          <span className="flex gap-2">
            <Button size="sm" variant="danger" disabled={busy} onClick={() => { setDeleting(false); void store.localBots.remove(bot.id).then(() => store.show({ kind: "bots" })); }}>Delete</Button>
            <Button size="sm" onClick={() => setDeleting(false)}>Cancel</Button>
          </span>
        </div>
      )}
    </form>
    </>
  );
}
