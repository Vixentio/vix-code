// Runs what the palette, a shortcut or the native menu asks for, through the store's own actions. A command that can't
// run now does nothing: the same availability the palette shows (items.ts) is checked again here.

import { NO_WORDS } from "../../goalStore.ts";
import { comfortStore } from "../../comfortStore.ts";
import type { CloudAnswer } from "../../model/cloudWatch.ts";
import { reviewable } from "../../model/publication.ts";
import { checklistHidden } from "../../model/onboarding.ts";
import { defaultTab, laneView } from "../../terminal/laneView.ts";
import { laneFind } from "../laneFind.ts";
import { rightPanel } from "../rightPanel.ts";
import type { Store, View } from "../../store.ts";
import { stepTab, stripTabs } from "../../model/terminalTabs.ts";
import { previousCheckpoint } from "../../model/turns.ts";
import {
  adjacentRow, commandSpecs, currentRequest, laneWithTerminal, lastTerminal, openQuestion, pendingPlan, projectOfTerminal, questionAnswers,
  type CommandEnv, type CommandId, type PaletteTarget,
} from "./items.ts";

export interface CommandUi {
  toggleSidebar(): void;
  revealChecklist?(): void;
  openPalette(): void;
  /** The page in front in a window of its own, or its window forward (windowStore.ts). */
  openWindow?(): void;
  /** Whether a terminal tab is in a window of its own: the tabs' keys pass over it. */
  apart?(page: string): boolean;
  /** Presses the plan's own Approve button, so its choices (where to run, caps) and answers are the ones the person sees.
   *  `thread`: that agent's plan. False when it isn't on screen. */
  pressApprove(thread?: string): boolean;
  /** The Keyboard shortcuts sheet (`?`, the palette, Help › Keyboard Shortcuts); without one, Settings lists them. */
  openShortcuts?(): void;
  /** The terminals (terminal/actions.ts): they reach the core and the page, which this file doesn't. */
  terminals?: {
    /** Shows a lane's own terminal, or goes back to what was there before it. */
    toggleLane(thread: string): void;
    /** A new terminal in a project's folder, as a tab; null when there is no project to open in. */
    open(project: string | null): void;
    /** The machines reached over SSH (MachinesSheet.tsx); absent where the core can't run ssh. */
    machines?(): void;
    /** The commands the person saved (SavedCommands.tsx): the sheet, and running one in a project's folder. */
    commands?: { show(): void; run(id: string, project: string | null): void };
    /** Closes a terminal tab, asking first while something runs in it. */
    close(page: string): void;
  };
}

export interface CommandContext extends CommandEnv {
  store: Store;
  ui: CommandUi;
}

