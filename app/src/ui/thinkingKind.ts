// What the thinking line says while a request is planned (Thinking.tsx), from what is known of the run and nothing else.

import type { Request } from "../model/request.ts";

export type ThinkingKind = "thinking" | "exploring" | "planning" | "working";

/** What a plan's line can say on this computer, in the order it can say it. */
export const PLANNING = { thinking: "Thinking", exploring: "Exploring the codebase", planning: "Planning" } as const;

/** `writing`: its words are arriving now. It only says it reads the project, or writes, once the run did. In the cloud the
 *  run says nothing until its plan is there: what is known is that the plan is made there, from the repository. */
export function thinkingOf({ cloud, herePlan }: Pick<Request, "cloud" | "herePlan">, writing: boolean): { kind: ThinkingKind; label: string } {
  if (cloud) return { kind: "exploring", label: "Reading the repository in the cloud" };
  const kind = herePlan?.words || writing ? "planning" : herePlan?.reads ? "exploring" : "thinking";
  return { kind, label: PLANNING[kind] };
}
