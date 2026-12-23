// The person's groups of projects (src-tauri/src/projects.rs keeps them in the settings file): "Vixentio" holding the
// app's folder and the website's. Only how the sidebar, New request and Settings › Projects arrange this computer's
// folders; each project is still an ordinary registered folder, and nothing here is sent anywhere.

import type { Project } from "../ipc.ts";

export interface ProjectGroup {
  id: string;
  name: string;
  /** Project ids, in the order the group shows them. */
  projects: string[];
}

/** One heading's worth of projects: a group and its projects, or (group null) one project on its own. */
export interface ProjectSection<P extends Pick<Project, "id"> = Project> {
  group: ProjectGroup | null;
  projects: P[];
}

/** A group's name in characters (Rust's `MAX_GROUP_NAME`). */
export const MAX_GROUP_NAME = 60;

/** A name as Rust keeps it: trimmed, 1 to 60 characters, on one line; null when Rust would refuse it. */
export function groupName(name: string): string | null {
  const trimmed = name.trim();
  const length = [...trimmed].length;
  // eslint-disable-next-line no-control-regex
  return length > 0 && length <= MAX_GROUP_NAME && !/[\u0000-\u001f\u007f-\u009f]/u.test(trimmed) ? trimmed : null;
}

/** The group a project is in, if any. */
export function groupOf(groups: readonly ProjectGroup[], project: string): ProjectGroup | null {
  return groups.find((group) => group.projects.includes(project)) ?? null;
}

/**
 * The projects as headings, in the projects' own order: a group stands where its first project stood and lists its
 * projects in its own order; a project in no group is a section of its own. A project the list doesn't have, one a
 * group repeats or one an earlier group already holds is left out, and so is a group left with none (as Rust tidies).
 */
export function projectSections<P extends Pick<Project, "id">>(projects: readonly P[], groups: readonly ProjectGroup[]): ProjectSection<P>[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const placed = new Set<string>();
  const members = new Map<string, { group: ProjectGroup; projects: P[] }>();
  const groupFor = new Map<string, string>();
  for (const group of groups) {
    const list: P[] = [];
    for (const id of group.projects) {
      const project = byId.get(id);
      if (!project || placed.has(id)) continue;
      placed.add(id);
      list.push(project);
      groupFor.set(id, group.id);
    }
    if (list.length) members.set(group.id, { group, projects: list });
  }
  const sections: ProjectSection<P>[] = [];
  const shown = new Set<string>();
  for (const project of projects) {
    const id = groupFor.get(project.id);
    if (!id) { sections.push({ group: null, projects: [project] }); continue; }
    if (shown.has(id)) continue;
    shown.add(id);
    sections.push(members.get(id)!);
  }
  return sections;
}

/**
 * What dropping a dragged project does (Settings › Projects): `over` is the group it was let go on, null for "Not in a
 * group", undefined for anywhere else. A move only when that differs from where it is; otherwise nothing.
 */
export function dropMove(groups: readonly ProjectGroup[], project: string, over: string | null | undefined): { project: string; group: string | null } | null {
  if (over === undefined) return null;
  const from = groupOf(groups, project)?.id ?? null;
  return from === over ? null : { project, group: over };
}

/** The project of requests with no project: the repository Rust keeps in the app's own data (`projects_scratch`). */
export const isScratch = (project: { name: string; root: string }) => project.name === "Scratch" && /[\\/]Scratch[\\/][^\\/]+[\\/]Scratch$/u.test(project.root);
/** The Project menu's row for it, before it's been made. */
export const NO_PROJECT = "no-project";
/** The Project menu's last row: the New project sheet. */
export const NEW_PROJECT = "new-project";