/** Runs a command if it can run now. Returns whether it ran. */
export function runCommand(id: CommandId, context: CommandContext): boolean {
  const { state, store, ui } = context;
  if (commandSpecs(context)[id].disabled) return false;
  const request = currentRequest(state);
  switch (id) {
    case "new-request":
      store.show({ kind: "new" });
      return true;
    case "search-sessions":
      // Again while it's open: its field takes the keys, its words and filters kept.
      store.show(state.view.kind === "search" ? { ...state.view } : { kind: "search", ...(request ? { request: request.id } : {}) });
      return true;
    case "go-back":
      store.goBack();
      return true;
    case "go-forward":
      store.goForward();
      return true;
    case "next-lane":
    case "previous-lane": {
      const row = adjacentRow(state, id === "next-lane" ? 1 : -1);
      if (!row) return false;
      if (row.thread) store.follow(row.id, row.thread);
      else store.show({ kind: "thread", id: row.id });
      return true;
    }
    // `.` and ⇧. (design § 6.2's pause keys) run Pause and Continue where the engine can pause (`laneKeyCommand`).
    case "pause-lane":
      if (!request?.followed) return false;
      void store.lanes.pause(request.followed);
      return true;
    case "continue-lane":
      if (!request?.followed) return false;
      void store.lanes.continue(request.followed);
      return true;
    case "side-chat":
      if (!request?.followed) return false;
      store.lanes.openSide(request.followed);
      rightPanel.open(request.followed);
      return true;
    case "continue-with-agent":
      if (!request?.followed) return false;
      store.openFork(request.id, request.followed, null, true);
      return true;
    case "stop-lane":
      if (!request?.followed) return false;
      void store.stop(request.followed);
      return true;
    case "resume-lane":
      if (!request?.followed) return false;
      void store.resume(request.followed);
      return true;
    case "go-needs-you":
      store.show({ kind: "asks" });
      return true;
    case "go-team-work":
      store.show({ kind: "work" });
      return true;
    case "go-bots":
      store.show({ kind: "bots" });
      return true;
    case "find-in-lane":
      return laneFind.open();
    case "stop-all":
      if (!request) return false;
      void store.stopAll(request.id);
      return true;
    case "message-all":
      if (!request) return false;
      store.askMessageAll(request.id);
      return true;
    case "rename-request":
      if (!request) return false;
      store.askRename(request.id);
      return true;
    case "request-notes":
      if (!request) return false;
      store.askNotes(request.id);
      return true;
    case "remove-request":
      if (!request) return false;
      store.askRemove(request.id);
      return true;
    case "answer-first":
    case "answer-second": {
      const question = openQuestion(state);
      if (!question) return false;
      const answers = questionAnswers(question);
      const choice = id === "answer-first" ? answers.first : answers.second;
      if (!choice) return false;
      if (question.cloud) void store.answerCloud(question.item.threadId!, question.item.questionId, choice.answer as CloudAnswer);
      else void store.answer(question.item.questionId, choice.answer as "allowOnce" | "deny");
      return true;
    }
    case "approve-plan": {
      const plan = pendingPlan(state);
      if (!plan) return false;
      if (plan.kind === "lane") {
        // One that isn't on screen is only opened: nobody approves a plan they don't see. The next time presses its button.
        if (!ui.pressApprove(plan.thread.id)) {
          laneView.talk(plan.thread.id);
          rightPanel.goTo(store, plan.request.id, plan.thread.id);
        }
        return true;
      }
      return ui.pressApprove();
    }
    case "open-review":
      if (!request) return false;
      if (request.publication || reviewable(request)) void store.review(request.id);
      else store.show({ kind: "thread", id: request.id, review: true });
      return true;
    case "publish":
      if (!request) return false;
      void store.publish(request.id);
      return true;
    case "settings":
      store.show({ kind: "settings", section: "general" });
      return true;
    case "shortcuts":
      if (ui.openShortcuts) ui.openShortcuts();
      else store.show({ kind: "settings", section: "general" });
      return true;
    case "send-feedback":
      void store.openFeedback();
      return true;
    case "export-diagnostics":
      void store.exportDiagnostics();
      return true;
    case "zoom-in":
      comfortStore.zoomIn();
      return true;
    case "zoom-out":
      comfortStore.zoomOut();
      return true;
    case "zoom-reset":
      comfortStore.zoomReset();
      return true;
    case "hosting-settings":
      store.show({ kind: "settings", section: "hosting" });
      return true;
    case "add-project":
      store.newProject.open();
      return true;
    case "restart-engine":
      // Asks first while agents work here; Rust refuses it again during a Publish or a move.
      store.askRestartEngine();
      return true;
    case "sign-out":
      void store.signOut();
      return true;
    case "open-window":
      if (!ui.openWindow) return false;
      ui.openWindow();
      return true;
    case "toggle-sidebar":
      ui.toggleSidebar();
      return true;
    case "palette":
      ui.openPalette();
      return true;
    case "open-editor":
    case "open-terminal":
    case "reveal-copy":
      if (!request?.followed) return false;
      void store.openCopy(request.followed, id === "open-editor" ? "editor" : id === "open-terminal" ? "terminal" : "finder");
      return true;
    case "raw-view": {
      const lane = request?.lanes.find((item) => item.threadId === request.followed);
      if (!lane?.thread) return false;
      laneView.toggleRaw(lane.threadId, defaultTab(!!lane.thread.cloud));
      return true;
    }
    case "terminal": {
      // The lane's own, with one in front; a terminal tab goes back to the page beside it; anywhere else the project
      // terminal opened last, or a new one.
      const lane = laneWithTerminal(state);
      if (lane && request) {
        // A review has no room for it.
        if (state.view.kind === "thread" && state.view.review) store.show({ kind: "thread", id: request.id });
        ui.terminals?.toggleLane(lane);
      } else if (state.view.kind === "terminal") {
        store.show(store.besideTabs());
      } else {
        const project = projectOfTerminal(state);
        const last = lastTerminal(state, project);
        if (last) store.show({ kind: "terminal", id: last });
        else ui.terminals?.open(project);
      }
      return true;
    }
    case "new-terminal":
      ui.terminals?.open(projectOfTerminal(state));
      return true;
    case "new-browser-tab":
      // The key is left alone where there's no browser, and in a window of one page.
      if (!state.browser?.support?.available || context.extra) return false;
      store.browser.newPage();
      return true;
    case "machine-terminal":
      ui.terminals?.machines?.();
      return true;
    case "close-terminal":
      if (state.view.kind === "browser") {
        void store.browser.closePage(state.view.id);
        return true;
      }
      if (state.view.kind !== "terminal") return false;
      if (state.view.id) ui.terminals?.close(state.view.id);
      else store.show(store.besideTabs());
      return true;
    case "next-tab":
    case "previous-tab": {
      const next = stepTab<View>(state.view, store.besideTabs(), stripTabs(state).filter((tab) => tab.kind !== "terminal" || !ui.apart?.(tab.id)), id === "next-tab" ? 1 : -1);
      if (!next) return false;
      store.show(next);
      return true;
    }
    case "fork-last-turn": {
      const thread = request?.followed;
      const turns = thread ? state.checkpoints?.[thread]?.turns?.turns ?? [] : [];
      if (!request || !thread || !turns.length) return false;
      store.openFork(request.id, thread, Math.max(...turns.map((turn) => turn.number)));
      return true;
    }
    case "open-preview":
    case "reload-preview":
    case "pick-element":
    case "close-preview": {
      const lane = request?.lanes.find((item) => item.threadId === request.followed);
      if (!lane) return false;
      if (id === "open-preview") void store.preview.open(lane.threadId, lane.name);
      else if (id === "reload-preview") void store.preview.reload(lane.threadId);
      else if (id === "pick-element") void store.preview.pick(lane.threadId);
      else void store.preview.close(lane.threadId);
      return true;
    }
    case "dev-server":
    case "open-dev-preview": {
      const thread = request?.followed;
      const env = thread ? state.environments.lanes[thread] : undefined;
      if (!thread || !env) return false;
      if (id === "open-dev-preview") void store.environment.open(thread);
      else if (env.state === "running" || env.state === "starting") void store.environment.stop(thread);
      else void store.environment.start(thread);
      return true;
    }
    case "big-terminal":
      if (!request?.followed) return false;
      laneView.toggleBig(request.followed);
      return true;
    case "show-diff":
    case "show-activity":
      if (!request?.followed) return false;
      laneView.setTab(request.followed, id === "show-diff" ? "Diff" : "Activity");
      return true;
    case "rewind-last-turn":
    case "undo-rewind":
    case "turn-diff": {
      const thread = request?.followed;
      if (!thread) return false;
      if (id === "rewind-last-turn") {
        const back = previousCheckpoint(state.checkpoints?.[thread]?.turns);
        if (back === null) return false;
        void store.checkpoints.ask(thread, back);
      } else if (id === "undo-rewind") {
        void store.checkpoints.undo(thread);
      } else {
        store.checkpoints.setScope(thread, "turn");
        laneView.setTab(thread, "Diff");
      }
      return true;
    }
  }
}

