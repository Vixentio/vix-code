// Settings › Agents (Settings.tsx), in order: what new requests start with, then the agents installed on this
// computer, then the ones Vix Code suggests that aren't, then, folded behind Show all, every other agent the engine lists. Only what the
// engine reported (`agents.list`): nothing here is assumed installed. Pure, for the tests.

import type { AgentInfo } from "../model/agents.ts";
import { agentRowGroups, type AgentRow } from "./firstRun.ts";

/** One agent on the page: its row, and whether Vix Code runs it (then it has its own mode for new requests). */
export interface AgentEntry {
  row: AgentRow;
  runs: boolean;
}

export interface AgentSections {
  /** On this computer, as the engine found them: the ones Vix Code runs first, then the others. While the engine
   *  hasn't answered, the ones Vix Code runs, checking. */
  installed: AgentEntry[];
  /** How many the engine found installed; null while it hasn't answered. */
  found: number | null;
  /** The agents Vix Code suggests that aren't installed here (or that this engine didn't report), with their install line. */
  missing: AgentEntry[];
  /** Every other agent the engine lists that isn't installed here: the folded list. */
  more: AgentEntry[];
}

export function agentSections(agents: readonly AgentInfo[] | null): AgentSections {
  const installed = (row: AgentRow) => agents?.find((agent) => agent.kind === row.kind)?.installed === true;
  const [runs, ...others] = agentRowGroups(agents);
  const runRows = runs?.rows ?? [];
  const otherRows = others.flatMap((group) => group.rows);
  if (!agents) return { installed: runRows.map((row) => ({ row, runs: true })), found: null, missing: [], more: otherRows.map((row) => ({ row, runs: false })) };
  const here = [...runRows.filter(installed).map((row) => ({ row, runs: true })), ...otherRows.filter(installed).map((row) => ({ row, runs: false }))];
  return {
    installed: here,
    found: here.length,
    missing: runRows.filter((row) => !installed(row)).map((row) => ({ row, runs: true })),
    more: otherRows.filter((row) => !installed(row)).map((row) => ({ row, runs: false })),
  };
}
