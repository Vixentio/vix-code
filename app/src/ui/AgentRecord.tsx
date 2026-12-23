// How agents' results fared in a project (model/agentRecord.ts): a small table in Settings › Projects, every figure with
// the counts behind it, and one quiet line in New request. All of it from this computer's own requests.

import { Select } from "@vixentio/ui";
import { ChevronRight } from "lucide-react";
import { Fragment, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { agentRecords, ENOUGH, hintWords, keptWords, kindWords, mostKept, type AgentRecord } from "../model/agentRecord.ts";
import { agentVoice, type AgentKind } from "../model/agents.ts";
import { modelLabel } from "../model/cloud.ts";
import { dollarWords, durationWords } from "../model/usage.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { SettingsGroup } from "./SettingsRows.tsx";
import { usePullStatus } from "./TasksPage.tsx";
import { usage } from "./usageRead.ts";
import { useStore } from "./useStore.ts";

function useAgentRecords(project: string | null): AgentRecord[] {
  const [state, store] = useStore();
  const { lanes } = useSyncExternalStore(usage.subscribe, usage.get);
  return useMemo(() => {
    if (!project) return [];
    const requests = Object.values(state.requests).filter((request) => request.projectId === project);
    const tookBack = new Set(requests.flatMap((request) => request.lanes.map((lane) => lane.threadId)).filter((thread) => store.checkpoints.tookBack(thread)));
    return agentRecords(requests, project, { usage: lanes, ships: state.ships, pulls: Object.fromEntries(Object.entries(state.goals.pulls).flatMap(([url, status]) => status ? [[url, status]] : [])), tookBack });
  }, [project, state.requests, state.ships, state.goals.pulls, state.checkpoints, lanes, store]);
}

/** One line under New request's box when another agent's results were clearly kept more often here. It changes nothing. */
export function AgentHint({ project, chosen }: { project: string | null; chosen: AgentKind }) {
  const best = mostKept(useAgentRecords(project));
  return best && best.agent !== chosen
    ? <p className="mt-1 px-3 text-xs leading-[18px] text-fg-tertiary" title="From your own requests on this computer: Settings › Projects">{hintWords(best)}</p> : null;
}

/** Pull requests whose review the page reads. */
const READ = 30;
const HEAD = "px-2 py-2 text-left align-bottom text-xs font-medium text-fg-tertiary first:pl-4 last:pr-4";
const CELL = "px-2 py-2.5 align-top text-xs text-fg-secondary first:pl-4 last:pr-4";

export function AgentRecords({ project, projects, choose }: { project: string; projects: readonly { id: string; name: string }[]; choose: (id: string) => void }) {
  const records = useAgentRecords(project);
  const [open, setOpen] = useState<AgentKind | null>(null);
  useEffect(() => { void usage.load(); }, []);
  // What GitHub says about the newest pull requests' reviews, read as the Tasks page reads them, while this page is open.
  const [{ requests }, store] = useStore();
  const targets = useMemo(() => Object.values(requests).filter((request) => request.projectId === project && !request.cloud && request.publication?.pullRequest)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, READ).map((request) => request.publication!.pullRequest!.url).sort().join("\n"), [requests, project]);
  const { statuses } = usePullStatus(targets);
  useEffect(() => store.goals.saw(statuses), [statuses, store]);
  return (
    <SettingsGroup title="What happened to agents’ results" terms={["Agent", "Kept", "Best agent", ...projects.map((each) => each.name)]}
      description="Counted on this computer. Nothing is sent."
      more={<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 [&>dt]:text-fg-secondary">
        <dt>Kept</dt><dd>Published, or picked in a race.</dd>
        <dt>Not kept</dt><dd>Lost a race, or archived without publishing.</dd>
        <dt>Sent back</dt><dd>You wrote again after a finished turn, took part of the change back or rewound it.</dd>
        <dt>Reviews</dt><dd>Read from GitHub for the {READ} newest pull requests.</dd>
        <dt>Left out</dt><dd>Requests you removed, and the older part of a long chat. Figures need {ENOUGH} results.</dd>
      </dl>}
      action={<Select label="Project" size="sm" width="w-60" className="w-44 justify-between" value={project} onChange={choose}
        options={projects.map((each) => ({ value: each.id, label: each.name }))} />}>
      {records.length ? (
        <table className="w-full table-fixed border-collapse">
          <caption className="sr-only">What happened to each agent’s results in this project</caption>
          <thead>
            <tr className="border-b border-hairline">
              <th scope="col" className={`${HEAD} w-[24%]`}>Agent</th><th scope="col" className={HEAD}>Kept</th><th scope="col" className={HEAD}>Sent back</th>
              <th scope="col" className={`${HEAD} w-[18%]`}>Review asked for changes</th><th scope="col" className={HEAD}>Time each</th><th scope="col" className={HEAD}>Reported cost each</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {records.map((record) => <Row key={record.agent} record={record} open={open === record.agent} toggle={() => setOpen(open === record.agent ? null : record.agent)} />)}
          </tbody>
        </table>
      ) : <p className="px-4 py-4 text-fg-secondary">No agent has finished a change in this project yet.</p>}
    </SettingsGroup>
  );
}

