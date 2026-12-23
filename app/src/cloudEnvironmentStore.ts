// Cloud environments state: each team project's cloud setup recipe and template status, plus each cloud run's
// power/template origin, read and changed through `sharing` (checked forms in src-tauri/src/backend.rs).

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import {
  cloudEnvironmentWords, DEFAULT_DRAFT, notOnServer, parseCloudEnvironment, parseRunPower, recipeProblem,
  type CloudEnvironment, type CloudEnvironmentDraft, type CloudRunPower,
} from "./model/cloudEnvironment.ts";
import { cloudWords } from "./model/cloudWords.ts";

export const ENV_FRESH = 30_000;

export interface ProjectCloudEnvironment {
  loading: boolean;
  loadedAt: number | null;
  env: CloudEnvironment | null;
  failure: string | null;
  /** Cloud runs are not enabled for this project yet (`cloud_not_enabled`). */
  disabled: boolean;
  /** Older server without cloud environment actions (`unknown_action`). */
  unavailable: boolean;
  saving: boolean;
  building: boolean;
  /** Kept across retries of a failed build start; refreshed on success. */
  buildOperation: string | null;
  problem: string | null;
  notice: string | null;
}

export interface RunPowerEntry {
  loading: boolean;
  loadedAt: number | null;
  power: CloudRunPower | null;
  unavailable: boolean;
}

export interface CloudEnvironmentState {
  projects: Record<string, ProjectCloudEnvironment>;
  runs: Record<string, RunPowerEntry>;
}

export const emptyCloudEnvironment: CloudEnvironmentState = { projects: {}, runs: {} };

const noProject: ProjectCloudEnvironment = {
  loading: false, loadedAt: null, env: null, failure: null, disabled: false, unavailable: false,
  saving: false, building: false, buildOperation: null, problem: null, notice: null,
};
const noRun: RunPowerEntry = { loading: false, loadedAt: null, power: null, unavailable: false };

export const cloudEnvKey = (share: string, project: string) => `${share}:${project}`;

const words = (error: unknown) => cloudEnvironmentWords(error) ?? cloudWords(error);

type Context = { cloudEnvironment: CloudEnvironmentState; account: AccountSummary | null };

export function createCloudEnvironment(
  ports: { sharing?: Sharing; newID(): string; now(): number },
  get: () => Context,
  patch: (change: Partial<CloudEnvironmentState>) => void,
) {
  const entry = (key: string) => get().cloudEnvironment.projects[key] ?? noProject;
  const putProject = (key: string, change: Partial<ProjectCloudEnvironment>) =>
    patch({ projects: { ...get().cloudEnvironment.projects, [key]: { ...entry(key), ...change } } });

  const runEntry = (run: string) => get().cloudEnvironment.runs[run] ?? noRun;
  const putRun = (run: string, change: Partial<RunPowerEntry>) =>
    patch({ runs: { ...get().cloudEnvironment.runs, [run]: { ...runEntry(run), ...change } } });

  async function load(share: string, project: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const key = cloudEnvKey(share, project);
    const before = entry(key);
    if (!call || !account?.signedIn || before.loading || before.unavailable) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < ENV_FRESH) return;
    putProject(key, { loading: true });
    try {
      const env = parseCloudEnvironment(await call("cloudEnvironmentRead", { share, project }));
      if (get().account !== account) return;
      putProject(key, { loading: false, loadedAt: ports.now(), env, failure: null, disabled: false });
    } catch (error) {
      if (get().account !== account) return;
      if (notOnServer(error)) {
        putProject(key, { loading: false, unavailable: true, failure: null });
      } else {
        const reason = typeof error === "object" && error !== null ? (error as { reason?: string }).reason : undefined;
        putProject(key, { loading: false, disabled: reason === "cloud_not_enabled", failure: words(error) });
      }
    }
  }

  async function save(share: string, project: string, draft: CloudEnvironmentDraft, notice = "Saved."): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = cloudEnvKey(share, project);
    if (!call || !account?.signedIn || entry(key).saving) return false;
    const local = recipeProblem(draft);
    if (local) {
      putProject(key, { problem: local, notice: null });
      return false;
    }
    putProject(key, { saving: true, problem: null, notice: null });
    try {
      const env = parseCloudEnvironment(await call("cloudEnvironmentSet", {
        share,
        project,
        installSteps: draft.installSteps,
        envNames: draft.envNames,
        services: draft.services,
        idleSleepMinutes: draft.idleSleepMinutes,
      }));
      if (get().account !== account) return false;
      putProject(key, { saving: false, loadedAt: ports.now(), env, failure: null, disabled: false, problem: null, notice });
      return true;
    } catch (error) {
      if (get().account === account) {
        putProject(key, { saving: false, problem: words(error), notice: null });
      }
      return false;
    }
  }

  async function reset(share: string, project: string): Promise<boolean> {
    return save(share, project, DEFAULT_DRAFT, "Reset to default.");
  }

  async function buildTemplate(share: string, project: string): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = cloudEnvKey(share, project);
    const current = entry(key);
    if (!call || !account?.signedIn || current.building) return false;
    const operation = current.buildOperation ?? ports.newID();
    putProject(key, { building: true, buildOperation: operation, problem: null, notice: null });
    try {
      const env = parseCloudEnvironment(await call("cloudTemplateBuild", { share, project, operation }));
      if (get().account !== account) return false;
      putProject(key, {
        building: false,
        buildOperation: null,
        loadedAt: ports.now(),
        env,
        problem: null,
        notice: "Template build started.",
      });
      return true;
    } catch (error) {
      if (get().account === account) {
        putProject(key, { building: false, problem: words(error), notice: null });
      }
      return false;
    }
  }

  async function loadRunPower(run: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const before = runEntry(run);
    if (!call || !account?.signedIn || before.loading || before.unavailable) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < ENV_FRESH) return;
    putRun(run, { loading: true });
    try {
      const power = parseRunPower(await call("cloudRunPowerRead", { run }));
      if (get().account !== account) return;
      putRun(run, { loading: false, loadedAt: ports.now(), power });
    } catch (error) {
      if (get().account !== account) return;
      putRun(run, { loading: false, unavailable: notOnServer(error) });
    }
  }

  return {
    load,
    save,
    reset,
    buildTemplate,
    loadRunPower,
    clearMessages(share: string, project: string) {
      const key = cloudEnvKey(share, project);
      if (get().cloudEnvironment.projects[key]) putProject(key, { problem: null, notice: null });
    },
  };
}

export type CloudEnvironmentControls = ReturnType<typeof createCloudEnvironment>;
