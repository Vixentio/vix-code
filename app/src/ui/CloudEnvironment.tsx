import { useWindow } from "@vixentio/ui/window";
import { Button, OBJECT, Select, StatusDot } from "@vixentio/ui";
import { AlertTriangle, Layers, RefreshCw, RotateCcw, Sparkles } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { cloudEnvKey } from "../cloudEnvironmentStore.ts";
import { dayWord } from "../model/bots.ts";
import { formatVix, type TeamProject } from "../model/cloud.ts";
import {
  buildFailureReason, canEditEnvironment, environmentBadgeSummary, environmentFailedWarning, IDLE_CHOICES, idleWord,
  isDefaultEnvironment, parseLines, recipeProblem, runEnvironmentSummary, SERVICE_NAMES, SERVICES, templateDetailLine,
  templateStatus, type CloudEnvironment as CloudEnv, type Service,
} from "../model/cloudEnvironment.ts";
import { Chip, META, Setting, SETTING, SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

const WELL = "w-full rounded-control border border-hairline bg-surface-content px-2.5 py-2 font-mono text-xs leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";
const POLL_MS = 20_000;

const IDLE_OPTIONS = [
  { value: "default", label: "After 10 idle minutes (default)" },
  ...IDLE_CHOICES.map((m) => ({ value: String(m), label: idleWord(m) })),
];

/**
 * Settings › Team setup › Cloud environment: what a cloud run of a team project starts with (install steps, variable
 * names whose values live in project secrets, services and idle sleep), template builds, and reset to default.
 * Only the team's owner may edit; everyone else sees it read-only with the reason.
 */
export function CloudEnvironment({ projects }: { projects: TeamProject[] }) {
  const [state, store] = useStore();
  const [chosen, setChosen] = useState<string | null>(null);
  const link = projects.find((each) => each.project === chosen) ?? projects[0]!;
  const key = cloudEnvKey(link.share, link.project);
  const entry = state.cloudEnvironment.projects[key];
  const env = entry?.env ?? null;
  const win = useWindow();
  const building = env?.lastBuild?.state === "building";

  useEffect(() => {
    void store.cloudEnvironment.load(link.share, link.project);
  }, [link.share, link.project, store]);

  useEffect(() => {
    if (!building) return;
    const timer = window.setInterval(() => {
      if (!win.document.hidden) void store.cloudEnvironment.load(link.share, link.project, true);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [building, link.share, link.project, store, win]);

  const owner = canEditEnvironment(link.role);
  const picker = projects.length > 1
    ? <Select size="sm" label="Project" value={link.project} onChange={setChosen} options={projects.map((each) => ({ value: each.project, label: each.name }))} />
    : <span className="font-mono text-xs text-fg-tertiary">{link.name}</span>;

  return (
    <SettingsGroup
      title="Cloud environment"
      note={env && !owner ? "Read-only" : undefined}
      description="What a cloud run of this project starts with."
      action={picker}
      terms={["Cloud environment", "Install steps", "Variable names", "Services", "Idle sleep", "Template", "Reset to default"]}
      footer={env ? "Only the team’s owner can change or rebuild it." : undefined}
    >
      {entry?.unavailable ? (
        <p className="px-4 py-4 text-fg-secondary">Cloud environments need a newer Vixentio server.</p>
      ) : entry?.disabled ? (
        <p className="px-4 py-4 text-fg-secondary">
          Cloud runs aren’t turned on for <span className="font-mono text-xs text-fg">{link.name}</span> yet. The team’s owner can turn them on in Vixentio on the web.
        </p>
      ) : !env ? (
        entry?.failure ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-4">
            <p role="alert" className="text-danger">{entry.failure}</p>
            <Button size="sm" onClick={() => void store.cloudEnvironment.load(link.share, link.project, true)}>Try again</Button>
          </div>
        ) : (
          <p className="px-4 py-4 text-fg-secondary">Reading the project’s cloud environment…</p>
        )
      ) : (
        <div className="divide-y divide-hairline">
          {owner
            ? <EnvironmentEditor key={`${key}:${env.updatedAt ?? "default"}`} share={link.share} project={link.project} env={env} saving={!!entry?.saving} problem={entry?.problem ?? null} notice={entry?.notice ?? null} />
            : <EnvironmentReadOnly env={env} />}
          <TemplateSection share={link.share} project={link.project} env={env} owner={owner} building={!!entry?.building || building} />
        </div>
      )}
    </SettingsGroup>
  );
}

function EnvironmentEditor({
  share, project, env, saving, problem, notice,
}: {
  share: string; project: string; env: CloudEnv; saving: boolean; problem: string | null; notice: string | null;
}) {
  const [, store] = useStore();
  const [stepsText, setStepsText] = useState(env.installSteps.join("\n"));
  const [namesText, setNamesText] = useState(env.envNames.join("\n"));
  const [services, setServices] = useState<Service[]>(env.services);
  const [idle, setIdle] = useState(env.idleSleepDefault ? "default" : String(env.idleSleepMinutes));
  const [confirmReset, setConfirmReset] = useState(false);

  const draft = {
    installSteps: parseLines(stepsText),
    envNames: parseLines(namesText).map((n) => n.toUpperCase()),
    services,
    idleSleepMinutes: idle === "default" ? null : Number(idle),
  };
  const localProblem = recipeProblem(draft);
  const atDefault = isDefaultEnvironment(env);

  const toggleService = (service: Service) => {
    setServices((current) => (current.includes(service) ? current.filter((s) => s !== service) : [...current, service]));
  };

  const applySuggestion = () => {
    if (!env.suggested) return;
    setStepsText(env.suggested.installSteps.join("\n"));
    const mergedNames = [...new Set([...parseLines(namesText).map((n) => n.toUpperCase()), ...env.suggested.envNames])];
    setNamesText(mergedNames.join("\n"));
    const mergedServices = [...new Set([...services, ...env.suggested.services])].slice(0, 4) as Service[];
    setServices(mergedServices);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!localProblem && !saving) void store.cloudEnvironment.save(share, project, draft);
  };

  return (
    <form onSubmit={onSubmit} className="divide-y divide-hairline" aria-label="Edit cloud environment" aria-busy={saving}>
      {env.suggested && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-card bg-surface-raised px-4 py-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5 text-xs text-fg-secondary">
            <Sparkles size={14} aria-hidden className="mt-0.5 shrink-0 text-fg-tertiary" />
            <p className="min-w-0">
              A cloud run detected{" "}
              {env.suggested.installSteps.length ? <code className="font-mono text-fg">{env.suggested.installSteps.join(" · ")}</code> : "no install steps"}
              {env.suggested.envNames.length ? `, ${env.suggested.envNames.length} variable ${env.suggested.envNames.length === 1 ? "name" : "names"}` : ""}
              {env.suggested.services.length ? ` and ${env.suggested.services.map((s) => SERVICE_NAMES[s]).join(", ")}` : ""} in the repository.
            </p>
          </div>
          <Button size="sm" type="button" disabled={saving} onClick={applySuggestion}>Use suggestion</Button>
        </div>
      )}

      <div data-setting="Install steps" className={`${SETTING} flex-col items-stretch! gap-2!`}>
        <label htmlFor={`env-steps-${project}`} className="font-medium text-fg">Install steps</label>
        <p className="text-xs text-fg-secondary">One command per line, in order. No shell operators, at most 8.</p>
        <textarea
          id={`env-steps-${project}`}
          className={`${WELL} min-h-20 resize-y`}
          rows={3}
          spellCheck={false}
          disabled={saving}
          placeholder="npm ci"
          value={stepsText}
          onChange={(e) => setStepsText(e.target.value)}
        />
      </div>

      <div data-setting="Expected variable names" className={`${SETTING} flex-col items-stretch! gap-2!`}>
        <label htmlFor={`env-names-${project}`} className="font-medium text-fg">Expected variable names</label>
        <p className="text-xs text-fg-secondary">One per line, at most 50. Set their values in Secrets, above.</p>
        <textarea
          id={`env-names-${project}`}
          className={`${WELL} min-h-16 resize-y`}
          rows={2}
          spellCheck={false}
          disabled={saving}
          placeholder="DATABASE_URL"
          value={namesText}
          onChange={(e) => setNamesText(e.target.value)}
        />
        {env.missingNames.length > 0 && (
          <p className="text-xs text-warning">
            No secret yet for <code className="font-mono">{env.missingNames.join(", ")}</code>.
          </p>
        )}
      </div>

      <Setting label="Services" detail="For cloud hosts that include them.">
        <div role="group" aria-label="Services" className="flex flex-wrap gap-1.5">
          {SERVICES.map((service) => (
            <Chip key={service} label={SERVICE_NAMES[service]} on={services.includes(service)} disabled={saving} onChange={() => toggleService(service)} />
          ))}
        </div>
      </Setting>

      <Setting label="Idle sleep" detail={env.sleepAvailable === false
        ? "Not on this server yet. Your choice is saved for when it is."
        : "A run waiting for someone keeps its files. Asleep, it uses no Vix."}>
        <Select
          size="sm"
          label="Idle sleep"
          width="w-60"
          value={idle}
          disabled={saving}
          onChange={setIdle}
          options={IDLE_OPTIONS}
        />
      </Setting>

      <div className="flex flex-col gap-2 px-4 py-3">
        {(localProblem || problem) && <p role="alert" className="text-xs text-danger">{localProblem ?? problem}</p>}
        {!localProblem && !problem && notice && <p role="status" className="text-xs text-fg-secondary">{notice}</p>}
        {confirmReset ? (
          <div role="group" aria-label="Confirm reset to default" className="flex flex-wrap items-center gap-2 rounded-row bg-surface-raised px-3 py-2 text-xs">
            <span className="mr-auto text-fg-secondary">Reset install steps, variable names, services and idle sleep to defaults?</span>
            <Button size="sm" variant="danger" type="button" disabled={saving} onClick={async () => {
              setConfirmReset(false);
              await store.cloudEnvironment.reset(share, project);
            }}>Reset to default</Button>
            <Button size="sm" type="button" disabled={saving} onClick={() => setConfirmReset(false)}>Cancel</Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button size="sm" variant="plain" type="button" disabled={saving || atDefault} onClick={() => setConfirmReset(true)}>
              <RotateCcw size={13} aria-hidden />Reset to default
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={saving || localProblem !== null}>
              {saving ? "Saving…" : "Save environment"}
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}

const NONE = <span className="text-fg-tertiary">None</span>;

function EnvironmentReadOnly({ env }: { env: CloudEnv }) {
  const empty = isDefaultEnvironment(env);
  if (empty) {
    return (
      <div className="px-4 py-4 text-xs text-fg-secondary">
        Defaults: no install steps, variable names or services. Sleeps {idleWord(env.idleSleepMinutes, env.idleSleepDefault).toLowerCase()}.
      </div>
    );
  }
  return (
    <>
      <Setting label="Install steps">
        {env.installSteps.length ? (
          <ol className="flex min-w-0 list-inside list-decimal flex-col gap-1 font-mono text-xs text-fg marker:text-fg-tertiary">
            {env.installSteps.map((step) => <li key={step} className="wrap-anywhere">{step}</li>)}
          </ol>
        ) : NONE}
      </Setting>
      <Setting label="Expected variable names"
        detail={env.missingNames.length > 0 && <span className="text-warning">No secret yet for <code className="font-mono">{env.missingNames.join(", ")}</code>.</span>}>
        {env.envNames.length ? <code className="min-w-0 font-mono text-xs wrap-anywhere text-fg">{env.envNames.join(", ")}</code> : NONE}
      </Setting>
      <Setting label="Services">
        {env.services.length ? <span className="text-fg">{env.services.map((s) => SERVICE_NAMES[s]).join(", ")}</span> : NONE}
      </Setting>
      <Setting label="Idle sleep" detail={env.sleepAvailable === false ? "Not on this server yet." : undefined}>
        <span className="text-fg">{idleWord(env.idleSleepMinutes, env.idleSleepDefault)}</span>
      </Setting>
    </>
  );
}

function TemplateSection({
  share, project, env, owner, building,
}: {
  share: string; project: string; env: CloudEnv; owner: boolean; building: boolean;
}) {
  const [, store] = useStore();
  const status = templateStatus(env);
  const failed = env.lastBuild?.state === "failed" ? env.lastBuild : null;
  const failedStepCmd = failed?.failedStep ? env.installSteps[failed.failedStep - 1] ?? null : null;
  const now = Date.now();

  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-fg">Template snapshot</span>
        <StatusDot tone={status.tone} word={status.word} className="text-xs" />
        <span className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="plain" aria-label="Refresh environment status" title="Refresh"
            onClick={() => void store.cloudEnvironment.load(share, project, true)}>
            <RefreshCw size={12} className={building ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>
          {owner && env.templatesAvailable && (
            <Button size="sm" disabled={building} onClick={() => void store.cloudEnvironment.buildTemplate(share, project)}>
              {building ? "Building…" : env.template ? "Rebuild template" : "Build template"}
            </Button>
          )}
        </span>
      </div>

      <p className="text-xs text-fg-secondary">{templateDetailLine(env)}</p>

      {failed && (
        <div role="alert" className="flex flex-col gap-1 rounded-row border border-hairline bg-surface-raised px-3 py-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-danger">
            <AlertTriangle size={13} aria-hidden className="shrink-0" />
            <span>{buildFailureReason(failed)}</span>
            {failed.costMilli !== null && failed.costMilli > 0 && (
              <span className="ml-auto font-mono text-[11px] font-normal text-fg-tertiary">{formatVix(failed.costMilli)}</span>
            )}
          </div>
          {failedStepCmd && (
            <p className="text-fg-secondary">
              Step {failed.failedStep}: <code className="font-mono text-fg">{failedStepCmd}</code>
            </p>
          )}
          <p className="text-fg-tertiary">
            {[
              failed.startedBy?.name ? `Started by ${failed.startedBy.name}` : null,
              failed.startedAt ? dayWord(failed.startedAt, now) : null,
              "The server reports build failure codes without raw build logs.",
            ].filter(Boolean).join(" · ")}
          </p>
        </div>
      )}

      {env.template?.stepSeconds && env.template.stepSeconds.length > 0 && (
        <div role="group" aria-label="Step timings" title="How long each install step took" className="flex flex-wrap items-center gap-2 text-xs text-fg-tertiary">
          {env.template.stepSeconds.map((sec, idx) => (
            <span key={idx} className={`${META} rounded-control border border-hairline px-1.5 py-0.5`}>
              {env.installSteps[idx] ? `${env.installSteps[idx]} · ${sec}s` : `Step ${idx + 1} · ${sec}s`}
            </span>
          ))}
        </div>
      )}

      {env.updatedBy && env.updatedAt && (
        <p className="text-xs text-fg-tertiary">
          Changed by {env.updatedBy.name || "the team’s owner"} · {dayWord(env.updatedAt, now)}
        </p>
      )}
    </div>
  );
}

/**
 * Shown on New request when Cloud is chosen: warns before starting a cloud run if the project's cloud environment
 * build failed, or quietly shows which environment will be used with a link to Team setup.
 */
export function CloudEnvNewRequestNotice({ project }: { project: TeamProject }) {
  const [state, store] = useStore();
  const key = cloudEnvKey(project.share, project.project);
  const entry = state.cloudEnvironment.projects[key];
  const env = entry?.env ?? null;

  useEffect(() => {
    void store.cloudEnvironment.load(project.share, project.project);
  }, [project.share, project.project, store]);

  if (!env || entry?.unavailable || entry?.disabled) return null;

  const warning = environmentFailedWarning(env, project.name);
  const openSettings = () => store.show({ kind: "settings", section: "team" });

  if (warning) {
    return (
      <div role="alert" className={`${OBJECT} mt-4 flex flex-wrap items-center gap-3 px-3.5 py-2.5 text-left text-xs`}>
        <AlertTriangle size={15} aria-hidden className="shrink-0 text-warning" />
        <p className="min-w-0 flex-1 text-fg">{warning}</p>
        <Button size="sm" variant="quiet" onClick={openSettings}>Environment settings</Button>
      </div>
    );
  }

  return (
    <p className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-xs text-fg-tertiary">
      <Layers size={12} aria-hidden className="shrink-0" />
      <span>Cloud environment:</span>
      <span className="font-mono text-fg-secondary">{project.name}</span>
      <span>·</span>
      <span>{environmentBadgeSummary(env)}</span>
      <button type="button" className="ml-1 text-fg-secondary underline-offset-2 hover:text-fg hover:underline" onClick={openSettings}>
        Settings
      </button>
    </p>
  );
}

/**
 * Compact link row showing which cloud environment a routine or trigger uses (Bots & Event triggers).
 */
export function CloudEnvLink({ share, project, projectName }: { share: string; project: string; projectName: string }) {
  const [state, store] = useStore();
  const key = cloudEnvKey(share, project);
  const entry = state.cloudEnvironment.projects[key];
  const env = entry?.env ?? null;

  useEffect(() => {
    void store.cloudEnvironment.load(share, project);
  }, [share, project, store]);

  if (entry?.unavailable) return null;
  const status = env ? templateStatus(env) : null;
  const summary = env
    ? environmentBadgeSummary(env)
    : entry?.disabled
      ? "Cloud runs off"
      : entry?.loading
        ? "Checking cloud environment…"
        : "Project cloud environment";

  return (
    <div className="flex min-h-9 flex-wrap items-center gap-2 text-xs text-fg-secondary">
      <Layers size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
      <span className="text-fg-tertiary">Cloud environment</span>
      <span className="font-mono text-fg">{projectName}</span>
      {status && <StatusDot tone={status.tone} word={summary} className="text-xs" />}
      {!status && <span>· {summary}</span>}
      <button
        type="button"
        className="ml-auto shrink-0 text-fg-secondary underline-offset-2 hover:text-fg hover:underline"
        onClick={() => store.show({ kind: "settings", section: "team" })}
      >
        Open settings
      </button>
    </div>
  );
}

/**
 * Metadata row on a cloud run (ThreadView) showing which project cloud environment it uses and whether it started
 * from the built template snapshot.
 */
export function CloudRunEnvironmentRow({
  share, project, projectName, runId,
}: {
  share: string; project: string; projectName: string; runId: string | null;
}) {
  const [state, store] = useStore();
  const key = cloudEnvKey(share, project);
  const envEntry = state.cloudEnvironment.projects[key];
  const runEntry = runId ? state.cloudEnvironment.runs[runId] : undefined;

  useEffect(() => {
    void store.cloudEnvironment.load(share, project);
  }, [share, project, store]);

  useEffect(() => {
    if (runId) void store.cloudEnvironment.loadRunPower(runId);
  }, [runId, store]);

  if (envEntry?.unavailable) return null;
  const summary = runEnvironmentSummary(runEntry?.power, envEntry?.env);
  if (!summary && !envEntry?.env) return null;

  return (
    <li className="message mt-1 flex flex-wrap items-center gap-2 text-xs text-fg-secondary" data-find-skip="">
      <Layers size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
      <span className="text-fg-tertiary">Cloud environment</span>
      <span className="font-mono text-fg">{projectName}</span>
      {summary && <>
        <span className="text-fg-tertiary">·</span>
        <span>{summary}</span>
      </>}
      <button
        type="button"
        className="ml-auto text-fg-tertiary underline-offset-2 hover:text-fg hover:underline"
        onClick={() => store.show({ kind: "settings", section: "team" })}
      >
        Settings
      </button>
    </li>
  );
}
