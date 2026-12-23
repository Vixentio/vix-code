import assert from "node:assert/strict";
import { test } from "node:test";

import { activityView, railCurrent, railPage, railSection, returnToProjects, sidebarShown } from "../src/ui/rail.ts";

test("the rail marks the place each view belongs to", () => {
  // Projects: everything the sidebar's tree opens.
  for (const view of [
    { kind: "new" }, { kind: "thread", id: "r1" }, { kind: "thread", id: "r1", review: true }, { kind: "hosted", id: "h1" },
    { kind: "work" }, { kind: "bots" }, { kind: "bot", id: "b1" },
  ] as const) assert.equal(railSection(view), "projects", view.kind);
  // Needs you is one of More's pages now; Activity is the sidebar's list (railCurrent).
  assert.equal(railSection({ kind: "asks" }), "more");
  assert.equal(railSection({ kind: "tasks" }), "tasks");
  // A pull request's page is opened from Tasks and stays its place.
  assert.equal(railSection({ kind: "pull", url: "https://github.com/a/b/pull/1", request: null }), "tasks");
  assert.equal(railSection({ kind: "automations" }), "automations");
  // Usage is one of More's pages; Settings and the hosting page are Settings'.
  assert.equal(railSection({ kind: "usage" }), "more");
  assert.equal(railSection({ kind: "settings", section: "agents" }), "settings");
  assert.equal(railSection({ kind: "hosting" }), "settings");
});

test("Tasks and Automations are full pages beside the rail, as the sidebar's own pages are not", () => {
  assert.equal(railPage({ kind: "tasks" }), true);
  assert.equal(railPage({ kind: "automations" }), true);
  assert.equal(railPage({ kind: "pull", url: "https://github.com/a/b/pull/1", request: "r1" }), true);
  for (const view of [{ kind: "new" }, { kind: "asks" }, { kind: "usage" }, { kind: "thread", id: "r1" }] as const) {
    assert.equal(railPage(view), false, view.kind);
  }
  // The person's own choice to hide the sidebar holds everywhere; a full page hides it without changing that choice.
  assert.equal(sidebarShown({ kind: "new" }, false), true);
  assert.equal(sidebarShown({ kind: "new" }, true), false);
  assert.equal(sidebarShown({ kind: "tasks" }, false), false);
  assert.equal(sidebarShown({ kind: "automations" }, false), false);
});

test("Projects goes back to the request or page the person last had open there", () => {
  const requests = { r1: {} };
  assert.deepEqual(returnToProjects(null, requests), { kind: "new" }, "nothing yet: New request");
  assert.deepEqual(returnToProjects({ kind: "thread", id: "r1" }, requests), { kind: "thread", id: "r1" });
  // Review is a mode of the request, not a place to come back to.
  assert.deepEqual(returnToProjects({ kind: "thread", id: "r1", review: true }, requests), { kind: "thread", id: "r1" });
  assert.deepEqual(returnToProjects({ kind: "thread", id: "gone" }, requests), { kind: "new" }, "a removed request: New request");
  assert.deepEqual(returnToProjects({ kind: "bot", id: "b1" }, requests), { kind: "bot", id: "b1" });
  assert.deepEqual(returnToProjects({ kind: "work" }, requests), { kind: "work" });
  // A view that isn't Projects' is never where Projects goes.
  assert.deepEqual(returnToProjects({ kind: "usage" }, requests), { kind: "new" });
});

test("Activity is the sidebar's content: the rail marks it while anything the sidebar opens is on screen", () => {
  // What the sidebar opened: the sidebar's place is the rail's current one.
  for (const view of [{ kind: "new" }, { kind: "thread", id: "r1" }, { kind: "bot", id: "b1" }, { kind: "work" }] as const) {
    assert.equal(railCurrent(view, "activity"), "activity", view.kind);
    assert.equal(railCurrent(view, "projects"), "projects", view.kind);
  }
  // A page of the rail's own marks its place whatever the sidebar shows.
  assert.equal(railCurrent({ kind: "tasks" }, "activity"), "tasks");
  assert.equal(railCurrent({ kind: "automations" }, "projects"), "automations");
  assert.equal(railCurrent({ kind: "usage" }, "activity"), "more");
  assert.equal(railCurrent({ kind: "asks" }, "activity"), "more");
  assert.equal(railCurrent({ kind: "settings", section: "general" }, "activity"), "settings");
});

test("pressing Activity keeps the work area, unless a full page hides the sidebar", () => {
  const requests = { r1: {} };
  // The work area keeps what it showed: no view to go to.
  for (const view of [{ kind: "new" }, { kind: "thread", id: "r1" }, { kind: "usage" }, { kind: "asks" }] as const) {
    assert.equal(activityView(view, { kind: "thread", id: "r1" }, requests), null, view.kind);
  }
  // Tasks and Automations leave no room for the sidebar: the work area goes back to where Projects would.
  assert.deepEqual(activityView({ kind: "tasks" }, { kind: "thread", id: "r1" }, requests), { kind: "thread", id: "r1" });
  assert.deepEqual(activityView({ kind: "automations" }, null, requests), { kind: "new" });
  // Settings is a full page now too: Activity leaves it the same way.
  assert.deepEqual(activityView({ kind: "settings", section: "agents" }, { kind: "thread", id: "r1" }, requests), { kind: "thread", id: "r1" });
});
