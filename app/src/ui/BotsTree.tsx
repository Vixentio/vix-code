import { BusyRing, OBJECT, StateGlyph } from "@vixentio/ui";
import { ChevronRight, House, Plus } from "lucide-react";
import { useMemo, useState } from "react";

import {
  botsCount, botsCountTitle, botsSection, botsSectionOpen, botsWaiting, localBotRowTitle, localBotRowWords, outcomeWord, rememberBotsSection,
  ROW_LABEL_MAX, recentRuns, statusLine, teamBotGroups, whenWord, type LocalBot, type TeamBotGroup,
} from "../model/localBots.ts";
import { clipAtWord, lineBudget, nameBudget, shortAge } from "../model/treeText.ts";
import { botsCardShown, skipBotsCard } from "../model/onboarding.ts";
import { characterOf } from "../model/avatars.ts";
import { LocalFace } from "./BotHome.tsx";
import { BotAvatar } from "./BotAvatar.tsx";
import { uiPreferences } from "./GettingStarted.tsx";
import { Chevron, TreeItem, useFold } from "./Tree.tsx";
import { rowName } from "./treeKeys.ts";
import { TreeLine } from "./TreeLine.tsx";
import { SECTION_HEAD, SectionHead } from "./SectionHead.tsx";
import { useStore } from "./useStore.ts";

/**
 * The tree's Bots group (design § 20.5), kept compact: at most four bots on this computer (those that need you
 * first, then the most recent; `botsSection`), "Show all" for the Bots page when there are more, then each team's
 * routines and team agents under the team's name, folded to start with. The section's head folds it all (remembered
 * between launches); its "+" makes a new bot. An open local bot shows Home and its last runs under it. Items of the
 * sidebar's tree (Tree.tsx), so its keys move through them.
 */
export function BotsTree() {
  const [state, store] = useStore();
  const { localBots, bots, view } = state;
  const available = state.engine.features?.bots === "available";
  const signedIn = !!state.account?.signedIn;
  const teams = useMemo(() => (signedIn ? teamBotGroups(bots.teams) : []), [signedIn, bots.teams]);
  const local = available ? localBots.list : [];
  const openBot = view.kind === "bot" ? view.id : null;
  const section = useMemo(() => botsSection(local, openBot), [local, openBot]);
  // The section's fold is remembered between launches (the tree's own folds last while the app runs).
  const [open, setOpen] = useState(() => botsSectionOpen(uiPreferences()));
  const fold = { open, set: (next: boolean) => { setOpen(next); rememberBotsSection(uiPreferences(), next); } };
  const [skipped, setSkipped] = useState(() => !botsCardShown(uiPreferences()));
  if (!available && !signedIn) return null;
  const teamSelected = view.kind === "bots" ? view.select ?? null : null;
  // Show all's count is the Bots page's (botsCount): this computer's bots and the teams' that are on.
  const teamBots = signedIn ? bots.teams : [];
  const total = botsCount(local, teamBots);
  // Folded, the head says how many of this computer's bots wait on the person, so one that does isn't out of sight.
  const waiting = fold.open ? 0 : botsWaiting(local);
  const waitingWords = waiting ? `${waiting} ${waiting === 1 ? "bot needs" : "bots need"} you` : null;
  return (
    // A section's head, as Projects' is (Sidebar.tsx): the row folds the section (its chevron shows on
    // hover and while folded), its "+" (for the pointer; the keyboard's New bot is the command palette's, ⌘K) makes a
    // new bot. The Bots page is "Show all"'s, and the palette's.
    <TreeItem id="bots" name={rowName("Bots", waitingWords)} className="mt-3 tree-quiet" rowClassName={`group ${SECTION_HEAD}`} fold={fold}
      row={<SectionHead label="Bots" fold={fold} action={{ label: "New bot", run: () => store.localBots.openSheet(), icon: <Plus size={14} /> }}
        note={waitingWords && <span className="flex items-center gap-1.5" title={waitingWords}>
          <span className="size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="font-mono text-[11px] text-warning tabular-nums">{waiting}</span>
        </span>} />}>
      {available && localBots.loadedAt !== null && !local.length && !teams.length && !skipped && (
        // An empty Bots (no bot here, none of a team's): a card that says what a bot is, with New bot and Skip. Each
        // is an item of the tree, so its keys reach both and it keeps one tab stop; the words above are in New bot's name.
        <div className={`${OBJECT} my-1 px-3 pt-2.5 pb-2`}>
          <p aria-hidden className="text-[13px] font-medium text-fg">No bots on this computer yet</p>
          <p aria-hidden className="mt-0.5 text-xs leading-4 text-fg-secondary">A bot reads what you choose and writes you one message. It changes nothing.</p>
          <div className="mt-2.5 flex items-center gap-1">
            <TreeItem id="no-bots" name={rowName("No bots on this computer yet", "New bot")} className="tree-quiet min-w-0 flex-1"
              rowClassName="min-h-7! justify-center gap-1.5! rounded-control! border border-edge bg-surface-content text-[13px] text-fg"
              onActivate={() => store.localBots.openSheet()} row={<><Plus aria-hidden size={14} />New bot</>} />
            <TreeItem id="skip-bots" name={rowName("Skip", "hide this card")} className="tree-quiet shrink-0"
              rowClassName="min-h-7! rounded-control! px-2.5! text-xs text-fg-secondary hover:text-fg"
              onActivate={() => {
                skipBotsCard(uiPreferences());
                setSkipped(true);
                // The card leaves with the focused item: the keyboard carries on from the Bots heading.
                requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-tree-key="bots"]')?.focus());
              }}
              row={<>Skip</>} />
          </div>
        </div>
      )}
      {section.shown.map((bot) => <LocalRow key={bot.id} bot={bot} open={openBot === bot.id} />)}
      {section.hidden > 0 && (
        // The rest are the Bots page's, so the section stays four cards however many there are; the count is the page's
        // own (botsCount), the same figure its head shows. Current (filled) while the page is open.
        <TreeItem id="bots-all" name={rowName("Show all bots", total)} title={`Open the Bots page: ${botsCountTitle(local, teamBots)}`}
          className="mt-1" rowClassName="min-h-7! gap-1.5! text-xs font-medium text-fg-tertiary hover:text-fg-secondary"
          current={view.kind === "bots" && !teamSelected} onActivate={() => store.show({ kind: "bots" })}
          row={<><span className="truncate">Show all</span>
            <span aria-hidden className="ml-auto shrink-0 pl-2 font-mono text-[11px] tabular-nums">{total}</span></>} />
      )}
      {teams.map((group) => <TeamGroup key={group.share} group={group} selected={teamSelected} />)}
    </TreeItem>
  );
}

