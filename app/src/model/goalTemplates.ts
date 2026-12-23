// What a goal can start from (docs/goals.md › Templates): the four Vix Code brings and the person's own. A template is
// titles and descriptions; whatever else a goal holds (its requests, notes, dates, project, people and limit) never
// goes into one. A task's title is its first line, its description the rest.

import { GOAL_LIMITS, type Goal } from "./goals.ts";

export interface GoalTemplate { id: string; name: string; outcome: string; tasks: readonly string[] }

export const TEMPLATES_KEPT = 20;

export const BUILT_IN_TEMPLATES: readonly GoalTemplate[] = [
  {
    id: "feature", name: "A feature", outcome: "People can …, and it works the same in the places it already touches.",
    tasks: [
      "Find where it belongs\nRead the code it touches and say which files change, what stays the same and what is unclear. Change nothing yet.",
      "Build the smallest version that works\nOne path from start to finish, behind the existing patterns and components.",
      "Handle what goes wrong\nEmpty, loading, failed and too long. Say in plain words what happened and what to do next.",
      "Add tests\nCover the main path and each way it can fail.",
      "Update the docs\nWhat it does, how to use it and what it doesn’t do.",
    ],
  },
  {
    id: "bugs", name: "A bug hunt", outcome: "Every bug on the list is fixed with a test that failed before, or written down with why not.",
    tasks: [
      "List what is broken\nGo through open issues, recent errors and failing tests. For each: how to see it, and what should happen instead.",
      "Reproduce the worst one in a test\nThe test fails now, for the reason people see.",
      "Fix its cause\nThe smallest change that makes the test pass, where the mistake is made rather than where it shows.",
      "Look for the same mistake elsewhere\nSearch for the pattern and fix or list each place.",
      "Run the whole suite\nNothing else may break.",
    ],
  },
  {
    id: "migration", name: "A migration", outcome: "Everything uses the new …, and the old one is gone from the code.",
    tasks: [
      "Map every use of the old one\nList the files, what each needs from it and any behaviour the new one doesn’t have.",
      "Put the new one beside the old\nBoth work, and nothing uses the new one yet.",
      "Move one use and compare\nPick a small one. Check that old and new give the same result.",
      "Move the rest in small groups\nEach group is its own change that can be undone.",
      "Write down how to go back\nThe steps, and until when they work.",
      "Remove the old one\nOnly once nothing imports it.",
    ],
  },
  {
    id: "release", name: "A release", outcome: "Version … is out, and people can read what changed.",
    tasks: [
      "List what changed since the last release\nFrom the commits and pull requests, in the words of someone who uses it.",
      "Check what must not break\nRun the tests and go through the main paths by hand.",
      "Fix what the check found\nOnly what would stop the release; list the rest.",
      "Write the release notes\nWhat is new, what changed and what to do when updating.",
      "Raise the version\nEvery place that names it, and nothing else.",
    ],
  },
];

const line = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, GOAL_LIMITS.title).trim();

/** The person's template from a goal, or null without a name. */
export function templateOf(goal: Goal, id: string, name: string): GoalTemplate | null {
  const named = line(name);
  return named ? { id, name: named, outcome: goal.outcome, tasks: goal.tasks.map((task) => task.text) } : null;
}

/** Rust's templates, checked again; what isn't one is left out. */
export function parseTemplates(value: unknown): GoalTemplate[] {
  const words = (each: unknown, limit: number) => (typeof each === "string" ? each.slice(0, limit) : "");
  return (Array.isArray(value) ? value : []).slice(0, TEMPLATES_KEPT).flatMap((each): GoalTemplate[] => {
    const raw = (each && typeof each === "object" ? each : {}) as { id?: unknown; name?: unknown; outcome?: unknown; tasks?: unknown };
    const name = words(raw.name, GOAL_LIMITS.title);
    if (typeof raw.id !== "string" || !/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(raw.id) || !name) return [];
    const tasks = (Array.isArray(raw.tasks) ? raw.tasks : []).slice(0, GOAL_LIMITS.tasks).map((task) => words(task, GOAL_LIMITS.task)).filter((task) => task.trim());
    return [{ id: raw.id, name, outcome: words(raw.outcome, GOAL_LIMITS.outcome), tasks }];
  });
}
