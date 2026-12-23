import { BrandMark, BusyRing, Button, OBJECT, StatusDot, SwitchTrack } from "@vixentio/ui";
import { ChevronDown, Plus, RefreshCw, Search } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";

import {
  ACCOUNT_WORDS, accountFits, accountProblem, appsFull, accountsPhase, appCards, appGroups, botsReading, CARD_WORDS, cardControlWords, cardFace, cardUse, connectingWords,
  connectWord, isToolkit, KEY_GUIDES, PLAIN_APPS, toolkitBrand, TOOLKIT_READS, toolkitName, usedByWords, yourCards,
  type AccountSource, type AppCard, type CardUse, type KeyGuide, type ToolkitID,
} from "../model/connectedAccounts.ts";
import { openStripeKeys } from "../ipc.ts";
import { GITHUB_LEAVES_OUT, gitHubCameBackEmpty, LIMITS } from "../model/localBots.ts";
import { FigmaFiles } from "./FigmaFiles.tsx";
import { PlanLine } from "./PlanLine.tsx";
import { TOOLKIT_ICONS } from "./templateIcons.ts";
import { useStore } from "./useStore.ts";

/**
 * Settings and a bot's tab share the list. While a connect is watched, the window coming back (focus, or shown again)
 * reads the list at once; when the view goes away the watch stops.
 */