/** Goes to a request or a lane, or runs a command. */
export function runTarget(target: PaletteTarget, context: CommandContext): boolean {
  const { store } = context;
  const request = currentRequest(context.state);
  switch (target.kind) {
    case "command":
      return runCommand(target.command, context);
    case "showChecklist":
      if (!checklistHidden(store.get().checklistPreference)) return false;
      store.setChecklistShown(true);
      context.ui.revealChecklist?.();
      return true;
    case "request":
      store.show({ kind: "thread", id: target.requestId });
      return true;
    case "lane":
      rightPanel.goTo(store, target.requestId, target.threadId);
      return true;
    case "asks":
      store.show({ kind: "asks" });
      return true;
    case "bots":
      store.show({ kind: "bots" });
      return true;
    case "newScheduled":
      store.scheduled.openSheet();
      return true;
    case "newBot":
      store.localBots.openSheet();
      return true;
    case "bot":
      store.show({ kind: "bot", id: target.botId });
      return true;
    case "savedCommand":
      context.ui.terminals?.commands?.run(target.commandId, projectOfTerminal(context.state));
      return true;
    case "savedCommands":
      context.ui.terminals?.commands?.show();
      return true;
    case "goal":
      store.show({ kind: "goal", id: target.goalId });
      return true;
    case "newGoal":
      store.goals.sheet({ kind: "new", from: NO_WORDS });
      return true;
    case "archivedGoals":
      store.goals.sheet({ kind: "archived" });
      return true;
    case "runBot":
      void store.localBots.run(target.botId);
      store.show({ kind: "bot", id: target.botId });
      return true;
    case "searchSessions":
      store.show({ kind: "search", query: target.query, ...(request ? { request: request.id } : {}) });
      return true;
    case "usage":
      store.show({ kind: "usage" });
      return true;
    case "tasks":
      store.show({ kind: "tasks" });
      return true;
    case "automations":
      store.show({ kind: "automations" });
      return true;
    case "memory":
      store.show({ kind: "memory", share: target.share, project: target.project });
      return true;
    case "settings":
      store.show({ kind: "settings", section: target.section });
      return true;
    case "botTab":
      store.show({ kind: "bot", id: target.botId, tab: target.tab });
      return true;
    case "stopBot":
      void store.localBots.stop(target.botId);
      return true;
    case "newBotFrom":
      store.localBots.openSheet(target.template);
      return true;
    case "routine":
      store.show({ kind: "bots", select: "routine:" + target.routineId });
      return true;
    case "routineRun":
      void store.bots.runNow(target.routineId);
      store.show({ kind: "bots", select: "routine:" + target.routineId });
      return true;
    case "routinePause":
      void store.bots.pause(target.routineId);
      store.show({ kind: "bots", select: "routine:" + target.routineId });
      return true;
    case "routineResume": {
      const routine = context.state.bots?.teams.flatMap((team) => team.routines).find((item) => item.id === target.routineId);
      if (!routine) return false;
      void store.bots.resume(routine);
      store.show({ kind: "bots", select: "routine:" + target.routineId });
      return true;
    }
    case "newRoutine":
      store.show({ kind: "bots" });
      store.bots.openNew(target.share);
      return true;
  }
}
