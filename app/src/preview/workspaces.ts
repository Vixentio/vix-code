// Development only: workspaces (model/workspaces.ts) at `?preview=workspaces`, answering src-tauri/src/workspaces.rs's
// commands as Rust would. `&state=`:
//   lane       a finished lane: Setup, two run actions (trusted), dependencies shared (the default)
//   untrusted  the same with run actions waiting to be trusted, and node_modules not shared (lockfile differs)
//   creating   a new lane while its copy is made and setup runs, with Cancel
//   setup      the same once the engine says setup runs (`startProgressV1`)
//   cancelling the same after Cancel, which the engine stops at once
//   failed     a lane whose setup failed, with Start again and setup's last lines
//   restoring  Restore bringing a lane freed with its saved changes back (`restorePatchV1`)
//   restored   the lane back with its saved changes, waiting for a message
//   archive    the Archive sheet over the finished lane
//   settings   Settings › Workspaces with archived requests (kept, saved as a patch)
//   teardown   the same with the project's teardown command and its last logs
//   teardownask the Archive sheet of a project with a teardown command
//   sidebar    several requests: one pinned, two with unread news, one being dragged over
// Nothing here reaches past the preview.

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";
import { previewRunTab } from "./terminal.ts";

const params = () => new URLSearchParams(location.search);
const state = () => params().get("state") ?? "lane";
const SHA = "c0ffee".padEnd(64, "0");
const RUNS_SHA = "be11a5".padEnd(64, "0");
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
let runsTrusted = state() !== "untrusted";
let settings = { archiveDays: 7, archiveOnMerge: true, dependenciesOff: [] as string[] };

function notify(method: string, params: Record<string, unknown>, delay = 0) {
  setTimeout(() => void emit("engine://notification", { method, params: { at: Date.now(), ...params } }), delay);
}

function finished(thread: string, title: string, delay: number) {
  notify("thread.activity", { thread, kind: "narration", text: "Done. The header now keeps its height when the menu opens." }, delay);
  notify("thread.task", { thread, task: `k-${thread}`, title, state: "readyForReview", status: "needsReview", files: 2, added: 14, removed: 6, model: "claude-sonnet-5-5" }, delay + 20);
}

/** The lane whose copy was freed last (its teardown's log). */
let freed = "";

