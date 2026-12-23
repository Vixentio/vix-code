import assert from "node:assert/strict";
import { test } from "node:test";

import { dropMove, groupName, groupOf, projectSections, type ProjectGroup } from "../src/model/projectGroups.ts";

const project = (id: string) => ({ id, name: id, root: `/code/${id}` });
const projects = ["tools", "app", "notes", "website", "api"].map(project);
const group = (id: string, name: string, members: string[]): ProjectGroup => ({ id, name, projects: members });

test("with no groups every project is its own section, in the projects' order", () => {
  const sections = projectSections(projects, []);
  assert.deepEqual(sections.map((section) => section.group), [null, null, null, null, null]);
  assert.deepEqual(sections.flatMap((section) => section.projects.map((p) => p.id)), ["tools", "app", "notes", "website", "api"]);
});

test("a group stands where its first project stood and lists its projects in its own order", () => {
  const vixentio = group("g1", "Vixentio", ["website", "app"]);
  const sections = projectSections(projects, [vixentio]);
  assert.deepEqual(sections.map((section) => section.group?.name ?? section.projects[0]!.id), ["tools", "Vixentio", "notes", "api"]);
  assert.deepEqual(sections[1]!.projects.map((p) => p.id), ["website", "app"], "the group's order, not the list's");
  // Each project shows once.
  assert.deepEqual(sections.flatMap((section) => section.projects.map((p) => p.id)).sort(), ["api", "app", "notes", "tools", "website"]);
});

test("a group's unknown or repeated projects and a group of none are left out", () => {
  const sections = projectSections(projects, [
    group("g1", "Gone", ["removed"]),
    group("g2", "Vixentio", ["app", "removed", "app"]),
    group("g3", "Also app", ["app", "api"]),
  ]);
  assert.deepEqual(sections.map((section) => section.group?.id ?? section.projects[0]!.id), ["tools", "g2", "notes", "website", "g3"]);
  assert.deepEqual(sections[1]!.projects.map((p) => p.id), ["app"]);
  assert.deepEqual(sections[4]!.projects.map((p) => p.id), ["api"], "app stays in the first group that names it");
  assert.equal(groupOf([group("g2", "Vixentio", ["app"])], "app")?.id, "g2");
  assert.equal(groupOf([group("g2", "Vixentio", ["app"])], "api"), null);
});

test("a group's name is trimmed, one line and at most 60 characters, as Rust keeps it", () => {
  assert.equal(groupName("  Vixentio "), "Vixentio");
  assert.equal(groupName("é".repeat(60)), "é".repeat(60));
  for (const bad of ["", "   ", "a\tb", "a\nb", "x".repeat(61)]) assert.equal(groupName(bad), null, JSON.stringify(bad));
});

test("dropping a project moves it only when it lands somewhere else", () => {
  const groups = [group("g1", "Vixentio", ["app", "website"]), group("g2", "Tools", ["tools"])];
  assert.deepEqual(dropMove(groups, "app", "g2"), { project: "app", group: "g2" }, "into another group");
  assert.deepEqual(dropMove(groups, "app", null), { project: "app", group: null }, "out of its group");
  assert.deepEqual(dropMove(groups, "notes", "g1"), { project: "notes", group: "g1" }, "a project on its own joins one");
  assert.equal(dropMove(groups, "app", "g1"), null, "its own group: nothing to do");
  assert.equal(dropMove(groups, "notes", null), null, "already in no group");
  assert.equal(dropMove(groups, "app", undefined), null, "dropped outside every target");
});