export function useConnectedAccounts() {
  const [state, store] = useStore();
  const entry = state.localBots.accounts;
  const phase = accountsPhase(entry, !!state.account?.signedIn && !state.localOnly, state.engine.features?.connectors === "available");
  const asking = phase === "loading" && !entry.loading;
  useEffect(() => { if (asking) void store.localBots.accounts(); }, [asking, store]);
  // Also once the watch gave up: the account may have come while the person was still in the browser.
  const waiting = entry.connecting?.state === "waiting" || entry.connecting?.state === "notSeen";
  useEffect(() => {
    if (!waiting) return;
    const back = () => { if (document.visibilityState === "visible") store.localBots.accountsReturned(); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [waiting, store]);
  useEffect(() => () => store.localBots.cancelConnect(), [store]);
  return { entry, phase, problem: accountProblem(entry, phase) };
}

export function AppMark({ toolkit, size }: { toolkit: ToolkitID; size: number }) {
  const brand = toolkitBrand(toolkit);
  const Icon = TOOLKIT_ICONS[toolkit];
  return brand ? <BrandMark kind={brand} size={size} /> : <Icon size={size} aria-hidden className="shrink-0" />;
}

/** Marks that are a filled tile of their own, which their owners ask not to put inside another shape (SOURCES.md). */
const OWN_TILE: readonly ToolkitID[] = ["trello", "confluence", "todoist"];

/** An app's mark on a small raised tile, as an app's icon sits in a list: 28 px in rows, 32 px on a card. A line picture
 *  is as large and as dark as the marks beside it; a mark that is its own tile stands alone, in the same space. */
export function AppTile({ toolkit, large = false }: { toolkit: ToolkitID; large?: boolean }) {
  if (OWN_TILE.includes(toolkit) && toolkitBrand(toolkit)) {
    return (
      <span aria-hidden className={`flex shrink-0 items-center justify-center ${large ? "size-8" : "size-7"}`}>
        <AppMark toolkit={toolkit} size={large ? 26 : 22} />
      </span>
    );
  }
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-control border border-edge bg-surface-raised text-fg ${large ? "size-8" : "size-7"}`}>
      <AppMark toolkit={toolkit} size={large ? 18 : 16} />
    </span>
  );
}

/** Why an answer failed, under the heading. A plan without room is no failure: said quietly, with the way to the plans. */
export function AccountsProblem({ problem, className }: { problem: string; className: string }) {
  const [state] = useStore();
  return state.localBots.accounts.error?.reason === "planLimit" ? <PlanLine line={problem} className={className} />
    : <p role="alert" className={`text-xs text-danger ${className}`}>{problem}</p>;
}

/** Where the cards are: a bot's Connectors tab (its switch), or Settings (which bots read each app). */
export type CardsContext =
  | { kind: "bot"; bot: { id: string; sources: readonly AccountSource[] } }
  | { kind: "settings"; bots: readonly { name: string; sources: readonly AccountSource[] }[]; unknown: string | null };

/** How long a closing panel takes to go (`animate-vx-leave`); at once under Reduce Motion. */
const LEAVE_MS = 150;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Keeps something drawn while it leaves: true while shown, and for `LEAVE_MS` after (not at all under Reduce Motion). */
function usePresence(shown: boolean): boolean {
  const [present, setPresent] = useState(shown);
  useEffect(() => {
    if (shown) {
      setPresent(true);
      return;
    }
    if (reducedMotion()) {
      setPresent(false);
      return;
    }
    const timer = setTimeout(() => setPresent(false), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown || present;
}

/** The words a card's `data-app` finds it by, wherever it sits now. */
const cardOf = (root: HTMLElement | null, app: ToolkitID) => root?.querySelector<HTMLElement>(`[data-app="${app}"] button`) ?? null;

/**
 * The apps, in two parts. Above, the person's own: what is connected, must be connected again, or is still named by this
 * bot. Under it, what can be connected: many apps get a search field and small headings by what they're for, a few one
 * plain grid. In a bot's tab the many are folded, since a bot's switches are what the tab is for. Every card is a mark, a
 * name and one short line, and opens in place, one at a time: an app that isn't connected to what would be read and
 * Connect, a connected one to its switch (a bot's tab) or the bots that read it (Settings) and Disconnect.
 */
export function AppCards({ context, shows = () => true }: { context: CardsContext; shows?: (name: string) => boolean }) {
  const [state, store] = useStore();
  const entry = state.localBots.accounts;
  const connecting = entry.connecting;
  const full = appsFull(entry.list, store.localBots.limits());
  const [open, setOpen] = useState<ToolkitID | null>(null);
  const [query, setQuery] = useState("");
  const [unfolded, setUnfolded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const addId = useId();
  const planId = useId();
  const cards = appCards(entry.list, entry.offered);
  const uses = new Map(cards.map((card) => [card.toolkit, context.kind === "bot" ? cardUse(card, entry.list, context.bot.sources) : null]));
  const mine = yourCards(cards, uses);
  const shown = (card: AppCard) => shows(toolkitName(card.toolkit));
  const yours = mine.filter(shown);
  const left = cards.filter((card) => !mine.includes(card) && shown(card));
  const many = left.length > PLAIN_APPS;
  const folds = many && context.kind === "bot";
  // While searching, what matches is one grid: headings over single cards would scatter it.
  const groups = appGroups(left, many ? query : "");
  const plain = !many ? left : query.trim() ? groups.flatMap((group) => group.cards) : null;
  const Heading = context.kind === "settings" ? "h2" : "h3";
  const Group = context.kind === "settings" ? "h3" : "h4";

  // A card that moves between the parts (connected, disconnected) closes there, and the focus it held goes with it.
  const place = open ? (yours.some((card) => card.toolkit === open) ? "yours" : "left") : null;
  const was = useRef<{ app: ToolkitID; place: string } | null>(null);
  useEffect(() => {
    const before = was.current;
    was.current = open && place ? { app: open, place } : null;
    if (!before || before.app !== open || before.place === place) return;
    was.current = null;
    setOpen(null);
    setQuery("");
    if (document.activeElement === document.body) (cardOf(root.current, open) ?? root.current?.querySelector<HTMLElement>("[data-add]"))?.focus();
  }, [open, place]);

  const item = (card: AppCard) => (
    <AppCardItem key={card.toolkit} card={card} use={uses.get(card.toolkit) ?? null} context={context} expanded={open === card.toolkit} full={full ? planId : null}
      onToggle={() => setOpen((now) => (now === card.toolkit ? null : card.toolkit))} onClose={() => setOpen(null)} />
  );
  // What a connect is doing shows in its card while that is open; otherwise here, above the cards.
  const apart = connecting && !(connecting.toolkit && connecting.toolkit === open && connecting.state !== "connected");
  return (
    <div ref={root} className="@container relative mt-2">
      {apart && <ConnectStatus className="mb-3" />}
      {yours.length > 0 ? <ul className={GRID}>{yours.map(item)}</ul>
        : mine.length === 0 && <p className="px-0.5 text-[13px] text-fg-secondary">{ACCOUNT_WORDS.none}</p>}
      {left.length > 0 && (
        <section aria-labelledby={addId} className={context.kind === "settings" ? "mt-9" : "mt-5"}>
          {folds ? (
            <h3>
              <button type="button" data-add aria-expanded={unfolded} aria-controls={`${addId}-apps`} onClick={() => setUnfolded(!unfolded)}
                className="flex h-9 w-full items-center gap-2 rounded-card border border-edge bg-surface-raised px-3 text-left transition-colors duration-150 hover:border-control hover:bg-hover">
                <Plus size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
                <span id={addId} className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{ACCOUNT_WORDS.connectHeading}</span>
                <span className="text-xs text-fg-tertiary">{left.length} more</span>
                <ChevronDown size={14} aria-hidden className={`${CHEVRON} ${unfolded ? "rotate-180" : ""}`} />
              </button>
            </h3>
          ) : (
            <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 px-0.5">
              <Heading id={addId} className={`min-w-0 flex-1 font-medium ${context.kind === "settings" ? "text-fg" : "text-xs text-fg-secondary"}`}>{ACCOUNT_WORDS.connectHeading}</Heading>
              {many && <AppSearch query={query} setQuery={setQuery} className="w-56 @max-md:w-full" />}
            </div>
          )}
          {full && <PlanLine id={planId} line={full} className="mt-1.5 px-0.5" />}
          {(!folds || unfolded) && (
            <div id={`${addId}-apps`}>
              {folds && <AppSearch query={query} setQuery={setQuery} className="mt-2 w-full" autoFocus />}
              {plain ? plain.length > 0 && <ul className={`${GRID} mt-2`}>{plain.map(item)}</ul> : groups.map((group, index) => (
                <section key={group.title} aria-labelledby={`${addId}-${index}`} className="mt-4 first:mt-3">
                  <Group id={`${addId}-${index}`} className="mb-1.5 px-0.5 text-xs font-medium text-fg-tertiary">{group.title}</Group>
                  <ul className={GRID}>{group.cards.map(item)}</ul>
                </section>
              ))}
              {many && <p role="status" className={groups.length ? "sr-only" : "mt-4 px-0.5 text-[13px] text-fg-tertiary"}>
                {groups.length ? "" : ACCOUNT_WORDS.noMatch}
              </p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function AppSearch({ query, setQuery, className, autoFocus = false }: { query: string; setQuery: (query: string) => void; className: string; autoFocus?: boolean }) {
  return (
    <label className={`${OBJECT} flex h-8 items-center gap-2 bg-surface-content px-2.5 focus-within:border-control ${className}`}>
      <Search size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
      <input type="search" autoFocus={autoFocus} value={query} onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); e.stopPropagation(); setQuery(""); } }}
        aria-label={ACCOUNT_WORDS.search} placeholder={ACCOUNT_WORDS.search}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-tertiary" />
    </label>
  );
}

/** What a connect is doing, in words, with Cancel or Check again. */
function ConnectStatus({ className = "" }: { className?: string }) {
  const [state, store] = useStore();
  const entry = state.localBots.accounts;
  const connecting = entry.connecting;
  if (!connecting) return null;
  return (
    <div role="status" className={`flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 ${className}`}>
      {connecting.state === "connected"
        ? <StatusDot tone="review" word={connectingWords(connecting)} className="text-xs" />
        : <p className="min-w-0 flex-1 text-xs leading-4 text-fg-secondary">{connectingWords(connecting)}</p>}
      {connecting.state === "waiting" && (
        <Button size="sm" variant="plain" onClick={() => store.localBots.cancelConnect()}>Cancel</Button>
      )}
      {connecting.state === "notSeen" && (
        <Button size="sm" variant="plain" disabled={entry.loading} onClick={() => void store.localBots.accounts()}>
          <RefreshCw size={12} aria-hidden className={entry.loading ? "animate-spin motion-reduce:animate-none" : ""} />{ACCOUNT_WORDS.again}
        </Button>
      )}
    </div>
  );
}

const GRID = "grid grid-cols-1 items-start gap-2 @lg:grid-cols-2";
const CHEVRON = "shrink-0 text-fg-tertiary transition-transform duration-150 ease-(--ease-out-quart)";
const CARD = "relative flex w-full flex-col rounded-card border bg-surface-raised transition-[border-color,box-shadow] duration-150";
const FACE = "flex h-14 w-full items-center gap-2.5 rounded-card px-3 text-left outline-offset-[-2px] transition-colors duration-150 hover:bg-hover";

function AppCardItem({ card, use, context, expanded, full, onToggle, onClose }: {
  card: AppCard; use: CardUse | null; context: CardsContext; expanded: boolean; onToggle: () => void; onClose: () => void;
  /** The plan has no room for another app: the id of the line that says so. */
  full: string | null;
}) {
  const [state, store] = useStore();
  const entry = state.localBots.accounts;
  const name = toolkitName(card.toolkit);
  const words = cardControlWords(card);
  const face = cardFace(card, use);
  const panelId = useId();
  const lineId = useId();
  const readsId = useId();
  const faceButton = useRef<HTMLButtonElement>(null);
  const disconnectButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const present = usePresence(expanded);
  const opening = !!entry.busy && isToolkit(entry.busy);
  const waiting = entry.connecting?.toolkit === card.toolkit && entry.connecting.state === "waiting";
  const busy = entry.busy === card.toolkit ? "Opening…" : waiting ? "Waiting…" : null;
  const reconnects = card.state === "needsAttention" || !!use?.gone;
  const connects = card.state === "none" && !use?.gone;
  const warns = !!use?.stale || reconnects;
  const connect = () => void store.localBots.connectAccount(card.toolkit);
  const guide = KEY_GUIDES[card.toolkit];
  const noRoom = card.state === "none" && !!full;

  // Opening moves focus into the panel; closing it while focus was inside (or was lost with a removed button) brings
  // focus back to the card.
  useEffect(() => {
    if (expanded) {
      panel.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
      return;
    }
    setConfirming(false);
    const lost = document.activeElement === document.body || panel.current?.contains(document.activeElement);
    if (lost && panel.current) faceButton.current?.focus();
  }, [expanded]);
  // Connect gives way to Cancel while the browser is open, and back: focus stays in the card.
  useEffect(() => {
    if (expanded && document.activeElement === document.body) panel.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [waiting]);
  // Cancelling the confirmation brings focus back to Disconnect.
  const asked = useRef(false);
  useEffect(() => {
    if (!confirming && asked.current && expanded) disconnectButton.current?.focus();
    asked.current = confirming;
  }, [confirming, expanded]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !expanded) return;
    event.stopPropagation();
    event.preventDefault();
    if (confirming) {
      setConfirming(false);
      return;
    }
    onClose();
    faceButton.current?.focus();
  };

  return (
    <li data-setting={name} data-app={card.toolkit} className="flex min-w-0" onKeyDown={onKeyDown}>
      <div className={`${CARD} ${expanded ? "border-control shadow-[0_1px_3px_rgb(0_0_0/0.08)]" : "border-edge hover:border-control"}`}>
        <button ref={faceButton} type="button" className={FACE} aria-busy={!!busy || undefined} aria-expanded={expanded} aria-controls={panelId}
          aria-describedby={lineId} onClick={onToggle}>
          <AppTile toolkit={card.toolkit} large />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-[13px] font-medium leading-5 text-fg">{name}</span>
              {/* Under Connected accounts a dot is enough; its word is there for screen readers. */}
              {face.status && !busy && (card.state === "active"
                ? <><span aria-hidden className="flex shrink-0"><StatusDot tone={face.status.tone} shape={false} /></span><span className="sr-only">{face.status.word}</span></>
                : <StatusDot tone={face.status.tone} word={face.status.word} className="shrink-0 text-xs" />)}
            </span>
            <span id={lineId} title={face.line} className={`truncate text-xs leading-4 ${warns ? "text-warning" : "text-fg-secondary"}`}>{face.line}</span>
          </span>
          {busy ? (
            <span className="flex h-6 shrink-0 items-center gap-1.5 text-xs text-fg-secondary"><BusyRing />{busy}</span>
          ) : reconnects ? (
            // Reconnect sits here, over the face: it is a button of its own, after this one.
            <span aria-hidden className="h-6 w-20 shrink-0" />
          ) : connects ? (
            <Plus size={14} aria-hidden className={`${CHEVRON} ${expanded ? "rotate-45" : ""}`} />
          ) : (
            <ChevronDown size={14} aria-hidden className={`${CHEVRON} ${expanded ? "rotate-180" : ""}`} />
          )}
        </button>
        {reconnects && !busy && !(guide && expanded) && (
          <Button size="sm" className="absolute top-4 right-3" disabled={opening || noRoom} aria-describedby={noRoom && full ? full : undefined} aria-label={words.reconnect} onClick={guide ? onToggle : connect}>{CARD_WORDS.reconnect}</Button>
        )}
        {present && (
          <div ref={panel} id={panelId} role="group" aria-label={name} inert={!expanded}
            className={`border-t border-hairline p-3 ${expanded ? "animate-vx-enter" : "animate-vx-leave"}`}>
            {connects ? (
              <>
                <p id={readsId} className="text-xs leading-4 text-fg-secondary">{TOOLKIT_READS[card.toolkit]}</p>
                {entry.connecting?.toolkit === card.toolkit && entry.connecting.state !== "connected" && <ConnectStatus className="mt-2.5" />}
                {!waiting && guide && <KeySteps guide={guide} disabled={opening || !!full} note={full ? ACCOUNT_WORDS.planFull : null} onContinue={connect} />}
                {!waiting && !guide && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <Button size="sm" disabled={opening || !!full} aria-label={connectWord(card.toolkit)} aria-describedby={full ? `${readsId} ${full}` : readsId} onClick={connect}>{CARD_WORDS.connect}</Button>
                    <span className="text-xs text-fg-tertiary">{full ? ACCOUNT_WORDS.planFull : ACCOUNT_WORDS.connectNote}</span>
                  </div>
                )}
              </>
            ) : (
              <>
                {reconnects && !waiting && guide && <div className="mb-3 border-b border-hairline pb-3"><KeySteps guide={guide} disabled={opening || noRoom} note={noRoom ? ACCOUNT_WORDS.planFull : null} onContinue={connect} /></div>}
                {context.kind === "bot" && use
                  ? <BotPanel card={card} use={use} bot={context.bot} />
                  : context.kind === "settings" && (
                    <p className="text-xs leading-4 text-fg-secondary">
                      {context.unknown ?? usedByWords(botsReading(card.toolkit, entry.list, context.bots))}
                    </p>
                  )}
                {waiting && <ConnectStatus className="mt-2.5" />}
              </>
            )}
            {card.state !== "none" && (confirming
              ? <DisconnectConfirmation toolkit={card.toolkit} disabled={!!entry.busy || entry.loading} onClose={() => setConfirming(false)} />
              : (
                <Button ref={disconnectButton} variant="plain" size="sm" className="mt-2 -ml-2" disabled={!!entry.busy}
                  aria-label={words.disconnect} onClick={() => setConfirming(true)}>
                  {ACCOUNT_WORDS.disconnect}
                </Button>
              ))}
          </div>
        )}
      </div>
    </li>
  );
}

/** Before the page of an app connected with a key: how to make the key, the page to make it on, then on to Composio's own
 *  page, where it's pasted. */
function KeySteps({ guide, disabled, note, onContinue }: { guide: KeyGuide; disabled: boolean; note: string | null; onContinue: () => void }) {
  const [failed, setFailed] = useState(false);
  const id = useId();
  return (
    <>
      <p id={id} className="mt-2.5 text-xs leading-4 text-fg first:mt-0">{guide.words}</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <Button size="sm" title={guide.opens} aria-describedby={id} onClick={() => { setFailed(false); openStripeKeys().catch(() => setFailed(true)); }}>{guide.open}</Button>
        <Button size="sm" disabled={disabled} title={ACCOUNT_WORDS.connectNote} aria-describedby={id} onClick={onContinue}>{guide.go}</Button>
        {note && <span className="text-xs text-fg-tertiary">{note}</span>}
        {failed && <span role="alert" className="text-xs text-danger">Vix Code couldn’t open your browser.</span>}
      </div>
    </>
  );
}

/** A bot's own part of an open card: its switch, and what it needs said (an earlier sign-in, the limit, a gone account). */
function BotPanel({ card, use, bot }: { card: AppCard; use: CardUse; bot: { id: string; sources: readonly AccountSource[] } }) {
  const [state, store] = useStore();
  const pending = !!state.localBots.pending[bot.id] || !!state.localBots.accounts.busy;
  const fits = accountFits(bot.sources.filter((s) => !(s.kind === "account" && s.toolkit === card.toolkit)), LIMITS.sources);
  const canTurnOn = card.state === "active" && fits;
  const lineId = useId();
  const line = use.stale ? CARD_WORDS.stale : use.gone ? ACCOUNT_WORDS.gone : !use.on && card.state === "active" && !fits ? ACCOUNT_WORDS.full : null;
  const empty = card.toolkit === "github" && use.on && gitHubCameBackEmpty(state.localBots.messages[bot.id]?.items ?? []);
  const files = card.toolkit === "figma" ? bot.sources.find((s) => s.kind === "account" && s.toolkit === "figma") : undefined;
  const set = (on: boolean) => void store.localBots.setApp(bot.id, card.toolkit, on);
  return (
    <>
      <button type="button" role="switch" aria-checked={use.on} aria-describedby={line ? lineId : undefined}
        title={TOOLKIT_READS[card.toolkit]} disabled={pending || (!use.on && !canTurnOn)} onClick={() => set(!use.on)}
        className="flex min-h-7 w-full items-center justify-between gap-2 rounded-control text-left text-xs leading-4 text-fg disabled:opacity-50">
        <span className="min-w-0">{CARD_WORDS.reads}</span>
        <SwitchTrack on={use.on} />
      </button>
      {line && <p id={lineId} className="mt-1.5 text-xs leading-4 text-fg-tertiary">{line}</p>}
      {use.stale && (
        <Button size="sm" className="mt-2 w-full" disabled={pending || !canTurnOn} onClick={() => set(true)}>{CARD_WORDS.staleFix}</Button>
      )}
      {empty && <p className="mt-1.5 text-xs leading-4 text-fg-secondary">{GITHUB_LEAVES_OUT} The GitHub tool above uses your own gh sign-in and sees them.</p>}
      {files && <FigmaFiles files={files.files ?? []} disabled={pending} onChange={(next) => void store.localBots.setFiles(bot.id, next)} />}
    </>
  );
}

/** Disconnect, asked once more: what it does, then the red button (named with the app for screen readers), or Cancel
 *  (focused first). */
export function DisconnectConfirmation({ toolkit, disabled, onClose }: { toolkit: ToolkitID; disabled: boolean; onClose: () => void }) {
  const [, store] = useStore();
  const note = useId();
  return (
    <div className="mt-3 flex flex-col gap-2 animate-vx-fade">
      <p id={note} className="text-xs leading-4 text-fg-secondary">{ACCOUNT_WORDS.disconnectNote}</p>
      {/* One above the other, full width: a card is narrow in a bot's panel. */}
      <div className="flex flex-col gap-1.5">
        <Button size="sm" variant="destructive" className="w-full" aria-label={`${ACCOUNT_WORDS.disconnect} ${toolkitName(toolkit)}`}
          aria-describedby={note} disabled={disabled} onClick={() => { onClose(); void store.localBots.disconnectApp(toolkit); }}>
          {ACCOUNT_WORDS.disconnect}
        </Button>
        <Button size="sm" variant="quiet" className="w-full" autoFocus aria-describedby={note} onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}
