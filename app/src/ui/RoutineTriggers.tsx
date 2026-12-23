import { Button, FIELD, Menu, MenuItem, OBJECT, Segmented, Select, StatusDot } from "@vixentio/ui";
import {
  Check, Copy, ExternalLink, GitPullRequest, KeyRound, Pause, Pencil, Play, Plus, RefreshCw, ShieldAlert,
  Trash2, Webhook, Zap,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { dayWord, runsByItselfWord } from "../model/bots.ts";
import type { TeamProject } from "../model/cloud.ts";
import {
  defaultEventConfig, deliveryOutcomeWord, deliveryTone, EVENT_TRIGGER_KINDS, eventConfigFromTrigger,
  eventTriggerProblem, eventTriggerRights, GITHUB_TRIGGER_KINDS, MAXIMUM_BRIEF, MAXIMUM_LABEL, MAXIMUM_TITLE,
  TRIGGER_KIND_DETAILS, TRIGGER_KIND_TITLES, triggerFilterSummary, triggerPausedLine, triggerTitle,
  webhookCurlExample, webhookEndpoint,
  type EventTrigger, type EventTriggerConfig, type EventTriggerKind, type TriggerDelivery, type WebhookSecretReveal,
} from "../model/routineTriggers.ts";
import { triggersKey } from "../routineTriggersStore.ts";
import { CloudEnvLink } from "./CloudEnvironment.tsx";
import { useCopy } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

const WELL = "w-full rounded-control border border-hairline bg-surface-content px-2.5 py-2 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";
const HEADING = "mt-7 mb-2 text-xs font-medium text-fg-secondary";

/**
 * Event triggers for a team's projects: GitHub issues, failed checks, review comments and webhook routines, plus
 * recent deliveries (including skip reasons), pause/resume, and one-time webhook secret display (never stored or logged).
 */
export function RoutineTriggers({
  share, teamTitle, role, projects, initialProject,
}: {
  share: string; teamTitle: string; role: string; projects: TeamProject[]; initialProject?: string;
}) {
  const [state, store] = useStore();
  const [chosenProject, setChosenProject] = useState<string>(initialProject ?? projects[0]?.project ?? "");
  const link = projects.find((p) => p.project === chosenProject) ?? projects[0] ?? null;
  const [editing, setEditing] = useState<{ existing: EventTrigger | null; draft: EventTriggerConfig } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const key = link ? triggersKey(share, link.project) : "";
  const entry = key ? state.routineTriggers.projects[key] : undefined;
  const data = entry?.data ?? null;
  const secretReveal = state.routineTriggers.secretReveal;
  const me = state.account?.userId ?? null;

  useEffect(() => {
    if (!link) return;
    void store.routineTriggers.load(share, link.project);
  }, [share, link?.project, store]);

  // Switching project clears any transient one-time secret reveal and open form.
  const selectProject = (next: string) => {
    setChosenProject(next);
    setEditing(null);
    setConfirmDelete(null);
    store.routineTriggers.clearSecret();
  };

  if (!link) {
    return (
      <article aria-label="Event triggers" className="max-w-[720px]">
        <div className="flex min-h-7 items-center gap-2">
          <Zap size={17} aria-hidden className="shrink-0 text-fg-secondary" />
          <h2 className="title-pane min-w-0 truncate">Event triggers</h2>
          <span className="shrink-0 text-xs text-fg-tertiary">{teamTitle}</span>
        </div>
        <p className="mt-6 text-fg-secondary">This team has no projects yet.</p>
      </article>
    );
  }

  const hasKind = (kind: EventTriggerKind) => data?.triggers.some((t) => t.kind === kind) ?? false;
  const busy = !!entry?.pending;
  const now = Date.now();

  const startNew = (kind: EventTriggerKind) => {
    store.routineTriggers.clearMessages(share, link.project);
    setConfirmDelete(null);
    setEditing({ existing: null, draft: defaultEventConfig(kind) });
  };

  const startEdit = (trigger: EventTrigger) => {
    store.routineTriggers.clearMessages(share, link.project);
    setConfirmDelete(null);
    setEditing({ existing: trigger, draft: eventConfigFromTrigger(trigger) });
  };

  return (
    <article aria-label={`Event triggers for ${link.name}`} className="max-w-[720px]">
      <div className="flex min-h-8 flex-wrap items-center gap-2.5">
        <Zap size={17} aria-hidden className="shrink-0 text-fg-secondary" />
        <h2 className="title-pane min-w-0 truncate">Event triggers</h2>
        <span className="shrink-0 text-xs text-fg-tertiary">{teamTitle}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          {projects.length > 1 ? (
            <Select
              size="sm"
              label="Project"
              mono
              value={link.project}
              onChange={selectProject}
              options={projects.map((p) => ({ value: p.project, label: p.name }))}
            />
          ) : (
            <span className="font-mono text-xs text-fg-secondary">{link.name}</span>
          )}
          <Button
            size="sm"
            variant="plain"
            aria-label="Refresh triggers"
            title="Refresh"
            disabled={!!entry?.loading}
            onClick={() => void store.routineTriggers.load(share, link.project, true)}
          >
            <RefreshCw size={13} className={entry?.loading ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>
          {data?.canEdit && !editing && (
            <Menu
              label="Add trigger"
              place="below-right"
              width="w-64"
              trigger={
                <span className="inline-flex h-7 items-center gap-1.5 rounded-control bg-accent-fill px-2.5 text-xs font-medium text-on-accent hover:opacity-90">
                  <Plus size={13} aria-hidden />Add trigger
                </span>
              }
            >
              {EVENT_TRIGGER_KINDS.map((kind) => {
                const isGitHub = GITHUB_TRIGGER_KINDS.includes(kind);
                const disabled = (isGitHub && (!data.repository || hasKind(kind)));
                const note = isGitHub && !data.repository
                  ? "Link a GitHub repository first"
                  : isGitHub && hasKind(kind)
                    ? "Already configured"
                    : undefined;
                return (
                  <MenuItem key={kind} disabled={disabled} onClick={() => startNew(kind)}>
                    <span className="flex min-w-0 flex-col">
                      <span className="font-medium text-fg">{TRIGGER_KIND_TITLES[kind]}</span>
                      {note && <span className="text-xs text-fg-tertiary">{note}</span>}
                    </span>
                  </MenuItem>
                );
              })}
            </Menu>
          )}
        </span>
      </div>

      <p className="mt-2 text-xs text-fg-secondary">
        Start requests from GitHub events or webhook calls. Each trigger makes a Draft until the team’s owner turns on auto-start on the web.
        {data?.repository ? (
          <> GitHub events come from <code className="font-mono text-fg">{data.repository}</code>.</>
        ) : data ? (
          <> Link this project’s GitHub repository on the web to add GitHub issue, check or review triggers; webhooks work without one.</>
        ) : null}
      </p>

      <div className="mt-2 border-y border-hairline py-1">
        <CloudEnvLink share={share} project={link.project} projectName={link.name} />
      </div>

      {data && !data.canEdit && (
        <p role="status" className="mt-3 rounded-row bg-surface-raised px-3 py-2 text-xs text-fg-secondary">
          {role === "viewer" || role === "commenter"
            ? `Read-only for your role (${role}). Only the team’s editors and owner can add, pause or change event triggers.`
            : "Read-only. Only the team’s editors and owner can add, pause or change event triggers."}
        </p>
      )}

      {secretReveal && (
        <WebhookSecretBanner
          reveal={secretReveal}
          onDismiss={() => store.routineTriggers.clearSecret()}
        />
      )}

      {entry?.problem && !editing && <p role="alert" className="mt-3 text-xs text-danger">{entry.problem}</p>}
      {entry?.notice && !entry.problem && <p role="status" className="mt-3 text-xs text-fg-secondary">{entry.notice}</p>}

      {editing && data && (
        <TriggerEditor
          key={editing.existing?.id ?? `new:${editing.draft.kind}`}
          share={share}
          project={link.project}
          repository={data.repository}
          existing={editing.existing}
          initial={editing.draft}
          busy={busy}
          serverProblem={entry?.problem ?? null}
          onDone={() => setEditing(null)}
          onCancel={() => {
            setEditing(null);
            store.routineTriggers.clearMessages(share, link.project);
          }}
        />
      )}

      {!data && entry?.failure ? (
        <div className="mt-6 flex items-center gap-3">
          <p role="alert" className="text-danger">{entry.failure}</p>
          <Button size="sm" onClick={() => void store.routineTriggers.load(share, link.project, true)}>Try again</Button>
        </div>
      ) : !data ? (
        <p className="mt-6 text-fg-tertiary">Reading event triggers…</p>
      ) : (
        <>
          <h3 className={HEADING}>Triggers</h3>
          {data.triggers.length === 0 ? (
            <div className={`${OBJECT} px-4 py-5 text-xs text-fg-secondary`}>
              <p className="font-medium text-fg">No event triggers yet</p>
              <p className="mt-1">
                {data.canEdit
                  ? "Add a GitHub trigger (issues, failed checks, review comments) or a webhook routine to start work from external events."
                  : "No GitHub or webhook triggers are configured for this project yet."}
              </p>
            </div>
          ) : (
            <ul className={`${OBJECT} divide-y divide-hairline`}>
              {data.triggers.map((trigger) => (
                <TriggerRow
                  key={trigger.id}
                  trigger={trigger}
                  role={role}
                  userId={me}
                  canEdit={data.canEdit}
                  webhookBase={data.webhookBase}
                  busy={busy}
                  confirmingDelete={confirmDelete === trigger.id}
                  onRequestDelete={() => setConfirmDelete(trigger.id)}
                  onCancelDelete={() => setConfirmDelete(null)}
                  onConfirmDelete={async () => {
                    setConfirmDelete(null);
                    await store.routineTriggers.remove(share, link.project, trigger);
                  }}
                  onEdit={() => startEdit(trigger)}
                  onPause={() => void store.routineTriggers.pause(share, link.project, trigger)}
                  onResume={() => void store.routineTriggers.resume(share, link.project, trigger)}
                  onRotate={() => void store.routineTriggers.rotateSecret(share, link.project, trigger)}
                  now={now}
                />
              ))}
            </ul>
          )}

          <h3 className={HEADING}>Recent deliveries</h3>
          {data.deliveries.length === 0 ? (
            <p className="text-xs text-fg-tertiary">No deliveries recorded for this project yet.</p>
          ) : (
            <ul className={`${OBJECT} divide-y divide-hairline`}>
              {data.deliveries.map((event) => (
                <DeliveryRow key={event.id} event={event} now={now} />
              ))}
            </ul>
          )}
        </>
      )}
    </article>
  );
}

/**
 * Shown ONCE after creating a webhook or rotating its secret. Never persisted or logged.
 */
export function WebhookSecretBanner({ reveal, onDismiss }: { reveal: WebhookSecretReveal; onDismiss: () => void }) {
  const copySecret = useCopy(reveal.secret);
  const copyUrl = useCopy(reveal.endpoint ?? "");
  const curl = reveal.endpoint ? webhookCurlExample(reveal.endpoint) : null;
  const copyCurl = useCopy(curl ?? "");

  return (
    <section aria-label="Webhook secret" role="status" className={`${OBJECT} mt-4 flex flex-col gap-3 p-4`}>
      <div className="flex items-start gap-2.5">
        <ShieldAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-fg">Save the webhook secret for {reveal.title}</h3>
          <p className="mt-0.5 text-xs text-fg-secondary">
            This secret is shown once and never stored or logged by Vix Code. If you lose it, rotate the secret to make a new one.
          </p>
        </div>
        <Button size="sm" variant="primary" onClick={onDismiss}>Done, hide secret</Button>
      </div>

      <div className="flex flex-col gap-2 text-xs">
        <div className="flex items-center gap-2 rounded-control border border-hairline bg-surface-content px-2.5 py-1.5">
          <span className="w-20 shrink-0 text-fg-tertiary">Secret</span>
          <code className="selectable min-w-0 flex-1 truncate font-mono text-fg">{reveal.secret}</code>
          <Button size="sm" variant="plain" onClick={copySecret.copy}>
            {copySecret.copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
            {copySecret.copied ? "Copied" : "Copy secret"}
          </Button>
        </div>

        {reveal.endpoint && (
          <div className="flex items-center gap-2 rounded-control border border-hairline bg-surface-content px-2.5 py-1.5">
            <span className="w-20 shrink-0 text-fg-tertiary">Address</span>
            <code className="selectable min-w-0 flex-1 truncate font-mono text-fg-secondary">{reveal.endpoint}</code>
            <Button size="sm" variant="plain" onClick={copyUrl.copy}>
              {copyUrl.copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
              {copyUrl.copied ? "Copied" : "Copy address"}
            </Button>
          </div>
        )}

        {curl && (
          <div className="rounded-control border border-hairline bg-surface-content p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-fg-tertiary">Example call (pass the secret in an environment variable)</span>
              <Button size="sm" variant="plain" onClick={copyCurl.copy}>
                {copyCurl.copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
                {copyCurl.copied ? "Copied" : "Copy curl"}
              </Button>
            </div>
            <pre className="selectable overflow-x-auto font-mono text-[11px] leading-4 text-fg-secondary">{curl}</pre>
          </div>
        )}
      </div>
    </section>
  );
}

function TriggerRow({
  trigger, role, userId, canEdit, webhookBase, busy, confirmingDelete,
  onRequestDelete, onCancelDelete, onConfirmDelete, onEdit, onPause, onResume, onRotate, now,
}: {
  trigger: EventTrigger;
  role: string;
  userId: string | null;
  canEdit: boolean;
  webhookBase: string | null;
  busy: boolean;
  confirmingDelete: boolean;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onEdit: () => void;
  onPause: () => void;
  onResume: () => void;
  onRotate: () => void;
  now: number;
}) {
  const rights = eventTriggerRights(trigger, role, userId, canEdit);
  const pausedLine = triggerPausedLine(trigger);
  const endpoint = trigger.kind === "webhook" ? webhookEndpoint(webhookBase, trigger.id) : null;
  const copyEndpoint = useCopy(endpoint ?? "");
  const Icon = trigger.kind === "webhook" ? Webhook : GitPullRequest;

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Icon size={14} aria-hidden className="shrink-0 text-fg-secondary" />
        <span className="min-w-0 truncate font-medium text-fg">{triggerTitle(trigger)}</span>
        <StatusDot tone={trigger.enabled ? "review" : "done"} word={trigger.enabled ? "On" : "Paused"} className="text-xs" />
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {rights.canPause && (
            <Button size="sm" variant="plain" disabled={busy} onClick={onPause}>
              <Pause size={12} aria-hidden />Pause
            </Button>
          )}
          {rights.canResume && (
            <Button size="sm" variant="plain" disabled={busy} onClick={onResume}>
              <Play size={12} aria-hidden />Resume
            </Button>
          )}
          {rights.canEdit && (
            <Button size="sm" variant="plain" disabled={busy} onClick={onEdit}>
              <Pencil size={12} aria-hidden />Edit
            </Button>
          )}
          {rights.canRotateSecret && (
            <Button size="sm" variant="plain" disabled={busy} onClick={onRotate}>
              <KeyRound size={12} aria-hidden />Rotate secret
            </Button>
          )}
          {rights.canDelete && !confirmingDelete && (
            <Button size="sm" variant="plain" disabled={busy} aria-label={`Delete ${triggerTitle(trigger)}`} onClick={onRequestDelete}>
              <Trash2 size={12} aria-hidden />
            </Button>
          )}
        </span>
      </div>

      <p className="text-xs text-fg-secondary">{triggerFilterSummary(trigger)}</p>

      {endpoint && (
        <div className="flex items-center gap-1.5 text-xs text-fg-tertiary">
          <span>Address</span>
          <code className="selectable min-w-0 truncate font-mono text-[11px] text-fg-secondary">{endpoint}</code>
          <button
            type="button"
            onClick={copyEndpoint.copy}
            aria-label="Copy webhook address"
            title={copyEndpoint.copied ? "Copied" : "Copy address"}
            className="flex size-5 shrink-0 items-center justify-center rounded-control text-fg-tertiary hover:bg-hover hover:text-fg"
          >
            {copyEndpoint.copied ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-tertiary">
        <span>{runsByItselfWord(trigger.autoStart)}</span>
        {trigger.ownerName && <span>Owned by {trigger.ownerName}</span>}
        {(trigger.today.made > 0 || trigger.today.skipped > 0) && (
          <span className="tabular-nums">Today: {trigger.today.made} made, {trigger.today.skipped} skipped</span>
        )}
        {trigger.lastFiredAt && <span>Last fired {dayWord(trigger.lastFiredAt, now)}</span>}
      </div>

      {pausedLine && <p className="text-xs text-warning">{pausedLine}</p>}
      {rights.why && canEdit && <p className="text-xs text-fg-tertiary">{rights.why}</p>}

      {confirmingDelete && (
        <div role="group" aria-label={`Confirm delete ${triggerTitle(trigger)}`} className="mt-1 flex flex-wrap items-center gap-2 rounded-row bg-surface-raised px-3 py-2 text-xs">
          <span className="mr-auto text-fg-secondary">Delete “{triggerTitle(trigger)}”? Requests it already made stay.</span>
          <Button size="sm" variant="danger" disabled={busy} onClick={onConfirmDelete}>Delete</Button>
          <Button size="sm" disabled={busy} onClick={onCancelDelete}>Cancel</Button>
        </div>
      )}
    </li>
  );
}

function TriggerEditor({
  share, project, repository, existing, initial, busy, serverProblem, onDone, onCancel,
}: {
  share: string;
  project: string;
  repository: string | null;
  existing: EventTrigger | null;
  initial: EventTriggerConfig;
  busy: boolean;
  serverProblem: string | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [, store] = useStore();
  const [draft, setDraft] = useState<EventTriggerConfig>(initial);
  const localProblem = eventTriggerProblem(draft, repository);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (localProblem || busy) return;
    const saved = await store.routineTriggers.save(share, project, draft, existing);
    if (saved) onDone();
  };

  return (
    <form onSubmit={onSubmit} aria-label={existing ? `Edit ${TRIGGER_KIND_TITLES[draft.kind]}` : `Add ${TRIGGER_KIND_TITLES[draft.kind]}`}
      className={`${OBJECT} mt-4 flex flex-col gap-4 p-4`} aria-busy={busy}>
      <div>
        <h3 className="font-medium text-fg">{existing ? `Edit ${TRIGGER_KIND_TITLES[draft.kind]}` : `Add ${TRIGGER_KIND_TITLES[draft.kind]}`}</h3>
        <p className="mt-0.5 text-xs text-fg-secondary">{TRIGGER_KIND_DETAILS[draft.kind]}</p>
      </div>

      {draft.kind === "github_issue" && (
        <div className="flex flex-col gap-3">
          <label className="flex max-w-xs flex-col gap-1.5">
            <span className="text-xs font-medium text-fg-secondary">Issue label filter</span>
            <input
              className={`${FIELD} font-mono`}
              maxLength={MAXIMUM_LABEL}
              disabled={busy}
              value={draft.config.label}
              placeholder="vixentio"
              onChange={(e) => setDraft({ kind: "github_issue", config: { ...draft.config, label: e.target.value } })}
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-fg">
            <input
              type="checkbox"
              className="size-3.5 accent-fg"
              disabled={busy}
              checked={draft.config.mentions}
              onChange={(e) => setDraft({ kind: "github_issue", config: { ...draft.config, mentions: e.target.checked } })}
            />
            Also trigger when a teammate writes @vixentio on an issue
          </label>
        </div>
      )}

      {draft.kind === "ci_failure" && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-fg-secondary">Pull request filter</span>
          <Segmented<"vixentio" | "pull_requests">
            label="Which pull requests"
            value={draft.config.branches}
            onChange={(branches) => !busy && setDraft({ kind: "ci_failure", config: { branches } })}
            options={[
              { value: "vixentio", label: "Vixentio’s pull requests", disabled: busy },
              { value: "pull_requests", label: "Any pull request", disabled: busy },
            ]}
          />
        </div>
      )}

      {draft.kind === "review_comments" && (
        <label className="flex items-center gap-2 text-xs text-fg">
          <input
            type="checkbox"
            className="size-3.5 accent-fg"
            disabled={busy}
            checked={draft.config.includeComments}
            onChange={(e) => setDraft({ kind: "review_comments", config: { includeComments: e.target.checked } })}
          />
          Also trigger on general review comments, not only requested changes
        </label>
      )}

      {draft.kind === "webhook" && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-fg-secondary">Title</span>
            <input
              className={FIELD}
              maxLength={MAXIMUM_TITLE}
              disabled={busy}
              placeholder="Failed deploy follow-up"
              value={draft.config.title}
              onChange={(e) => setDraft({ kind: "webhook", config: { ...draft.config, title: e.target.value } })}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-fg-secondary">What the agent does each time</span>
            <textarea
              className={`${WELL} min-h-24 resize-y`}
              rows={4}
              maxLength={MAXIMUM_BRIEF}
              disabled={busy}
              placeholder="Inspect the failing deployment context and prepare a fix."
              value={draft.config.brief}
              onChange={(e) => setDraft({ kind: "webhook", config: { ...draft.config, brief: e.target.value } })}
            />
          </label>
          {!existing && (
            <p className="text-xs text-fg-tertiary">
              Saving creates a one-time Bearer secret. Copy it right away; it is never shown again.
            </p>
          )}
        </div>
      )}

      {(localProblem || serverProblem) && (
        <p role="alert" className="text-xs text-danger">{localProblem ?? serverProblem}</p>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-hairline pt-3">
        <Button size="sm" type="button" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" disabled={busy || localProblem !== null}>
          {busy ? "Saving…" : existing ? "Save changes" : "Add trigger"}
        </Button>
      </div>
    </form>
  );
}

function DeliveryRow({ event, now }: { event: TriggerDelivery; now: number }) {
  const [state, store] = useStore();
  const item = event.work ? state.work.items.find((w) => w.id === event.work) : undefined;
  const outcome = deliveryOutcomeWord(event);
  const tone = deliveryTone(event);
  const title = event.workTitle || event.label || TRIGGER_KIND_TITLES[event.kind];
  const detail = [
    TRIGGER_KIND_TITLES[event.kind],
    event.label && event.label !== title ? event.label : null,
    event.at ? dayWord(event.at, now) : null,
  ].filter(Boolean).join(" · ");

  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-xs">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-fg" title={title}>{title}</p>
        <p className="truncate text-fg-tertiary">{detail}</p>
      </div>
      <StatusDot tone={tone} word={outcome} className="shrink-0" />
      {event.work && (
        <Button size="sm" variant="plain" onClick={() => (item ? store.openWork(item) : void store.openOnWeb(event.work!))}>
          {item ? "Open" : <>Web<ExternalLink size={11} aria-hidden /></>}
        </Button>
      )}
    </li>
  );
}
