import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { BrandMark, Button, connectorBrand, ICON_TRIGGER_SM, sourceBrand, StatusDot, SwitchTrack, type BrandKind } from "@vixentio/ui";
import {
  Calendar, FileText, GitBranch, GitPullRequest, HardDrive, Link2, ListChecks, ListTodo, Mail, MessagesSquare, Plug, Plus, RefreshCw, Rocket, type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  CONNECTOR_NOT_CONNECTED, CONNECTOR_WORDS, connectorDetail, connectorRows, connectorsEmptyLine, connectorsPhase, connectorWord, formOf, LIMITS,
  namesConnector, readsNothing, sourceAdvice, sourceName, sourcePurpose, toggleSource, TOOL_SOURCES, toolWord,
  type ConnectorKind, type ConnectorRowWord, type LocalBot, type SourceKind, type SourceState,
} from "../model/localBots.ts";
import { ACCOUNT_WORDS } from "../model/connectedAccounts.ts";
import { AccountsProblem, AppCards, useConnectedAccounts } from "./AccountControls.tsx";
import { useStore } from "./useStore.ts";

/** A generic picture per source, where its vendor has no mark here (BrandMark: `sourceBrand`). */
export const SOURCE_ICONS: Record<SourceKind, LucideIcon> = {
  git: GitBranch, github: GitPullRequest, vercel: Rocket, vixentio: ListTodo, connector: Plug, account: Link2,
};

/** A generic picture by kind, where the connector has no vendor mark here (BrandMark: `connectorBrand`). */
const CONNECTOR_ICONS: Record<ConnectorKind, LucideIcon> = {
  slack: MessagesSquare, mail: Mail, calendar: Calendar, notion: FileText, github: GitPullRequest, linear: ListChecks, drive: HardDrive, other: Plug,
};

const TOOLS_INTRO = "What it may read, with your own tools. Vix Code stores no token and signs in to nothing.";

/**
 * A bot's Connectors tab: what it can reach. Empty (it reads nothing and names no connector), a short
 * line with one button; otherwise its tools on this computer, each with its state and a switch, then the connectors
 * Claude Code already has. Listing those runs the agent's own `claude mcp list` in the engine, so it happens only when
 * the person asks, and a named one is "Not connected yet": no run reads through one. Between them, the apps the person
 * connected through Vixentio (Gmail, Slack, Notion…), one card each with the bot's switch, off until chosen; connecting
 * opens the app's own page in the browser. Nothing here signs in, stores a token or asks for an address.
 */
export function BotConnectors({ bot }: { bot: LocalBot }) {
  // Once the person chose to see the list it stays, even if they switch everything off again.
  const [choosing, setChoosing] = useState(false);
  const tools = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (choosing) tools.current?.querySelector<HTMLElement>("[role=switch]")?.focus();
  }, [choosing]);
  if (readsNothing(bot) && !choosing) return <Empty bot={bot} onChoose={() => setChoosing(true)} />;
  return (
    <>
      <Tools bot={bot} list={tools} />
      <Accounts bot={bot} />
      <AgentConnectors bot={bot} />
    </>
  );
}

