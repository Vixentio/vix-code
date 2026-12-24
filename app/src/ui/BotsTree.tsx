import { StateGlyph } from "@vixentio/ui";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";

import { characterOf } from "../model/avatars.ts";
import {
  BOTS_SHOWN, botsCount, botsInOrder, botsCountTitle, botsSection, botsSectionOpen, botsWaiting, localBotRowTitle, localBotRowWords, rememberBotsSection,
  shortAge, teamBotRows, whenWord, type LocalBot, type TeamBotRow,
} from "../model/localBots.ts";
import { BotAvatar } from "./BotAvatar.tsx";
import { LocalFace } from "./BotHome.tsx";
import { uiPreferences } from "./GettingStarted.tsx";
import { NeedsCount, SECTION, SECTION_HEAD, SectionHead } from "./SectionHead.tsx";
import { TreeItem } from "./Tree.tsx";
import { rowName } from "./treeKeys.ts";
import { useStore } from "./useStore.ts";

/** A bot's row: its face at 24 px, a little taller than a request's. */
const BOT_ROW = "min-h-[34px]! gap-2.5!";

/**
 * The sidebar's bots, compact: a face, a name, and at the right when it last ran, or the working Cube. At most four: the
 * ones on this computer first (those that need you, then the most recent; `botsSection`), then the teams'. "All bots"
 * opens the list downwards to every one. The label folds it all (remembered between launches); its "+" makes a new bot. What a
 * bot did, its settings and its runs are on its own page.
 */
export function BotsTree() {
  const [state, store] = useStore();
  const { localBots, bots, view } = state;
  const available = state.engine.features?.bots === "available";
  const signedIn = !!state.account?.signedIn;
  const teamBots = signedIn ? bots.teams : [];
  const teams = useMemo(() => teamBotRows(teamBots), [signedIn, bots.teams]);
  const local = available ? localBots.list : [];
  const openBot = view.kind === "bot" ? view.id : null;
  const section = useMemo(() => botsSection(local, openBot), [local, openBot]);
  // The section's fold is remembered between launches (the tree's own folds last while the app runs).
  const [open, setOpen] = useState(() => botsSectionOpen(uiPreferences()));
  const fold = { open, set: (next: boolean) => { setOpen(next); rememberBotsSection(uiPreferences(), next); } };
  // "All bots" opens the list downwards, right here.
  const [all, setAll] = useState(false);
  if (!available && !signedIn) return null;
  const selected = view.kind === "bots" ? view.select ?? null : null;
  const here = all ? botsInOrder(local) : section.shown;
  const shared = all ? teams : teams.slice(0, BOTS_SHOWN - section.shown.length);
  // The page's own count (botsCount): this computer's bots and the teams' that are on.
  const total = botsCount(local, teamBots);
  const more = all || section.hidden + teams.length > shared.length;
  // Folded, the label says how many of this computer's bots wait on the person, so one that does isn't out of sight.
  const waiting = fold.open ? 0 : botsWaiting(local);
  return (
    <TreeItem id="bots" name={rowName("Bots", waiting ? `${waiting} ${waiting === 1 ? "bot needs" : "bots need"} you` : null)} className={`${SECTION} tree-quiet`} rowClassName={`group ${SECTION_HEAD}`} fold={fold}
      row={<SectionHead label="Bots" fold={fold} action={{ label: "New bot", run: () => store.localBots.openSheet(), icon: <Plus size={14} /> }} note={<NeedsCount count={waiting} />} />}>
      {here.map((bot) => <LocalRow key={bot.id} bot={bot} open={openBot === bot.id} />)}
      {shared.map((row) => <TeamRow key={row.key} row={row} open={selected === row.key} />)}
      {more && (
        <TreeItem id="bots-all" name={all ? "Show fewer bots" : rowName("All bots", total)} title={all ? undefined : botsCountTitle(local, teamBots)}
          rowClassName="text-xs text-fg-tertiary hover:text-fg-secondary" onActivate={() => setAll(!all)}
          row={<><span className="pl-[34px]">{all ? "Show fewer" : "All bots"}</span>{!all && <span aria-hidden className="ml-auto tabular-nums">{total}</span>}</>} />
      )}
    </TreeItem>
  );
}

/** A team's routine or agent, as a bot here is; a face with a ring can't act, which its name and tooltip say in words. */
function TeamRow({ row, open }: { row: TeamBotRow; open: boolean }) {
  const [, store] = useStore();
  return (
    <TreeItem id={`team-bot:${row.key}`} name={rowName(row.name, row.team, row.line)} title={[row.name, row.team, row.line].filter(Boolean).join(" · ")}
      rowClassName={BOT_ROW} current={open} onActivate={() => store.show({ kind: "bots", select: row.key })}
      row={<>
        <BotAvatar character={characterOf(row.id)} size={24} ring={row.tone === "failed" ? "failed" : null} />
        <span className="min-w-0 flex-1 truncate">{row.name}</span>
        {row.tone === "running" && <StateGlyph kind="running" />}
      </>} />
  );
}

function LocalRow({ bot, open }: { bot: LocalBot; open: boolean }) {
  const [, store] = useStore();
  const now = Date.now();
  return (
    <TreeItem id={`bot:${bot.id}`} name={rowName(...localBotRowWords(bot))} title={localBotRowTitle(bot)}
      rowClassName={BOT_ROW} current={open} onActivate={() => store.show({ kind: "bot", id: bot.id })}
      row={<>
        <LocalFace bot={bot} size={24} plain />
        <span className={`min-w-0 flex-1 truncate ${bot.unread > 0 ? "font-medium" : ""}`}>{bot.name}</span>
        {bot.unread > 0 && <span aria-hidden title="Unread" className="size-1.5 shrink-0 rounded-full bg-fg" />}
        {bot.state === "running" ? <StateGlyph kind="running" />
          : bot.lastOutcome === "failed" || bot.lastOutcome === "timedOut" ? <StateGlyph kind="failed" />
          : bot.lastRunAt ? <span aria-hidden title={`Last run ${whenWord(bot.lastRunAt, now)}`} className="shrink-0 text-xs text-fg-tertiary tabular-nums">{shortAge(bot.lastRunAt, now)}</span> : null}
      </>} />
  );
}
