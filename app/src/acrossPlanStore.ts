// Drives one plan across repositories (model/acrossPlan.ts): starts and stops the engine's read-only planner, folds what
// it reports, and turns the parts the person approved into ordinary requests. The planning request is only this
// window's: it runs no agent that writes and has no team. Once approved it stays in the list and leads to its parts.

import type { Failure, Project } from "./ipc.ts";
import type { AcrossPart } from "./model/across.ts";
import { DEFAULT_AGENT } from "./model/agents.ts";
import { dropPart, editPart, foldPlanActivity, newAcrossPlan, partsReady, planningAcross, planStarted, planStoppedWithEngine, type PlannedProject } from "./model/acrossPlan.ts";
import { cleanName, matchedTeam, withPlanError, type Request } from "./model/request.ts";
import type { ModeID } from "./model/words.ts";
import type { Ports, State } from "./store.ts";

interface Hooks {
  save: (request: Request) => void;
  failureOf: (error: unknown) => Failure;
  modeAllowed: (project: string, mode: string, agent: string | null | undefined, team: boolean) => Promise<boolean>;
  /** An ordinary request for a part, on the planning request's agent; `quiet` leaves the window where it is. */
  part: (project: Project, title: string, words: string, mode: ModeID, plan: Request, quiet: boolean) => Request;
  run: (request: Request) => Promise<void>;
}

export const planAcrossHere = (state: Pick<State, "engine">) => state.engine.features?.planAcross === "available";

export function createAcrossPlans(ports: Pick<Ports, "acrossPlan" | "now" | "newID">, read: () => State, hooks: Hooks) {
  const { save, failureOf } = hooks;
  const approving = new Set<string>();

  async function ask(request: Request) {
    const plan = request.acrossPlan!;
    save(request);
    try {
      if (!ports.acrossPlan) throw { reason: "protocolMismatch", message: "Update the engine to make one plan for several projects." };
      await ports.acrossPlan.start(plan.id, plan.projects.map(({ id }) => id), request.instruction,
        (request.agent ?? DEFAULT_AGENT) === DEFAULT_AGENT ? request.model ?? null : null);
      // Cancelled or removed before the engine had it: that stop found nothing to stop.
      const current = read().requests[request.id];
      if (!current || !planningAcross(current) || current.acrossPlan!.id !== plan.id) await ports.acrossPlan.stop(plan.id).catch(() => undefined);
    } catch (error) {
      const current = read().requests[request.id];
      if (current && planningAcross(current) && current.acrossPlan!.id === plan.id) save(withPlanError(current, failureOf(error), ports.now()));
    }
  }

  function stop(request: Request) {
    if (planningAcross(request)) void ports.acrossPlan?.stop(request.acrossPlan!.id).catch(() => undefined);
  }

  return {
    start: (request: Request, projects: PlannedProject[]) => ask({ ...request, acrossPlan: newAcrossPlan(ports.newID(), projects) }),

    stop,

    /** Plans again from the same words, after a plan that failed. */
    async retry(id: string) {
      const request = read().requests[id];
      if (request?.phase !== "failed" || !request.acrossPlan) return;
      await ask({ ...request, phase: "planning", planError: null, updatedAt: ports.now(), acrossPlan: newAcrossPlan(ports.newID(), request.acrossPlan.projects) });
    },

    notification(params: Record<string, unknown>) {
      for (const request of Object.values(read().requests)) {
        const next = foldPlanActivity(request, params, ports.now());
        if (next !== request) save(next);
      }
    },

    engineStopped() {
      for (const request of Object.values(read().requests)) {
        const next = planStoppedWithEngine(request, ports.now());
        if (next !== request) save(next);
      }
    },

    edit(id: string, project: string, change: { title?: string; words?: string }) {
      const request = read().requests[id];
      if (request && !approving.has(id)) save(editPart(request, project, change));
    },

    drop(id: string, project: string) {
      const request = read().requests[id];
      if (request && !approving.has(id)) save(dropPart(request, project));
    },

    /** The person approved: every part starts as a request of its own, in its own project, or none does. */
    async approve(id: string) {
      const request = read().requests[id];
      const plan = request?.acrossPlan;
      if (!request || !plan || request.phase !== "awaitingApproval" || !partsReady(plan) || approving.has(id)) return;
      approving.add(id);
      const refuse = (problem: string) => {
        const current = read().requests[id];
        if (current?.acrossPlan) save({ ...current, acrossPlan: { ...current.acrossPlan, problem } });
      };
      try {
        const parts = plan.parts.flatMap((part) => {
          const project = read().projects.find((each) => each.id === part.project);
          return project ? [{ ...part, project, mode: plan.projects.find((each) => each.id === part.project)!.mode }] : [];
        });
        if (parts.length !== plan.parts.length) {
          const gone = plan.parts.find((part) => !parts.some((each) => each.project.id === part.project))!;
          return refuse(`${plan.projects.find((each) => each.id === gone.project)!.name} isn’t in Vix Code any more. Remove its part, or open the project again.`);
        }
        // Each folder is still the one that was added; Rust says which isn't.
        try {
          await ports.acrossPlan!.check(parts.map((part) => part.project.id));
        } catch (error) {
          return refuse(failureOf(error).message);
        }
        const state = read();
        for (const { project, mode } of parts) {
          const team = !!state.account?.signedIn && !state.localOnly && !!matchedTeam(project.id, state.teamProjects) && state.shareRequests[project.id] !== false;
          // A no for one starts none.
          if (!(await hooks.modeAllowed(project.id, mode, request.agent, team))) return;
        }
        // Cancelled, removed or changed while it was asked: what the person approved isn't there any more.
        if (read().requests[id]?.acrossPlan !== plan || read().requests[id]?.phase !== "awaitingApproval") return;
        const made = parts.map((part, index) => hooks.part(part.project, cleanName(part.title), part.words, part.mode, request, index > 0));
        const beside: AcrossPart[] = made.map(({ id: own, projectId, projectName }) => ({ request: own, projectId, projectName }));
        const started = made.length > 1 ? made.map((each) => ({ ...each, across: { parts: beside, planned: true as const } })) : made;
        for (const each of started) save(each);
        save(planStarted(request, Object.fromEntries(started.map((each) => [each.projectId, each.id])), ports.now()));
        await Promise.all(started.map(hooks.run));
      } finally {
        approving.delete(id);
      }
    },
  };
}