/** The workspace commands while `?preview=workspaces`, or undefined for any other. */
export function previewWorkspaces(command: string, args: Record<string, unknown>, scenario: string): unknown {
  if (scenario !== "workspaces") return undefined;
  const thread = String(args.thread ?? "");
  switch (command) {
    case "environment_inspect":
      return {
        file: { sha256: SHA, include: [".env.local"], setup: "npm install", ...(state().startsWith("teardown") ? { teardown: "docker compose down" } : {}) },
        trusted: true,
        runs: { sha256: RUNS_SHA, actions: [
          { name: "Tests", command: "npm test", mode: "exclusive" },
          { name: "Storybook", command: "npm run storybook", mode: "concurrent" },
        ] },
        runsTrusted,
      };
    case "environment_trust":
      if (args.runsSha256 === RUNS_SHA) runsTrusted = true;
      return null;
    case "thread_start": {
      const s = state();
      if (args.restore === true) {
        if (s === "restoring") return new Promise(() => {});
        return later(300).then(() => ({ thread, task: `k-${thread}`, copy: `/Users/ada/Library/Application Support/ai.vixentio.code/Engine/Agents/thread-${thread}`,
          branch: "main", waiting: true }));
      }
      if (s === "creating" || s === "cancelling") return new Promise(() => {});
      if (s === "setup") {
        notify("thread.startProgress", { thread, step: "copying" }, 50);
        notify("thread.startProgress", { thread, step: "setup" }, 250);
        return new Promise(() => {});
      }
      if (s === "failed") {
        return later(300).then(() => {
          throw { reason: "setupFailed", message: "Setup failed in the copy. Check the setup command and its dependencies.", lines: [
            "npm error code ERESOLVE", "npm error ERESOLVE unable to resolve dependency tree", "npm error While resolving: shop-web@0.4.0",
            "npm error Found: react@19.2.0", "npm error Could not resolve dependency:", "npm error peer react@\"^18.0.0\" from react-day-picker@8.10.1",
          ] };
        });
      }
      finished(thread, String(args.instruction ?? "").includes("footer") ? "Footer links" : "Header keeps its height", 60);
      return { thread, task: `k-${thread}`, copy: `/Users/ada/Library/Application Support/ai.vixentio.code/Engine/Agents/thread-${thread}`, branch: "vixentio/header-height" };
    }
    case "thread_cancel_start":
      return { cancelled: true, stopping: params().get("workspaces") !== "old" };
    case "workspace_dependencies":
      return state() === "untrusted" ? { state: "differs", lockfile: "package-lock.json" } : { state: "shared", lockfile: "package-lock.json" };
    case "workspace_settings":
      return settings;
    case "workspace_settings_set":
      settings = { ...settings, archiveDays: Number(args.archiveDays), archiveOnMerge: args.archiveOnMerge === true };
      return null;
    case "project_dependencies_set": {
      const off = settings.dependenciesOff.filter((id) => id !== args.project);
      settings = { ...settings, dependenciesOff: args.on ? off : [...off, String(args.project)] };
      return null;
    }
    case "workspace_free":
      freed = thread;
      return { patch: true, bytes: 4_210 };
    case "workspace_patch":
      return { patch: true, bytes: 4_210 };
    case "workspace_patch_reveal":
      return null;
    case "workspace_teardowns":
      return state() !== "teardown" ? [] : [
        { thread: freed, project: "shop-web", at: Date.now() - 40_000, state: "failed", lines: [
          "time=\"2026-12-22T14:03:11Z\" level=warning msg=\"The PORT variable is not set.\"", " Container shop-db-1  Stopping", " Container shop-db-1  Error while Stopping",
          "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
        ] },
        { thread: "99999999-9999-4999-8999-999999999999", project: "shop-web", at: Date.now() - 7_300_000, state: "done", lines: [" Container shop-db-1  Removed", " Network shop_default  Removed"] },
        { thread: "88888888-8888-4888-8888-888888888888", project: "api", at: Date.now() - 90_000_000, state: "scriptsChanged", lines: [] },
      ];
    case "environment_run":
      return previewRunTab(String(args.thread), String(args.name), false);
    case "environment_setup":
      // Setup is an exclusive run: Run again closes the earlier Setup tab.
      return previewRunTab(String(args.thread), "Setup", true);
    default:
      return undefined;
  }
}

export async function seedWorkspaces(store: Store) {
  await store.workspaces.loadSettings();
  const project = store.get().projects[0];
  if (!project) return;
  const s = state();
  if (s === "sidebar") {
    for (const words of ["Fix the footer links", "Header keeps its height", "Search results paging", "Sign-in error copy"]) {
      await store.startThread(project, words, "auto");
    }
    await later(200);
    const ids = store.get().order;
    store.pin(ids[2]!);
    // The others' agents stopped while the person looked elsewhere: they're unread.
    store.show({ kind: "thread", id: ids[0]! });
    return;
  }
  // A start still making its copy never answers here: the window doesn't wait for it.
  if (s === "creating" || s === "setup") { void store.startThread(project, "Keep the header’s height when the menu opens", "auto"); return; }
  if (s === "cancelling") {
    void store.startThread(project, "Keep the header’s height when the menu opens", "auto");
    await later(200);
    const thread = Object.values(store.get().requests)[0]?.lanes[0]?.threadId;
    if (thread) await store.cancelCreation(thread);
    return;
  }
  const id = await store.startThread(project, "Keep the header’s height when the menu opens", "auto");
  if (s === "failed") return;
  await later(250);
  if (s === "teardownask") await store.workspaces.loadRuns(project.id);
  if (s === "archive" || s === "teardownask") store.workspaces.ask(id);
  if (s === "settings" || s === "teardown") {
    const second = await store.startThread(project, "Fix the footer links", "auto");
    await later(200);
    await store.workspaces.archive(id, "keep");
    await store.workspaces.archive(second, "free");
    store.show({ kind: "settings", section: "workspaces" });
  }
  if (s === "restoring" || s === "restored") {
    await store.workspaces.archive(id, "free");
    store.workspaces.restore(id);
    store.show({ kind: "thread", id });
  }
}
