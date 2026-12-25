import { Button, Menu, MenuItem, PICKER_SM, StatusDot } from "@vixentio/ui";
import { Check, ChevronDown, Monitor } from "lucide-react";
import { useEffect } from "react";

import { projectKey } from "../computerStore.ts";
import { agentPick, askedMode, canWithdraw, computersOption, requestOpen, requestStanding, type HostComputer } from "../model/computers.ts";
import type { WorkItem } from "../model/work.ts";
import { useStore } from "./useStore.ts";

/** One computer in a menu: its name, what the person wrote about it when it's theirs, then its state and what it's doing, or why it can't take work now. */
export function ComputerItem({ computer, chosen = false, choose }: { computer: HostComputer; chosen?: boolean; choose: () => void }) {
  const [{ computerNotes }] = useStore();
  const note = computer.own ? computerNotes.notes[computer.device] : undefined;
  return (
    <MenuItem role="menuitemradio" aria-checked={chosen} disabled={!computer.can} onClick={choose}>
      <Monitor size={14} aria-hidden className="mt-0.5 shrink-0 self-start" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{computer.label}</span>
        {note && <span className="text-xs text-fg-secondary">{note}</span>}
        <span className="flex min-w-0 items-baseline gap-1.5 text-xs text-fg-tertiary">
          <StatusDot {...computer.status} className="shrink-0" />{computer.detail && <span className="min-w-0">{computer.detail}</span>}
        </span>
      </span>
      {chosen && <Check size={13} aria-hidden className="ml-auto shrink-0 text-accent" />}
    </MenuItem>
  );
}

/** The person's request to a computer, on its team request's page until its run shows there: who it waits for and Cancel
 *  request, or why it didn't start and the other computers to ask instead. Null when there is nothing to say. */
export function useComputerRequest(item: WorkItem, runs: number) {
  const [{ computers }] = useStore();
  const newest = computers.requests[item.id]?.list?.[0];
  const standing = newest ? requestStanding(newest) : null;
  // Once the request runs, however it was started, an answer that came to nothing is history.
  return newest && standing && (requestOpen(newest) || !runs) ? { request: newest, standing } : null;
}

export function ComputerRequestRow({ item, shown }: { item: WorkItem; shown: NonNullable<ReturnType<typeof useComputerRequest>> }) {
  const [state, store] = useStore();
  const { request, standing } = shown;
  const { busy, problem, failure } = state.computers.requests[item.id]!;
  const ended = !requestOpen(request);
  const link = state.teamProjects.find((project) => project.share === item.share && project.project === item.project) ?? null;
  const hosts = link ? state.computers.hosts[projectKey(link)] : undefined;
  useEffect(() => { if (ended && link) void store.computers.load(link); }, [ended, link, store]);
  const option = computersOption({ signedIn: !!state.account?.signedIn, localOnly: state.localOnly, teamError: state.teamError, project: link,
    list: hosts?.list ?? null, failure: hosts?.failure ?? null });
  return (
    <div className="py-2" aria-label="Request to another computer">
      <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1.5">
        <StatusDot {...standing.status} className="shrink-0" />
        <p role="status" className="mr-auto min-w-0 text-fg-secondary">{standing.line}</p>
        {canWithdraw(request) && <Button disabled={busy} onClick={() => void store.computers.cancel(request)}>Cancel request</Button>}
        {ended && (
          <Menu place="below-right" width="w-80" panelLabel="Ask another computer" panelClassName="max-h-[50vh] overflow-y-auto"
            triggerClassName={`${PICKER_SM} text-fg-secondary`} trigger={<>Ask another computer<ChevronDown size={12} aria-hidden /></>}>
            {option.reason ? <p className="px-2 py-1.5 text-xs leading-4 text-fg-tertiary">{option.reason}</p>
              : hosts!.list!.map((computer) => <ComputerItem key={computer.key} computer={computer}
                choose={() => { if (!busy) void store.computers.again(item, computer, askedMode(computer, request.mode), agentPick(computer, request.pick)); }} />)}
          </Menu>
        )}
      </div>
      {problem ? <p role="alert" className="text-xs text-danger">{problem}</p>
        : failure && <p role="status" className="text-xs text-warning">Can’t check on it right now. {failure}</p>}
    </div>
  );
}
