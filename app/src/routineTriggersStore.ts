// Event triggers state: per-project GitHub event triggers, webhook routines, recent deliveries and one-time webhook
// secrets (held only in memory while shown, never persisted or logged).

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import { cloudWords } from "./model/cloudWords.ts";
import {
  eventConfigFromTrigger, eventTriggerConfigBody, eventTriggerProblem, parseOneTimeSecret, parseProjectTriggers,
  triggerFailureWords, triggerTitle, webhookEndpoint,
  type EventTrigger, type EventTriggerConfig, type ProjectTriggers, type WebhookSecretReveal,
} from "./model/routineTriggers.ts";

export interface ProjectTriggerEntry {
  loading: boolean;
  loadedAt: number | null;
  data: ProjectTriggers | null;
  failure: string | null;
  pending: string | null;
  problem: string | null;
  notice: string | null;
}

export interface RoutineTriggersState {
  projects: Record<string, ProjectTriggerEntry>;
  /** Transient in-memory one-time webhook secret shown right after create or rotate. Never persisted or logged. */
  secretReveal: WebhookSecretReveal | null;
}

export const emptyRoutineTriggers: RoutineTriggersState = {
  projects: {},
  secretReveal: null,
};

const noEntry: ProjectTriggerEntry = {
  loading: false, loadedAt: null, data: null, failure: null, pending: null, problem: null, notice: null,
};

export const triggersKey = (share: string, project: string) => `${share}:${project}`;

const words = (error: unknown) => triggerFailureWords(error) ?? cloudWords(error);

type Context = { routineTriggers: RoutineTriggersState; account: AccountSummary | null };