function Row({ record, open, toggle }: { record: AgentRecord; open: boolean; toggle: () => void }) {
  const { results, kept, waiting, changed, published, reviewAsked, timed, activeMs, priced, costUSD, reviewed } = record;
  const enough = results >= ENOUGH;
  const of = (count: number, all: number) => `${count} of ${all}`;
  const each = (count: number, words: string) => (count ? <>{words}{count < results && <span className="block text-fg-tertiary">from {of(count, results)}</span>}</> : "Not reported");
  return (
    <Fragment>
      <tr>
        <th scope="row" className={`${CELL} text-left font-normal`}>
          <button type="button" aria-expanded={open} disabled={!results} onClick={toggle} className="flex max-w-full items-center gap-1.5 rounded-control text-[13px] text-fg">
            <ChevronRight size={12} aria-hidden className={`shrink-0 text-fg-tertiary transition-transform duration-150 ${open ? "rotate-90" : ""} ${results ? "" : "invisible"}`} />
            <ProductMark kind={record.agent} size={14} /><span className="truncate">{agentVoice(record.agent)}</span>
          </button>
          {waiting > 0 && <span className="mt-0.5 block pl-[18px] text-fg-tertiary">{waiting} not decided</span>}
        </th>
        {enough ? <>
          <td className={`${CELL} text-fg!`}>{keptWords(record)}</td>
          <td className={CELL}>{of(changed, results)}</td>
          <td className={CELL}>{!published ? "None published" : !reviewed ? "Not checked"
            : <>{of(reviewAsked, reviewed)}{reviewed < published && <span className="block text-fg-tertiary">{published - reviewed} not checked</span>}</>}</td>
          <td className={CELL}>{each(timed, durationWords(activeMs / timed))}</td>
          <td className={CELL}>{each(priced, dollarWords(costUSD / priced))}</td>
        </> : <td colSpan={5} className={CELL}>{keptWords(record)}</td>}
      </tr>
      {open && (
        <tr>
          <td colSpan={6} className="px-4 pt-0 pb-3 text-xs text-fg-secondary">
            <div className="grid grid-cols-2 gap-x-6 pl-[18px]">
              <Parts title="By model" rows={record.models.map((part) => ({ ...part, key: modelLabel(part.key) }))} />
              <Parts title="By kind of work" rows={record.kinds.map((part) => ({ ...part, key: kindWords(part.key) }))} />
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function Parts({ title, rows }: { title: string; rows: { key: string; kept: number; results: number }[] }) {
  return (
    <div>
      <p className="text-fg-tertiary">{title}</p>
      <ul>{rows.map((row) => <li key={row.key} className="mt-0.5 flex justify-between gap-3"><span className="truncate">{row.key}</span><span className="shrink-0">{keptWords(row)}</span></li>)}</ul>
    </div>
  );
}
