// Development only: the project group commands (src-tauri/src/projects.rs) on a list in memory, with Rust's rules: a
// name of 1 to 60 characters on one line, each project in one group at most, a group with no projects dropped.
// The demo and the real-data window start with "Acme" holding the three acme folders; any other scenario starts with
// none, so its pictures stay as they were, unless `&groups=1` asks for "Acme" with its two. `&groups=none` starts with none.

import { groupName, type ProjectGroup } from "../model/projectGroups.ts";

const refusedName = { reason: "invalidInput", message: "Name the group in 1 to 60 characters, on one line." };
const missing = { reason: "groupMissing", message: "That group isn't there any more." };

let groups: ProjectGroup[] | null = null;
let made = 0;

function seeded(scenario: string): ProjectGroup[] {
  const asked = new URLSearchParams(location.search).get("groups");
  if (asked === "none") return [];
  if (["demo", "realdata"].includes(scenario)) return [{ id: "g-acme", name: "Acme", projects: ["p-web", "p-api", "p-mobile"] }];
  return asked === "1" ? [{ id: "g-acme", name: "Acme", projects: ["p-web", "p-api"] }] : [];
}

const tidy = (list: ProjectGroup[]) => list.filter((group) => group.projects.length > 0);

/** The preview's answer to a project group command, or undefined for any other command. */
export function previewProjectGroups(command: string, args: Record<string, unknown>, scenario: string): unknown {
  if (!command.startsWith("project_group")) return undefined;
  groups ??= seeded(scenario);
  const find = (id: unknown) => {
    const group = groups!.find((g) => g.id === id);
    if (!group) throw missing;
    return group;
  };
  switch (command) {
    case "project_groups_list":
      return groups;
    case "project_group_create": {
      const name = groupName(String(args.name ?? ""));
      if (!name) throw refusedName;
      const members = [...new Set((args.projects as string[] | undefined) ?? [])];
      if (!members.length) throw { reason: "invalidInput", message: "A group holds at least one project." };
      groups = tidy([...groups.map((g) => ({ ...g, projects: g.projects.filter((p) => !members.includes(p)) })),
        { id: `g-made-${++made}`, name, projects: members }]);
      return groups;
    }
    case "project_group_rename": {
      const name = groupName(String(args.name ?? ""));
      if (!name) throw refusedName;
      find(args.id);
      groups = groups.map((g) => (g.id === args.id ? { ...g, name } : g));
      return groups;
    }
    case "project_group_move": {
      const project = String(args.project);
      const to = args.group ? find(args.group) : null;
      if (to?.projects.includes(project)) return groups;
      groups = tidy(groups.map((g) => {
        const projects = g.projects.filter((p) => p !== project);
        return { ...g, projects: g.id === to?.id ? [...projects, project] : projects };
      }));
      return groups;
    }
    case "project_group_ungroup":
      find(args.id);
      groups = groups.filter((g) => g.id !== args.id);
      return groups;
    default:
      return undefined;
  }
}
