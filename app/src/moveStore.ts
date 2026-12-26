import { readAccess } from "./model/cloud.ts";
import { steering } from "./model/cloudWatch.ts";
import { moveAsks, moveError, moveLink, type MoveAsk, type MoveOption } from "./model/move.ts";
import type { HostedRun } from "./model/host.ts";
import type { State, Ports } from "./store.ts";

export interface Moves {
  options: Record<string, MoveOption>;
  asks: MoveAsk[];
  offerOnSleep: boolean;
  consent: string[];
  pending: boolean;
  errors: Record<string, string>;
}

export const emptyMoves: Moves = { options: {}, asks: [], consent: [], offerOnSleep: false, pending: false, errors: {} };

export function createMoves(
  ports: Ports,
  get: () => State,
  patch: (change: Partial<Moves>) => void,
  activate: (task: HostedRun, option: MoveOption, run: string) => void,
) {
  const schedule = ports.watchTimers?.schedule ?? setTimeout;
  const cancel = ports.watchTimers?.cancel ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let identity = "";
  let user: string | null = null;
  const dismissed = new Set<string>();
  const preference = () => "offerMoveOnSleep:" + user;
  function sync() {
    const { account, host, teamProjects, localOnly } = get();
    const current = account?.signedIn && !localOnly ? account.userId : null;
    const changedAccount = current !== user;
    if (changedAccount) {
      user = current;
      dismissed.clear();
    }
    // Poll once per project and work, even when several agents run. Never infer access from a local folder.
    const candidates = user && host.moveSupported && host.enabled && !host.takeover && ports.sharing
      ? host.live.tasks.flatMap(task => {
        const link = moveLink(task, teamProjects);
        return link ? [{ task, link }] : [];
      }) : [];
    const key = JSON.stringify([user, ...candidates.map(({ task, link }) => [task.id, task.run, task.work, task.agentId, link])]);
    if (key === identity) return;
    identity = key;
    cancel(timer);
    const epoch = ++generation;
    // A refinement can reuse a task id. Consent and suggestions belong to the original run.
    const active = new Set(candidates.filter(({ task }) => get().moves.options[task.id]?.sourceRun === task.run)
      .map(c => c.task.id));
    const moves = changedAccount ? { ...emptyMoves, offerOnSleep: !!user && ports.preferences?.getItem(preference()) === "yes" } : get().moves;
    patch({
      ...moves,
      options: Object.fromEntries(Object.entries(moves.options).filter(([id]) => active.has(id))),
      asks: moves.asks.filter(ask => active.has(ask.task)),
      consent: moves.pending ? moves.consent : moves.consent.filter(id => active.has(id)),
    });
    if (!candidates.length) return;

    async function refresh() {
      const call = ports.sharing!;
      const access = new Map<string, ReturnType<typeof readAccess>>();
      const snapshots = new Map<string, Promise<ReturnType<typeof steering> | null>>();
      const options: Moves["options"] = {};
      const asks: MoveAsk[] = [];
      await Promise.all(candidates.map(async ({ task, link }) => {
        const key = link.share + link.project;
        if (!access.has(key)) access.set(key, readAccess(call, link));
        const result = await access.get(key)!.catch(() => null);
        if (epoch !== generation || !result || result.blocked || !result.defaultCapMilli) return;
        options[task.id] = { sourceRun: task.run, link, region: result.region, capMilli: result.defaultCapMilli, ownKey: result.modelAccess === "own_key" };
        if (!snapshots.has(task.work)) {
          snapshots.set(task.work, call("steerSnapshot", { work: task.work }).then(v => steering(v, task.work)).catch(() => null));
        }
        const snapshot = await snapshots.get(task.work);
        if (snapshot && user) asks.push(...moveAsks(task, snapshot, user));
      }));
      if (epoch !== generation) return;
      patch({ options, asks: asks.filter(a => !dismissed.has(a.id)) });
      timer = schedule(refresh, 20_000);
    }
    void refresh();
  }

  return {
    sync,
    dispose() { generation++; cancel(timer); },
    setSleep(enabled: boolean) {
      if (!user) return;
      ports.preferences?.setItem(preference(), enabled ? "yes" : "no");
      patch({ offerOnSleep: enabled });
    },
    async dismiss(id: string) {
      const { account, moves } = get();
      const ask = moves.asks.find(a => a.id === id);
      if (!ask) return;
      if (ask.declineRevision && ports.sharing) {
        try {
          await ports.sharing("steerDecide", { instruction: id, expected: ask.declineRevision, operation: ports.newID(), accept: false });
        } catch (error) {
          if (get().account === account) patch({ errors: { ...get().moves.errors, [id]: moveError(error) } });
          return;
        }
        if (get().account !== account) return;
      }
      dismissed.add(id);
      patch({ asks: get().moves.asks.filter(a => a.id !== id) });
    },
    open(task?: string) {
      const { moves, host } = get();
      if (moves.pending || moves.consent.length || (!task && !moves.offerOnSleep)) return;
      const consent = host.live.tasks.filter(t => (!task || task === t.id) && moves.options[t.id]).map(t => t.id);
      if (consent.length) patch({ consent, errors: {} });
    },
    close() {
      if (!get().moves.pending) patch({ consent: [], errors: {} });
    },
    async confirm(includeConversation: boolean) {
      const { moves, account, host } = get();
      const ipc = ports.host;
      if (!account?.signedIn || !host.moveSupported || !ipc || !ports.sharing || moves.pending || !moves.consent.length) return;
      patch({ pending: true, errors: {} });
      const errors: Moves["errors"] = {};
      await Promise.all(moves.consent.map(async id => {
        const task = host.live.tasks.find(t => t.id === id);
        const option = moves.options[id];
        if (!task || !option || task.run !== option.sourceRun) { errors[id] = "This agent is no longer available to move."; return; }
        try {
          const { run } = await ipc.move(id, includeConversation, option.capMilli, option.sourceRun);
          if (get().account !== account || get().moves.pending === false) return;
          if (typeof run !== "string" || run.toLowerCase() === task.run || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(run)) throw { reason: "moveUnconfirmed" };
          activate(task, option, run.toLowerCase());
        } catch (error) {
          errors[id] = moveError(error);
        }
      }));
      if (get().account === account) patch({ pending: false, consent: Object.keys(errors), errors });
    },
  };
}
