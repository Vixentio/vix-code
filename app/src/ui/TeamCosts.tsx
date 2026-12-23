// Usage › Cost per merged pull request: for each team, what its agent runs were billed per pull request its cloud runs
// got merged, in Vix and dollars, with the merges under it (model/teamCosts.ts). Read when the page shows it.

import { Button, OBJECT, Segmented } from "@vixentio/ui";
import { useEffect, useState, useSyncExternalStore } from "react";

import { backend } from "../ipc.ts";
import { agentKindOf } from "../model/agents.ts";
import { COST_DAYS, costNotes, costTrend, NOT_REPORTED, parseTeamCosts, perMergeWords, vixAndDollars, type CostDays, type MergedChange } from "../model/teamCosts.ts";
import { teamsOf } from "../model/teamSetup.ts";
import { ago } from "../model/words.ts";
import { createTeamReads, NOT_READ } from "../teamReads.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { GroupHeading } from "./Usage.tsx";
import { useStore } from "./useStore.ts";

const costs = createTeamReads({ sharing: (action, body) => backend.call("sharing", { ...body, action }), now: () => Date.now() }, "costsRead", parseTeamCosts);
const keyOf = (share: string, days: CostDays) => `${share}:${days}`;
const PERIODS = COST_DAYS.map((each) => ({ value: String(each.value), label: each.label }));
/** The merges a team shows before Show all. */
const FEW = 5;

export function TeamCosts() {
  const [state] = useStore();
  const [days, setDays] = useState<CostDays>(30);
  const user = state.account?.signedIn && !state.localOnly ? state.account.userId : null;
  const teams = teamsOf(state.teamProjects);
  // Signed out or in no team, the group above already says so.
  if (!user || !teams.length) return null;
  return (
    <section aria-label="Cost per merged pull request">
      <GroupHeading title="Cost per merged pull request">
        <span className="ml-auto"><Segmented label="Period" value={String(days)} options={PERIODS} onChange={(value) => setDays(Number(value) as CostDays)} /></span>
      </GroupHeading>
      <div className="flex flex-col gap-2">
        {teams.map((team) => <Team key={team.share} user={user} share={team.share} title={team.title} days={days} />)}
      </div>
    </section>
  );
}

function Team({ user, share, title, days }: { user: string; share: string; title: string; days: CostDays }) {
  const key = keyOf(share, days);
  const read = useSyncExternalStore(costs.subscribe, () => costs.get()[key] ?? NOT_READ);
  const [all, setAll] = useState(false);
  useEffect(() => {
    costs.account(user);
    void costs.load(key, { share, days });
  }, [user, key, share, days]);

  const value = read.value;
  const words = value && perMergeWords(value);
  const trend = value && costTrend(value);
  const notes = value ? costNotes(value) : [];
  const merges = value?.merges ?? [];
  return (
    <div>
      <div className={OBJECT}>
        <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs text-fg-secondary">
          <strong className="shrink-0 text-[13px] font-medium text-fg">{title}</strong>
          {words ? <>
            <span className="tabular-nums"><span className="text-[13px] text-fg">{words.figure}</span> {words.of}</span>
            {trend && <span className="ml-auto text-fg-tertiary tabular-nums">{trend}</span>}
          </> : read.unavailable ? <span>Costs need a newer Vixentio server.</span>
            : read.failure ? <>
              <span role="alert">{read.failure}</span>
              <Button size="sm" variant="plain" className="ml-auto" disabled={read.loading} onClick={() => void costs.load(key, { share, days }, { force: true })}>Try again</Button>
            </> : <span className="text-fg-tertiary">Reading the team’s costs…</span>}
        </div>
        {value && merges.length > 0 && (
          <ul aria-label={`${title}’s merged pull requests`} className="divide-y divide-hairline border-t border-hairline px-4">
            {(all ? merges : merges.slice(0, FEW)).map((merge, index) => <Merge key={`${merge.work}:${merge.number}:${index}`} merge={merge} milliPerUSD={value.milliPerUSD} />)}
            {merges.length > FEW && (
              <li className="py-1.5">
                <button className="text-xs text-fg-secondary hover:text-fg hover:underline" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${merges.length}`}</button>
              </li>
            )}
          </ul>
        )}
      </div>
      {notes.length > 0 && <p className="mt-2 px-1 text-xs text-fg-tertiary">{notes.join(" ")}</p>}
    </div>
  );
}

function Merge({ merge, milliPerUSD }: { merge: MergedChange; milliPerUSD: number | null }) {
  const [state, store] = useStore();
  const item = merge.work ? state.work.items.find((each) => each.id.toLowerCase() === merge.work) : undefined;
  const title = merge.title ?? "A request you can’t see";
  const facts = [merge.number !== null && `#${merge.number}`, merge.runs !== null && `${merge.runs} ${merge.runs === 1 ? "run" : "runs"}`,
    merge.at !== null && `merged ${ago(merge.at)}`].filter(Boolean).join(" · ");
  const cost = vixAndDollars(merge.vixMilli, milliPerUSD);
  return (
    <li className="flex min-h-11 items-center gap-3 py-2">
      {merge.agent ? <ProductMark kind={agentKindOf(merge.agent) ?? merge.agent} size={16} /> : <span className="size-4 shrink-0" aria-hidden />}
      <span className="min-w-0 flex-1">
        {item ? <button className="block max-w-full truncate text-left text-[13px] text-fg hover:underline" onClick={() => store.openWork(item)}>{title}</button>
          : <span className={`block truncate text-[13px] ${merge.title ? "text-fg" : "text-fg-secondary"}`}>{title}</span>}
        <span className="block truncate text-xs text-fg-tertiary tabular-nums">{facts}</span>
      </span>
      {merge.reverted && <span className="shrink-0 text-xs text-warning">Reverted, not counted</span>}
      <span className={`shrink-0 text-right text-[13px] tabular-nums ${cost === NOT_REPORTED ? "text-fg-tertiary" : "text-fg"}`}
        title={cost === NOT_REPORTED ? "It ran on a member’s computer or a runner, where no Vix is billed." : undefined}>{cost}</span>
    </li>
  );
}