function TeamGroup({ group, selected }: { group: TeamBotGroup; selected: string | null }) {
  const [, store] = useStore();
  const fold = useFold(`team-bots:${group.share}`, !group.collapsed || group.rows.some((r) => r.key === selected));
  return (
    <TreeItem id={`team-bots:${group.share}`} name={rowName(group.title, group.rows.length)} className="mt-2 text-fg-tertiary" rowClassName="min-h-7! gap-1.5! text-xs font-medium" fold={fold}
      row={<><Chevron open={fold.open} size={12} /><span className="truncate">{group.title}</span>
        <span aria-hidden className="ml-auto shrink-0 pl-2 font-mono text-[11px] tabular-nums">{group.rows.length}</span></>}>
      {group.rows.map((row) => (
        // The face's ring means a failed bot, which its line says in words ("Can’t act").
        // A team's routine or agent: the same card as a bot here, a step smaller (a 32 px face).
        <TreeItem key={row.key} id={`team-bot:${row.key}`} name={clipAtWord(rowName(row.name, row.line), ROW_LABEL_MAX)}
          rowClassName="min-h-11! gap-2.5! rounded-card! py-1! pl-2!" title={clipAtWord(`${row.name} · ${row.line}`, ROW_LABEL_MAX)}
          current={selected === row.key} onActivate={() => store.show({ kind: "bots", select: row.key })}
          row={<>
            <BotAvatar character={characterOf(row.id)} size={32} ring={row.tone === "failed" ? "failed" : null} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-medium text-fg">{clipAtWord(row.name, nameBudget(lineBudget(8, 42, 38)))}</span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs">{row.tone !== "review" && <StateGlyph kind={row.tone} />}<TreeLine text={row.line} budget={lineBudget(8, row.tone !== "review" ? 56 : 42, 24)} className="text-fg-tertiary" /></span>
            </span>
            <ChevronRight aria-hidden size={14} className="shrink-0 text-fg-tertiary" />
          </>} />
      ))}
    </TreeItem>
  );
}

