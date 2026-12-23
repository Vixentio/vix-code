import { Button, CardState, DIALOG, ICON_TRIGGER, Menu, MenuItem, OBJECT } from "@vixentio/ui";
import { ArrowRight, Cloud, CloudUpload, Ellipsis, LockKeyhole } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { formatVix, regionLabel } from "../model/cloud.ts";
import { THIS_HOST } from "../model/words.ts";
import { CLOUD_HOST } from "./selectors.ts";
import { useStore } from "./useStore.ts";

export function MoveMenu({ task }: { task: string }) {
  const [{ moves, host }, { moving }] = useStore();
  if (!moves.options[task]) return null;
  return (
    <Menu label="Lane menu" triggerClassName={ICON_TRIGGER} trigger={<Ellipsis size={16} />} place="below-right" width="w-48">
      <MenuItem disabled={!!host.pending} onClick={() => moving.open(task)}>
        <CloudUpload size={14} />Move to cloud
      </MenuItem>
    </Menu>
  );
}

/** The asks to move a hosted lane to the cloud, or only the one for `only` (a task). */
export function MoveRequests({ only }: { only?: string } = {}) {
  const [{ moves, host }, store] = useStore();
  return moves.asks.filter(ask => !only || ask.task === only).map(ask => {
    const run = host.live.tasks.find(t => t.id === ask.task);
    if (!run) return null;
    return (
      <article key={ask.id} className={`${OBJECT} p-4 wrap-anywhere`}>
        {/* Its state line first: who asks to move it, then the lane and where it runs now. */}
        <CardState context={`${ask.author || "A teammate"} asks to move this lane to the cloud`} />
        <h2 className="mt-2.5 text-[15px] leading-[22px] font-medium">{run.title || "Hosted run"}</h2>
        <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary">
          {run.project && <><code className="font-mono text-[11px]">{run.project}</code><span aria-hidden className="text-fg-tertiary">·</span></>}
          {run.agent && <><span>{run.agent}</span><span aria-hidden className="text-fg-tertiary">·</span></>}
          <span>{THIS_HOST.name}</span>
          <ArrowRight size={12} aria-hidden className="text-fg-tertiary" /><span className="sr-only">to</span>
          <span className="inline-flex items-center gap-1"><Cloud size={12} aria-hidden />{CLOUD_HOST}</span>
          {run.status?.word && <><span aria-hidden className="text-fg-tertiary">·</span><span>{run.status.word}</span></>}
        </p>
        {moves.errors[ask.id] && <p role="alert" className="mt-2 text-warning">{moves.errors[ask.id]}</p>}
        <div className="mt-3.5 flex flex-wrap gap-2">
          <Button disabled={!!host.pending} onClick={() => store.moving.open(ask.task)}>Review move</Button>
          <Button variant="plain" onClick={() => store.show({ kind: "hosted", id: ask.task })}>Open lane</Button>
          <Button variant="plain" className="ml-auto" onClick={() => void store.moving.dismiss(ask.id)}>{ask.declineRevision ? "Decline" : "Dismiss"}</Button>
        </div>
      </article>
    );
  });
}

export function MoveConsent() {
  const [{ host, moves }, { moving }] = useStore();
  const [history, include] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Cancel first, as in the other confirmations (showModal would focus the checkbox).
    dialog.querySelector<HTMLElement>("[data-cancel]")?.focus();
    return () => dialog.close();
  }, []);
  const { consent, pending } = moves;
  const available = consent.every(id => moves.options[id]);
  return (
    <dialog ref={ref} aria-labelledby="move-title" onCancel={e => { e.preventDefault(); moving.close(); }}
      className={`m-auto ${DIALOG}`}>
      <h2 id="move-title" className="flex items-center gap-2 title-section">
        <CloudUpload size={15} className="text-fg-secondary" />
        {consent.length > 1 ? `Move ${consent.length} running agents to the cloud?` : "Move to cloud?"}
      </h2>
      {consent.map(id => {
        const task = host.live.tasks.find(t => t.id === id);
        const option = moves.options[id];
        return <div key={id} className="border-b border-hairline py-4 wrap-anywhere">
          <p className="font-medium">{task?.title}</p>
          {option && <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary">
            <span>{option.link.teamTitle}</span><span aria-hidden className="text-fg-tertiary">·</span>
            <code className="font-mono text-[11px]">{option.link.name}</code><span aria-hidden className="text-fg-tertiary">·</span>
            <span>{regionLabel(option.region)}</span><span aria-hidden className="text-fg-tertiary">·</span>
            <span>Cap <code className="font-mono text-[11px] tabular-nums">{formatVix(option.capMilli)}</code></span>
            {option.ownKey && <><span aria-hidden className="text-fg-tertiary">·</span><span>Team model key</span></>}
          </p>}
          {moves.errors[id] && <p role="alert" className="mt-2 text-warning">{moves.errors[id]}</p>}
        </div>;
      })}
      <div className="space-y-3 py-4 leading-5">
        <p>The recorded change moves with the project and revision details needed to apply it. The cloud host can already read the team request. {THIS_HOST.name} stops only after the cloud takes over.</p>
        <label className="flex cursor-pointer items-start gap-2">
          <input type="checkbox" className="mt-1 shrink-0 accent-fg" checked={history} disabled={pending} onChange={e => include(e.target.checked)} />
          <span>
            <span className="font-medium">Include the conversation</span>
            <span className="block text-xs leading-5 text-fg-secondary">Adds the request, plan, constraints and validation notes, plus recent guidance and recent agent messages.</span>
          </span>
        </label>
        <p className="text-xs leading-5 text-fg-secondary">Logins, local MCP servers, environment variables, personal settings, private CLI history and tool output stay on {THIS_HOST.inSentence}.</p>
        <p className="flex items-start gap-2 text-xs leading-5 text-fg-secondary">
          <LockKeyhole size={14} className="mt-0.5 shrink-0" />
          The package is scanned for secrets, then sealed on {THIS_HOST.inSentence} so only the receiving cloud host can open it.
        </p>
      </div>
      {!available && !pending && <p role="alert" className="mb-3 text-warning">This lane is no longer available to move.</p>}
      <div className="flex justify-end gap-2">
        <Button data-cancel disabled={pending} onClick={moving.close}>Cancel</Button>
        <Button variant="primary" disabled={!available || pending} onClick={() => void moving.confirm(history)}>
          {pending ? "Waiting for cloud…" : "Move to cloud"}
        </Button>
      </div>
    </dialog>
  );
}