/** A connector's picture on a small raised tile: its vendor's mark, else a generic glyph. */
function Tile({ Icon, brand, large = false }: { Icon: LucideIcon; brand: BrandKind | null; large?: boolean }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center rounded-control border border-edge bg-surface-raised text-fg-secondary ${large ? "size-8" : "size-7"}`}>
      {brand ? <BrandMark kind={brand} size={large ? 16 : 14} /> : <Icon size={large ? 16 : 14} />}
    </span>
  );
}

/** The tab with nothing to read yet: the tools it could read, what that means, and the one way to choose them. */
function Empty({ bot, onChoose }: { bot: LocalBot; onChoose: () => void }) {
  return (
    <section aria-label="Connectors" className="flex flex-col items-center px-3 pt-4 text-center">
      <div className="flex items-center gap-1.5">
        {TOOL_SOURCES.map((kind) => <Tile key={kind} Icon={SOURCE_ICONS[kind]} brand={sourceBrand(kind)} large />)}
      </div>
      <p className="mt-3.5 max-w-[36ch] text-xs leading-[18px] text-fg-secondary">{connectorsEmptyLine(bot.name)}</p>
      <Button variant="primary" className="mt-4" onClick={onChoose}><Plus size={13} aria-hidden />{CONNECTOR_WORDS.choose}</Button>
    </section>
  );
}

/** A group's small heading, with one quiet button at its right. */
function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2">
      <h3 className="text-xs font-medium text-fg-secondary">{title}</h3>
      {children && <span className="ml-auto flex">{children}</span>}
    </div>
  );
}

function CheckAgain({ busy, run }: { busy: boolean; run: () => void }) {
  return (
    <Tooltip><button type="button" className={ICON_TRIGGER_SM} aria-label={CONNECTOR_WORDS.again} disabled={busy} onClick={run}>
      <RefreshCw size={12} aria-hidden className={busy ? "animate-spin motion-reduce:animate-none" : ""} />
    </button></Tooltip>
  );
}

/**
 * A row's state: a dot and a word, or a quiet word alone where the switch beside it already says it (Off, Checking…).
 * It sits at the right of the name's line, or under the name where the panel is too narrow for both (never cut).
 */
function Word({ word }: { word: ConnectorRowWord }) {
  return word.tone
    ? <StatusDot tone={word.tone} word={word.word} className="text-xs" />
    : <span className="min-w-0 truncate text-xs text-fg-tertiary" title={word.word}>{word.word}</span>;
}

/** A row's first line: the name, then its state word at the right, or on a line of its own when both don't fit. */
const NAME_LINE = "flex min-h-7 flex-wrap items-center justify-between gap-x-2";
const NAME = "min-w-0 max-w-full truncate text-[13px] font-medium text-fg";

/** The tools a bot reads on this computer, with the person's own sign-ins: git, GitHub, Vercel and their requests here. */
function Tools({ bot, list }: { bot: LocalBot; list: RefObject<HTMLUListElement | null> }) {
  const [state, store] = useStore();
  const sources = state.localBots.sources[bot.id];
  const busy = !!state.localBots.pending[bot.id];
  const stateOf = (kind: SourceKind): SourceState | undefined => sources?.items.find((s) => s.kind === kind);
  const on = (kind: SourceKind) => bot.sources.some((s) => s.kind === kind);
  return (
    <section aria-label="Your tools" className="px-1">
      <Heading title="Your tools"><CheckAgain busy={!!sources?.loading} run={() => void store.localBots.sources({ bot: bot.id })} /></Heading>
      <p className="text-xs text-fg-tertiary">{TOOLS_INTRO}</p>
      {sources?.error && <p role="alert" className="mt-2 text-xs text-danger">{sources.error}</p>}
      <ul ref={list} className="mt-2">
        {TOOL_SOURCES.map((kind) => (
          <ToolRow key={kind} kind={kind} name={sourceName({ kind })} purpose={sourcePurpose(kind, !!bot.project)} state={stateOf(kind)}
            loading={!sources || sources.loading} on={on(kind)} disabled={busy}
            onToggle={(next) => void store.localBots.save({ ...formOf(bot), sources: toggleSource(bot.sources, kind, next) })} />
        ))}
      </ul>
    </section>
  );
}

function ToolRow({ kind, name, purpose, state, loading, on, disabled, onToggle }: {
  kind: SourceKind; name: string; purpose: string; state: SourceState | undefined; loading: boolean; on: boolean; disabled: boolean; onToggle: (on: boolean) => void;
}) {
  const word = toolWord(on, state, loading);
  const advice = state && on ? sourceAdvice(state) : null;
  const purposeId = useId();
  const adviceId = useId();
  return (
    <li className="flex items-start gap-3 border-b border-hairline py-3 last:border-b-0">
      <Tile Icon={SOURCE_ICONS[kind]} brand={sourceBrand(kind)} />
      <div className="min-w-0 flex-1">
        <p className={NAME_LINE}>
          <span className={NAME} title={name}>{name}</span>
          {word && <Word word={word} />}
        </p>
        <p id={purposeId} className="text-xs leading-4 text-fg-secondary">{purpose}</p>
        {advice && <p id={adviceId} className="mt-1 text-xs leading-4 text-fg-tertiary">{advice}</p>}
      </div>
      <button type="button" role="switch" aria-checked={on} aria-label={`Read ${name}`} aria-describedby={advice ? `${purposeId} ${adviceId}` : purposeId}
        disabled={disabled} onClick={() => onToggle(!on)} className="mt-1 shrink-0 rounded-full disabled:opacity-50"><SwitchTrack on={on} /></button>
    </li>
  );
}

/**
 * The accounts the person connected through Vixentio. Vixentio's server reads them with its own Composio account, and
 * Vix Code hands what it read to the bot's run as outside text; the agent never gets a tool for them. Signed out it says
 * to sign in; an older engine, to update. One card per app, the connected ones first: a card opens to what would be read
 * and Connect, or to the bot's switch (off until chosen) and Disconnect, which removes the account for every bot after one
 * more press. The apps left to connect are folded under one button.
 */
function Accounts({ bot }: { bot: LocalBot }) {
  const [, store] = useStore();
  const { entry, phase, problem } = useConnectedAccounts();
  const open = phase === "listed" || phase === "none";
  return (
    <section aria-label={ACCOUNT_WORDS.heading} className="mx-1 mt-6 border-t border-hairline pt-5">
      <Heading title={ACCOUNT_WORDS.heading}>
        {(open || phase === "failed") && <CheckAgain busy={entry.loading} run={() => void store.localBots.accounts()} />}
      </Heading>
      <p className="text-xs leading-4 text-fg-tertiary">{ACCOUNT_WORDS.readOnly} {ACCOUNT_WORDS.privacy}</p>
      {phase === "olderEngine" && <p className="mt-3 text-xs text-fg-tertiary">{ACCOUNT_WORDS.olderEngine}</p>}
      {phase === "signedOut" && <p className="mt-3 text-xs text-fg-secondary">{problem ?? ACCOUNT_WORDS.signedOut}</p>}
      {phase === "loading" && <p className="mt-3 text-xs text-fg-tertiary" role="status">{ACCOUNT_WORDS.loading}</p>}
      {problem && phase !== "signedOut" && <AccountsProblem problem={problem} className="mt-2" />}
      {open && <AppCards context={{ kind: "bot", bot }} />}
    </section>
  );
}

/** The connectors Claude Code already has, listed only when the person asks; a bot can name one, never read through it yet. */
function AgentConnectors({ bot }: { bot: LocalBot }) {
  const [state, store] = useStore();
  const entry = state.localBots.connectors;
  const phase = connectorsPhase(entry);
  const busy = !!state.localBots.pending[bot.id];
  const sources = state.localBots.sources[bot.id];
  const full = bot.sources.length >= LIMITS.sources;
  const rows = phase === "listed" || phase === "none" || bot.sources.some((s) => s.kind === "connector") ? connectorRows(entry.list, bot.sources) : [];
  const detailOf = (name: string) => connectorDetail(sources?.items.find((s) => s.kind === "connector" && s.name === name)?.detail);
  const listed = phase !== "unlisted" && phase !== "listing" && phase !== "olderEngine";
  const named = rows.some((row) => namesConnector(bot.sources, row.name));
  return (
    <section aria-label={CONNECTOR_WORDS.heading} className="mx-1 mt-6 border-t border-hairline pt-5">
      <Heading title={CONNECTOR_WORDS.heading}>
        {listed && <CheckAgain busy={entry.loading} run={() => void store.localBots.connectors(true)} />}
      </Heading>
      <p className="text-xs text-fg-tertiary">{CONNECTOR_WORDS.intro}</p>
      {phase === "unlisted" && (
        <div className="mt-3 flex flex-col items-start gap-2">
          <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={() => void store.localBots.connectors(false)}>{CONNECTOR_WORDS.list}</Button>
          <p className="text-xs text-fg-tertiary">{CONNECTOR_WORDS.unlisted}</p>
        </div>
      )}
      {phase === "listing" && <p className="mt-3 text-xs text-fg-tertiary" role="status">{CONNECTOR_WORDS.listing}</p>}
      {phase === "none" && <p className="mt-3 text-xs text-fg-tertiary">{CONNECTOR_WORDS.none}</p>}
      {phase === "missing" && <p className="mt-3 text-xs text-fg-tertiary">{entry.list?.detail ?? CONNECTOR_WORDS.missing}</p>}
      {phase === "unavailable" && <p className="mt-3 text-xs text-fg-tertiary">{entry.list?.detail ?? CONNECTOR_WORDS.unavailable}</p>}
      {phase === "olderEngine" && <p className="mt-3 text-xs text-fg-tertiary">{CONNECTOR_WORDS.olderEngine}</p>}
      {phase === "failed" && (
        <div className="mt-3 flex items-center gap-3">
          <p role="alert" className="text-xs text-danger">{entry.error?.words}</p>
          <Button size="sm" variant="plain" onClick={() => void store.localBots.connectors(true)}>{CONNECTOR_WORDS.again}</Button>
        </div>
      )}
      {entry.error && entry.list && <p role="alert" className="mt-2 text-xs text-danger">{entry.error.words}</p>}
      {rows.length > 0 && (
        <ul className="mt-2">
          {rows.map((row) => {
            const on = namesConnector(bot.sources, row.name);
            const detail = on ? detailOf(row.name) : null;
            return (
              <li key={row.name} className="flex items-start gap-3 border-b border-hairline py-3 last:border-b-0">
                <Tile Icon={CONNECTOR_ICONS[row.kind]} brand={connectorBrand(row.kind, row.name)} />
                <div className="min-w-0 flex-1">
                  <p className={NAME_LINE}>
                    <span className={NAME} title={row.name}>{row.name}</span>
                    <Word word={connectorWord(on)} />
                  </p>
                  {!row.listed && <p className="text-xs leading-4 text-fg-secondary">{CONNECTOR_WORDS.notListed}</p>}
                  {detail && <p className="mt-1 text-xs leading-4 text-fg-tertiary">{detail}</p>}
                  {!on && full && <p className="text-xs leading-4 text-fg-tertiary">{CONNECTOR_WORDS.full}</p>}
                </div>
                <button type="button" role="switch" aria-checked={on} aria-label={`Name ${row.name} on this bot`} disabled={busy || (!on && full)}
                  onClick={() => void store.localBots.setConnector(bot.id, row.name, !on)} className="mt-1 shrink-0 rounded-full disabled:opacity-50">
                  <SwitchTrack on={on} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {/* What naming one means, said once for every row rather than under each. */}
      {named && <p className="mt-2 text-xs leading-4 text-fg-tertiary">{CONNECTOR_NOT_CONNECTED}</p>}
    </section>
  );
}
