// Settings › Teams › What agents did: a team's record of its agents, newest first, by project and agent
// (model/agentAudit.ts). Read only; whose rows show is the server's. The agent is filtered there, the project here,
// since the record names a request and not its project.

import { Button, Select, StatusDot } from "@vixentio/ui";
import { User } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { backend } from "../ipc.ts";
import { AUDIT_AGENTS, AUDIT_PAGE, auditDetail, decided, didWhat, doer, ofProject, parseAudit, withOlder, type AuditRow } from "../model/agentAudit.ts";
import type { WorkItem } from "../model/work.ts";
import { createTeamReads, NOT_READ } from "../teamReads.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

const audit = createTeamReads({ sharing: (action, body) => backend.call("sharing", { ...body, action }), now: () => Date.now() }, "agentAuditRead", parseAudit);

const AGENTS = [{ value: "", label: "All agents" }, ...AUDIT_AGENTS];
const page = (share: string, agent: string) => ({ share, ...(agent ? { agent } : {}), limit: AUDIT_PAGE });

export function AgentAudit({ share, owner }: { share: string; owner: boolean }) {
  const [state, store] = useStore();
  const [agent, setAgent] = useState("");
  const [project, setProject] = useState("");
  const user = state.account?.signedIn && !state.localOnly ? state.account.userId : null;
  const key = `${share}:${agent}`;
  const read = useSyncExternalStore(audit.subscribe, () => audit.get()[key] ?? NOT_READ);
  useEffect(() => {
    audit.account(user);
    void audit.load(key, page(share, agent));
  }, [user, key, share, agent]);
  if (read.unavailable) return null;

  const projects = state.teamProjects.filter((each) => each.share === share);
  const value = read.value;
  const rows = value ? ofProject(value.rows, project || null, state.work.items) : [];
  const older = value?.next ?? null;
  return (
    <SettingsGroup title="What agents did" terms={["What agents did", "Audit", "Agents", "Refused", "Allowed"]}
      description={owner ? "By agents and people. Never code, output or a command’s arguments."
        : "For you and people in groups you manage. The team’s owner sees everyone’s."}
      action={<span className="flex shrink-0 items-center gap-2">
        {projects.length > 1 && <Select size="sm" label="Project" value={project} onChange={setProject}
          options={[{ value: "", label: "All projects" }, ...projects.map((each) => ({ value: each.project, label: each.name }))]} />}
        <Select size="sm" label="Agent" value={agent} onChange={setAgent} options={AGENTS} />
      </span>}
      footer={project && value ? "A project shows only steps on requests you can see in Team work." : undefined}>
      {!value ? (
        <div className="flex min-h-12 items-center gap-3 px-4 py-3 text-fg-secondary">
          <p className="min-w-0 flex-1" role={read.failure ? "alert" : undefined}>{read.failure ?? "Reading the team’s record…"}</p>
          {read.failure && <Button size="sm" variant="plain" disabled={read.loading} onClick={() => void audit.load(key, page(share, agent), { force: true })}>Try again</Button>}
        </div>
      ) : <>
        {rows.length > 0 ? (
          <ul aria-label="What agents did" className="divide-y divide-hairline">
            {rows.map((each) => <Step key={each.seq} row={each} item={state.work.items.find((item) => item.id.toLowerCase() === each.work)} open={(item) => store.openWork(item)} />)}
          </ul>
        ) : <p className="px-4 py-4 text-fg-secondary">{older !== null ? "None in the steps read so far." : agent || project ? "Nothing matches." : "Nothing recorded yet."}</p>}
        {(older !== null || read.failure) && (
          <div className="flex items-center gap-3 px-4 py-2">
            {older !== null && <Button size="sm" variant="plain" className="-ml-2" disabled={read.loading} onClick={() => void audit.load(key, { ...page(share, agent), before: older }, { merge: withOlder })}>
              {read.loading ? "Reading…" : "Show older"}
            </Button>}
            {read.failure && <p role="alert" className="text-xs text-danger">{read.failure}</p>}
          </div>
        )}
      </>}
    </SettingsGroup>
  );
}

function Step({ row, item, open }: { row: AuditRow; item: WorkItem | undefined; open: (item: WorkItem) => void }) {
  const result = decided(row.decision);
  const when = new Date(row.at);
  const detail = auditDetail(row);
  return (
    <li className="flex min-h-12 items-center gap-3 px-4 py-2">
      {row.agent ? <ProductMark kind={row.agent} size={16} /> : <User size={16} aria-hidden className="shrink-0 text-fg-tertiary" />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-fg"><span className="font-medium">{doer(row)}</span> {didWhat(row)}</p>
        <p className="mt-0.5 flex min-w-0 gap-1 text-xs text-fg-secondary">
          {item && <button className="min-w-0 truncate hover:text-fg hover:underline" onClick={() => open(item)}>{item.title}</button>}
          {detail && <span className="min-w-0 truncate">{item ? "· " : ""}{detail}</span>}
        </p>
      </div>
      <StatusDot tone={result.tone} word={result.word} className="w-20 shrink-0 text-xs text-fg-secondary" />
      <time dateTime={when.toISOString()} title={when.toLocaleString()} className="w-24 shrink-0 text-right text-xs text-fg-tertiary tabular-nums">
        {when.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}
      </time>
    </li>
  );
}