export function createRoutineTriggers(
  ports: { sharing?: Sharing; newID(): string; now(): number },
  get: () => Context,
  patch: (change: Partial<RoutineTriggersState>) => void,
) {
  const entry = (key: string) => get().routineTriggers.projects[key] ?? noEntry;
  const putProject = (key: string, change: Partial<ProjectTriggerEntry>) =>
    patch({ projects: { ...get().routineTriggers.projects, [key]: { ...entry(key), ...change } } });

  async function load(share: string, project: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const key = triggersKey(share, project);
    const before = entry(key);
    if (!call || !account?.signedIn || before.loading) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < 30_000) return;
    putProject(key, { loading: true });
    try {
      const data = parseProjectTriggers(await call("triggerList", { share, project }), share, project);
      if (get().account !== account) return;
      putProject(key, { loading: false, loadedAt: ports.now(), data, failure: null });
    } catch (error) {
      if (get().account !== account) return;
      putProject(key, { loading: false, failure: words(error) });
    }
  }

  async function save(
    share: string,
    project: string,
    draft: EventTriggerConfig,
    existing: EventTrigger | null,
    id = existing?.id ?? ports.newID(),
  ): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = triggersKey(share, project);
    const current = entry(key);
    if (!call || !account?.signedIn || current.pending) return false;
    const local = eventTriggerProblem(draft, current.data?.repository ?? null);
    if (local) {
      putProject(key, { problem: local, notice: null });
      return false;
    }
    putProject(key, { pending: id, problem: null, notice: null });
    try {
      const answer = await call("triggerSet", {
        trigger: id,
        share,
        project,
        kind: draft.kind,
        enabled: existing ? existing.enabled : true,
        config: eventTriggerConfigBody(draft),
      });
      if (get().account !== account) return false;
      const secret = draft.kind === "webhook" ? parseOneTimeSecret(answer) : null;
      const base = (answer && typeof answer === "object" && typeof (answer as Record<string, unknown>).webhookBase === "string")
        ? (answer as Record<string, unknown>).webhookBase as string
        : current.data?.webhookBase ?? null;
      if (secret && draft.kind === "webhook") {
        patch({
          secretReveal: {
            triggerId: id,
            title: draft.config.title.trim() || "Webhook routine",
            secret,
            endpoint: webhookEndpoint(base, id),
          },
        });
      }
      putProject(key, {
        pending: null,
        problem: null,
        notice: existing ? "Saved." : draft.kind === "webhook" ? "Webhook routine created." : "Trigger added.",
      });
      await load(share, project, true);
      return true;
    } catch (error) {
      if (get().account === account) {
        putProject(key, { pending: null, problem: words(error), notice: null });
      }
      return false;
    }
  }

  async function pause(share: string, project: string, trigger: EventTrigger): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = triggersKey(share, project);
    if (!call || !account?.signedIn || entry(key).pending) return false;
    putProject(key, { pending: trigger.id, problem: null, notice: null });
    try {
      if (trigger.kind === "webhook") {
        await call("routinePause", { routine: trigger.id });
      } else {
        const draft = eventConfigFromTrigger(trigger);
        await call("triggerSet", {
          trigger: trigger.id,
          share,
          project,
          kind: trigger.kind,
          enabled: false,
          config: eventTriggerConfigBody(draft),
        });
      }
      if (get().account !== account) return false;
      putProject(key, { pending: null, notice: "Paused." });
      await load(share, project, true);
      return true;
    } catch (error) {
      if (get().account === account) putProject(key, { pending: null, problem: words(error) });
      return false;
    }
  }

  async function resume(share: string, project: string, trigger: EventTrigger): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = triggersKey(share, project);
    if (!call || !account?.signedIn || entry(key).pending) return false;
    putProject(key, { pending: trigger.id, problem: null, notice: null });
    try {
      const draft = eventConfigFromTrigger(trigger);
      await call("triggerSet", {
        trigger: trigger.id,
        share,
        project,
        kind: trigger.kind,
        enabled: true,
        config: eventTriggerConfigBody(draft),
      });
      if (get().account !== account) return false;
      putProject(key, { pending: null, notice: "Resumed." });
      await load(share, project, true);
      return true;
    } catch (error) {
      if (get().account === account) putProject(key, { pending: null, problem: words(error) });
      return false;
    }
  }

  async function rotateSecret(share: string, project: string, trigger: EventTrigger): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = triggersKey(share, project);
    const current = entry(key);
    if (!call || !account?.signedIn || current.pending || trigger.kind !== "webhook") return false;
    putProject(key, { pending: trigger.id, problem: null, notice: null });
    try {
      const answer = await call("routineWebhookRotate", { routine: trigger.id });
      if (get().account !== account) return false;
      const secret = parseOneTimeSecret(answer);
      const base = (answer && typeof answer === "object" && typeof (answer as Record<string, unknown>).webhookBase === "string")
        ? (answer as Record<string, unknown>).webhookBase as string
        : current.data?.webhookBase ?? null;
      if (!secret) throw { reason: "invalid_answer" };
      patch({
        secretReveal: {
          triggerId: trigger.id,
          title: triggerTitle(trigger),
          secret,
          endpoint: webhookEndpoint(base, trigger.id),
        },
      });
      putProject(key, { pending: null, notice: "Secret rotated. The old secret stopped working immediately." });
      await load(share, project, true);
      return true;
    } catch (error) {
      if (get().account === account) putProject(key, { pending: null, problem: words(error) });
      return false;
    }
  }

  async function remove(share: string, project: string, trigger: EventTrigger): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = triggersKey(share, project);
    if (!call || !account?.signedIn || entry(key).pending) return false;
    putProject(key, { pending: trigger.id, problem: null, notice: null });
    try {
      await call("triggerDelete", { trigger: trigger.id, share, project });
      if (get().account !== account) return false;
      if (get().routineTriggers.secretReveal?.triggerId === trigger.id) patch({ secretReveal: null });
      putProject(key, { pending: null, notice: `Deleted “${triggerTitle(trigger)}”.` });
      await load(share, project, true);
      return true;
    } catch (error) {
      if (get().account === account) putProject(key, { pending: null, problem: words(error) });
      return false;
    }
  }

  return {
    load,
    save,
    pause,
    resume,
    rotateSecret,
    remove,
    clearSecret() {
      if (get().routineTriggers.secretReveal) patch({ secretReveal: null });
    },
    clearMessages(share: string, project: string) {
      const key = triggersKey(share, project);
      if (get().routineTriggers.projects[key]) putProject(key, { problem: null, notice: null });
    },
  };
}

export type RoutineTriggersControls = ReturnType<typeof createRoutineTriggers>;