function LocalRow({ bot, open }: { bot: LocalBot; open: boolean }) {
  const [state, store] = useStore();
  const messages = state.localBots.messages[bot.id]?.items;
  const runs = useMemo(() => (open ? recentRuns(bot, messages ?? [], state.localBots.observed[bot.id] ?? []) : []),
    [open, bot, messages, state.localBots.observed[bot.id]]);
  const now = Date.now();
  const line = statusLine(bot);
  const running = bot.state === "running";
  // The name line's right end: a ring while it runs and the count of what waits, else how long ago it last ran.
  const age = !running && !bot.unread && bot.lastRunAt ? shortAge(now - bot.lastRunAt) : null;
  const nameTrailing = (running ? 18 : 0) + (bot.unread > 0 ? 14 : 0) + (age ? age.length * 6.6 + 8 : 0);
  // The chevron and its gap; a medium-weight name runs wider than the 12 px line the budget is counted in (about 14 px
  // more over a name), so the name's budget takes that too and a name is cut at a word, never by the row's edge.
  const chevron = open ? 0 : 24;
  const MEDIUM = 14;
  return (
    // A card (design day): a 40 px face, the name, what it last did, at the right a ring while it runs, the count of
    // what waits or its last run's age, and a chevron. The open bot is an outlined object with Home and its last runs
    // inside it; its name says what its face's ring does (localBotRowWords).
    <TreeItem id={`bot:${bot.id}`} name={rowName(...localBotRowWords(bot))} title={localBotRowTitle(bot)}
      className={open ? `${OBJECT} tree-quiet my-1 pb-1` : ""} rowClassName={`min-h-[54px]! gap-2.5! rounded-card! py-1.5! ${open ? "pl-[7px]!" : "pl-2!"}`}
      current={open} onActivate={() => store.show({ kind: "bot", id: bot.id })}
      row={<>
        <LocalFace bot={bot} size={40} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate font-medium text-fg">{clipAtWord(bot.name, nameBudget(lineBudget(8, 50, nameTrailing + chevron + MEDIUM)))}</span>
            {(running || bot.unread > 0) && <span aria-hidden className="ml-auto flex shrink-0 items-center gap-1 font-mono text-[11px] text-fg-secondary tabular-nums">
              {running && <BusyRing />}{bot.unread > 0 && bot.unread}
            </span>}
            {age && <span aria-hidden title={`Last run ${whenWord(bot.lastRunAt!, now)}`} className="ml-auto shrink-0 font-mono text-[11px] text-fg-tertiary">{age}</span>}
          </span>
          <TreeLine text={line} budget={lineBudget(8, 50, chevron)} className={`text-xs ${running ? "text-fg-secondary" : "text-fg-tertiary"}`} />
        </span>
        {!open && <ChevronRight aria-hidden size={14} className="shrink-0 text-fg-tertiary" />}
      </>}>
      {open ? <>
        <TreeItem id={`bot-home:${bot.id}`} name="Home" rowClassName="min-h-8! pl-3.5! text-fg-secondary"
          onActivate={() => store.show({ kind: "bot", id: bot.id, tab: "home" })}
          row={<><House aria-hidden size={14} />Home</>} />
        {runs.map((run) => {
          const word = outcomeWord(run.outcome);
          const when = whenWord(run.at, now);
          return (
            <TreeItem key={run.at} id={`bot-run:${bot.id}:${run.at}`} name={rowName(word.word, when)} title={`${word.word} · ${when}`}
              rowClassName="min-h-8! pl-3.5! text-fg-secondary" onActivate={() => store.show({ kind: "bot", id: bot.id })}
              row={<>
                <span className="flex w-3.5 shrink-0 justify-center"><StateGlyph kind={word.tone} /></span>
                <span className="min-w-0 truncate">{word.word}</span>
                {/* The age is decoration beside the time the item's name says in words. */}
                <span aria-hidden className="ml-auto shrink-0 pl-2 font-mono text-[11px] text-fg-tertiary">{shortAge(now - run.at)}</span>
              </>} />
          );
        })}
      </> : undefined}
    </TreeItem>
  );
}
