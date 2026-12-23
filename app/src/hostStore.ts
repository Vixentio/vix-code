import type { host as ipc, AccountSummary } from "./ipc.ts";
import {
  hostError,
  parseAsk,
  parseHost,
  parseHostState,
  parsePublishPreflight,
  policyProblem,
  type Decision,
  type GitHubRecoveryAction,
  type HostPolicy,
  type PublishPreflight,
  type TaskAction,
} from "./model/host.ts";
import type { Sharing } from "./model/cloud.ts";
import { members } from "./model/team.ts";
import { THIS_HOST } from "./model/words.ts";

type HostPort = typeof ipc;
export interface Hosting extends ReturnType<typeof parseHost> {
  pending: "enable" | "disable" | "takeover" | "keep" | "policy" | "decision" | "task" | "access" | "publish" | null;
  error: string | null;
  reminder: boolean;
  preflights: Record<string, PublishPreflight>;
}
export const emptyHost: Hosting = { ...parseHost(null), pending: null, error: null, reminder: false, preflights: {} };
type Context = { host: Hosting; account: AccountSummary | null };

const uuidPattern = /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function createHosting(
  ports: { host?: HostPort; sharing?: Sharing },
  get: () => Context,
  patch: (change: Partial<Hosting>) => void,
) {
  let read = 0;
  let revision = 0;
  async function refresh() {
    const { account } = get();
    if (!account?.signedIn || !ports.host) return;
    const attempt = ++read;
    const before = revision;
    try {
      const snapshot = parseHost(await ports.host.state());
      if (get().account !== account || attempt !== read) return;
      // Never roll back a notification delivered while the Rust snapshot was in flight.
      if (before !== revision) snapshot.live = get().host.live;
      patch(snapshot);
    } catch {
      if (get().account === account && attempt === read) patch({ error: "Couldn’t read the hosting settings." });
    }
  }

  async function change(pending: NonNullable<Hosting["pending"]>, run: (ipc: HostPort) => Promise<void>) {
    const { account, host } = get();
    if (!ports.host || !account?.signedIn || host.pending) return false;
    patch({ pending, error: null, reminder: false });
    try {
      await run(ports.host);
      if (get().account !== account) return false;
      if (pending === "takeover") patch({ takeover: false, reminder: true });
      if (pending === "keep") patch({ takeover: false });
      return true;
    } catch (error) {
      const reason = (error as { reason?: string })?.reason;
      // Declining the core's native confirmation is the person's choice, not an error: nothing changed.
      if (get().account === account && reason !== "declined" && !(pending === "enable" && reason === "bridgeRunning")) {
        patch({ error: hostError(reason) });
      }
      return false;
    } finally {
      // A failed configure may still have persisted the preference.
      if (get().account === account) {
        await refresh();
        if (get().account === account) patch({ pending: null });
      }
    }
  }

  return {
    refresh,
    dismiss: () => patch({ error: null, reminder: false }),
    notification(method: string, params: Record<string, unknown>) {
      if (!get().account?.signedIn) return;
      const { live } = get().host;
      switch (method) {
        case "host.state": {
          revision++;
          const next = parseHostState(params);
          const taskIds = new Set(next.tasks.map((t) => t.id));
          const preflights: Record<string, PublishPreflight> = {};
          for (const [taskId, preflight] of Object.entries(get().host.preflights)) {
            if (taskIds.has(taskId)) preflights[taskId] = preflight;
          }
          patch({ live: next, preflights });
          break;
        }
        case "host.ask": {
          const ask = parseAsk(params);
          if (!ask || live.incoming.some((item) => item.id === ask.id)) return;
          revision++;
          patch({ live: { ...live, incoming: [...live.incoming, ask] } });
          break;
        }
        case "host.error":
          patch({ error: hostError(params.reason) });
          break;
        case "host.takeover":
          read++;
          patch({ takeover: true, error: null, reminder: false });
          break;
      }
    },
    /** Settings › Learn from finished team requests. Answers what went wrong, or null. */
    async memoryPass(on: boolean): Promise<string | null> {
      if (!ports.host) return null;
      try {
        await ports.host.setMemoryPass(on);
        return null;
      } catch (error) {
        const failure = error as { reason?: string; message?: string };
        return failure.reason === "storage" ? `Vix Code couldn’t save this setting on ${THIS_HOST.inSentence}.` : failure.message ?? "Vix Code couldn’t change this. Try again.";
      } finally {
        await refresh();
      }
    },
    enabled: (enabled: boolean) => change(enabled ? "enable" : "disable", (ipc) => ipc.setSharing(enabled)),
    takeover: (accept: boolean) =>
      accept ? change("takeover", (ipc) => ipc.takeover()) : change("keep", (ipc) => ipc.setSharing(false)),
    decide(request: string, decision: Decision) {
      const { live } = get().host;
      if (live.answering || !live.incoming.some((item) => item.id === request)) return Promise.resolve(false);
      return change("decision", (ipc) => ipc.decide(request, decision));
    },
    task(task: string, action: TaskAction) {
      if (!get().host.live.tasks.some((item) => item.id === task)) return Promise.resolve(false);
      return change("task", (ipc) => ipc.task(task, action));
    },
    policy(team: string, policy: HostPolicy) {
      if (policyProblem(policy)) return Promise.resolve(false);
      return change("policy", (ipc) => ipc.setPolicy(team, policy));
    },
    async checkPublish(task: string): Promise<PublishPreflight | null> {
      const { account, host } = get();
      if (!ports.host || !account?.signedIn || host.pending || !host.live.tasks.some((t) => t.id === task)) return null;
      patch({ pending: "publish", error: null });
      try {
        const preflight = parsePublishPreflight(await ports.host.publishPreflight(task));
        if (get().account !== account) return null;
        patch({ preflights: { ...get().host.preflights, [task]: preflight } });
        return preflight;
      } catch (error) {
        if (get().account === account) patch({ error: hostError((error as { reason?: string })?.reason) });
        return null;
      } finally {
        if (get().account === account) patch({ pending: null });
      }
    },
    async recoverPublish(task: string, action: GitHubRecoveryAction): Promise<boolean> {
      const { account, host } = get();
      if (!ports.host || !account?.signedIn || host.pending || !host.live.tasks.some((t) => t.id === task)) return false;
      patch({ pending: "publish", error: null });
      try {
        const preflight = parsePublishPreflight(await ports.host.githubRecovery(task, action));
        if (get().account !== account) return false;
        patch({ preflights: { ...get().host.preflights, [task]: preflight } });
        return true;
      } catch (error) {
        if (get().account === account) patch({ error: hostError((error as { reason?: string })?.reason) });
        return false;
      } finally {
        if (get().account === account) patch({ pending: null });
      }
    },
    async access(share: string) {
      const { account } = get();
      if (!ports.sharing || !account?.signedIn) throw new Error();
      const [result, team] = await Promise.all([
        ports.sharing("hostSharingRead", { share }),
        ports.sharing("teamMembers", { share }),
      ]);
      const editors = members(team).filter((m) => m.eligible && m.user !== account.userId);
      return { editors, access: parseAccess(result) };
    },
    /** Widening who may ask goes through the core, which confirms it natively; the webview can't send it itself. */
    saveAccess(share: string, access: HostAccess) {
      if (access.limited && access.people.length > 50) return Promise.resolve(false);
      return change("access", async (ipc) => {
        await ipc.setAccess(share, access.limited, access.limited ? access.people : []);
      });
    },
  };
}

export interface HostAccess {
  limited: boolean;
  people: string[];
}

/** Parses `sharing` `hostSharingRead`/`hostSharingSet` (`{ hostSharing: { limited, people: [{ user }] } }`). */
export function parseAccess(value: unknown): HostAccess {
  const outer = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const data = (outer.hostSharing ?? outer.sharing ?? value) as Record<string, unknown> | null | undefined;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
  let limited: boolean;
  if (typeof data.limited === "boolean") {
    limited = data.limited;
  } else if (typeof data.everyone === "boolean") {
    limited = !data.everyone;
  } else {
    throw new Error();
  }
  if (!Array.isArray(data.people)) throw new Error();
  const people: string[] = [];
  for (const entry of data.people) {
    const rawId =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && !Array.isArray(entry) && typeof (entry as Record<string, unknown>).user === "string"
          ? String((entry as Record<string, unknown>).user)
          : null;
    if (!rawId || !uuidPattern.test(rawId)) throw new Error();
    const lower = rawId.toLowerCase();
    if (!people.includes(lower)) people.push(lower);
  }
  return { limited, people };
}
