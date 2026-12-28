// First, so a failure anywhere in start-up is shown and never leaves an empty window.
import { markDrawn } from "./startFailure.ts";

import "@fontsource-variable/inter";
import "@fontsource-variable/inter-tight";
import "@fontsource-variable/geist-mono";
import "./app.css";

import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { agentUpdates as agentVersions, finishedApp, acrossPlan, aiReview, coordinator, diagnostics, github, goals, herePlan, newProject, night, scheduled, profile, publishing, account, agents, assigned, attachments, backend, bots, checkpoints, cloudChange, connectedAccounts, issues, linearReply, onConnectionCompleted, onLinearConnected, engine, environments, extraWindows, folderTry, guidancePictures, host, lanes, links, plan, presence, previewWindows, browser, projectGroups, projects, requests, runWithoutAsking, running, sessions, sessionShare, teamChanges, teamFolders, teamLive, teamPage, threads, tray, slack, web, workspaces, rollout, workWaiting, messaging, stopBackground, summarise } from "./ipc.ts";
import { encodePicture } from "./ui/pictureEncode.ts";
import { ErrorBoundary } from "./ui/ErrorBoundary.tsx";
import { linkAttention } from "./attentionLink.ts";
import { comfortStore } from "./comfortStore.ts";
import { agentName } from "./model/agents.ts";
import { limitLines } from "./model/limits.ts";
import { remoteAttention, remoteStore } from "./remote/live.ts";
import { limits } from "./ui/limitsRead.ts";
import { edits, scanText } from "./fileStore.ts";
import { runStartup, type Startup } from "./startup.ts";
import { createStore } from "./store.ts";
import { App } from "./ui/App.tsx";
import { ExtraWindow } from "./ui/ExtraWindow.tsx";
import { StoreContext } from "./ui/useStore.ts";
import { WindowsContext } from "./ui/useWindows.ts";
import { keepTyped, restoreTyped } from "./typedWords.ts";
import { drawPage, farewell, frontPage, openPage } from "./windowPage.tsx";
import { createWindows } from "./windowStore.ts";

// Theme, zoom, code size and custom shortcuts are applied immediately from comfortStore before first paint.

const store = createStore({
  host,
  environments,
  workspaces,
  running,
  goals,
  night,
  scheduled,
  profile,
  links,
  sessionShare,
  teamPage,
  scan: scanText,
  changes: { diff: threads.diff, fileDiff: threads.fileDiff },
  checkpoints,
  folderTry,
  finishedApp,
  messaging,
  summarise,
  stopBackground,
  lanes,
  aiReview,
  coordinator,
  acrossPlan,
  herePlan,
  previewWindows,
  browser,
  bots,
  connectedAccounts,
  issues,
  linearReply,
  preferences: localStorage,
  publishing,
  github,
  diagnostics,
  web,
  slack,
  track: presence.track,
  accountState: account.state,
  signOut: account.signOut,
  engineStatus: engine.status,
  listProjects: projects.list,
  newProject,
  scratchProject: projects.scratch,
  removeProject: projects.remove,
  eraseProject: projects.erase,
  removedProjects: projects.removed,
  projectGroups,
  workList: () => backend.call("sharing", { action: "workList", archived: false, limit: 50 }),
  sharing: (action, body) => backend.call("sharing", { ...body, action }),
  chat: (action, body) => backend.call("chat", { ...body, action }),
  teamLive,
  assigned,
  memoryFeature: rollout.memory,
  teamChanges,
  teamFolders,
  workWaiting,
  pictures: { read: attachments.preview, encode: encodePicture, upload: guidancePictures.upload },
  planRequest: plan.request,
  openCopy: threads.openCopy,
  start: (thread, project, instruction, mode, after, agentName, trustedSha256, team, choice, attachments, startPoint, restore, changes, settle, planFirst, planApproved, maxTurns) =>
    threads.start(thread, project, instruction, mode, choice?.model ?? null, after, agentName, trustedSha256, team, choice?.agent, attachments, startPoint, choice?.options ?? null,
      restore, changes, settle, planFirst, planApproved, maxTurns),
  listAgents: agents.list,
  listModels: agents.models,
  configure: threads.configure,
  profiles: { list: agents.profiles, add: agents.addProfile, remove: agents.removeProfile, order: agents.orderProfiles, check: agents.checkProfile,
    addGateway: agents.addGateway, gatewayToken: agents.gatewayToken },
  ownAgents: { add: agents.add, remove: agents.remove },
  confirmMode: threads.confirmMode,
  discardChange: cloudChange.discard,
  runWithoutAsking,
  answer: threads.answer,
  approvePlan: threads.approvePlan,
  steer: threads.steer,
  stop: threads.stop,
  restoreRequests: requests.restore,
  saveRequests: requests.save,
  laneHistory: requests.history,
  searchHistory: requests.search,
  sessions: { search: sessions.search, read: sessions.read },
  resume: requests.resume,
  archive: requests.archive,
  restartEngine: engine.restart,
  newID: () => crypto.randomUUID(),
  now: () => Date.now(),
});

// Keep idle handling independent of mounted panes, including lanes behind Grid or another request.
function activeLane(view = store.get().view) {
  const thread = view.kind === "thread" && store.get().requests[view.id]?.followed;
  if (thread) store.environment.activity(thread);
}
/** What to tell again when the window in front changes (attentionLink.ts). */
let lookedAt = () => undefined as void;
// The windows a request, a terminal, a pull request or Tasks can have of its own. They're drawn from this page, so this
// one store and its timers serve every window (windowStore.ts).
const windows = createWindows(store, extraWindows, {
  open: openPage,
  front: frontPage,
  draw: (win, own, gone) => drawPage(win, <ExtraWindow windows={windows} own={own} />, {
    gone,
    focus(on) { if (on) windows.used(own.id); lookedAt(); },
    active: () => activeLane(own.view),
    drag: (action) => void extraWindows.drag(own.id, action === "zoom").catch(() => undefined),
  }),
});

const root = createRoot(document.getElementById("root")!);
const inMain = { windows, own: null };
function draw(startup: Startup) {
  root.render(
    <StrictMode>
      <ErrorBoundary scope="window">
        <WindowsContext value={inMain}>
          <StoreContext value={windows.main}>
            <App startup={startup} />
          </StoreContext>
        </WindowsContext>
      </ErrorBoundary>
    </StrictMode>,
  );
}

flushSync(() => draw({ kind: "starting" }));
markDrawn();

void runStartup(async (wait) => {
  // Development and the demo build only (`VITE_DEMO=1`, demo/README.md). Production builds drop the mocked core and
  // scripted engine.
  const preview = (import.meta.env.DEV || import.meta.env.VITE_DEMO === "1") && !("__TAURI_INTERNALS__" in window)
    ? await wait("core", () => import("./preview/preview.ts")) : null;
  const scenario = preview?.installPreview();

  await wait("engine", () => engine.onNotification((method, params) => store.notification(method, params)));
  await wait("engine", () => engine.onStatus((status) => store.engineStatus(status)));
  await wait("core", () => presence.listen(store.presence));
  await wait("core", () => night.onTick(() => void store.night.tick()));
  await wait("core", () => scheduled.onTick(() => store.scheduled.tick()));
  await wait("core", () => teamLive.listen(store.teamLiveEvent));
  await wait("core", () => onConnectionCompleted(store.localBots.connectionCompleted));
  await wait("core", () => onLinearConnected(store.linearReplies.connected));
  await wait("core", store.load);
  restoreTyped(store, sessionStorage);
  await wait("core", () => extraWindows.onClosed(windows.closed));
  await wait("core", windows.load);
  window.addEventListener("pagehide", () => {
    keepTyped(store.get(), sessionStorage);
    for (const { win } of windows.list()) farewell(win);
  });
  await wait("core", () => comfortStore.load());
  await wait("core", () => previewWindows.onClosed((thread) => store.preview.closed(thread)));
  await wait("core", () => browser.onState((lane) => store.browser.changed(lane)));
  await wait("core", () => browser.onTab((tab) => store.browser.pageOpened(tab)));
  void store.preview.load();
  void store.browser.load();
  if (preview && scenario) await wait("engine", () => preview.seedPreview(store, scenario));

  const attentionLink = linkAttention({ ...store, show: windows.show }, {
    report: tray.report,
    // A page that is in a window of its own isn't looked at here.
    focused: () => document.hasFocus() && document.visibilityState === "visible" && !windows.holder(store.get().view),
    extra: () => windows.list().find((each) => each.win === frontPage())?.view ?? null,
    limits: () => limitLines(limits.get().reads, Date.now(), (agent) => agentName(agent, store.get().agents), comfortStore.get().settings.limitView),
    unsaved: () => edits.size > 0,
    sounds: () => comfortStore.get().settings.sounds,
    playSound: (sound) => comfortStore.playSound(sound),
    remote: remoteAttention,
  });
  remoteStore.subscribe(attentionLink.update);
  limits.subscribe(attentionLink.update);
  // An agent's new version may have new models: its version and its list are asked for again, whoever updated it.
  await wait("core", () => agentVersions.onChanged((agent) => void store.agentUpdated(agent)));
  comfortStore.subscribe(attentionLink.update);
  edits.changed = attentionLink.update;
  await wait("core", () => tray.onOpen(attentionLink.open));
  // A link that opened the app waits until its places are here.
  await wait("core", () => links.onOpened(() => void store.links.take()));
  void store.links.take();
  await wait("core", () => tray.onHosting((result) => void attentionLink.hosting(result)));
  for (const event of ["focus", "blur"]) window.addEventListener(event, attentionLink.update);
  // A team joined on the web, or a project linked to one, shows once the person is back.
  window.addEventListener("focus", () => void store.refreshTeams());
  // And an invitation while they're here.
  setInterval(() => { if (document.visibilityState === "visible") void store.refreshTeams(); }, 3 * 60_000);
  document.addEventListener("visibilitychange", attentionLink.update);
  lookedAt = attentionLink.update;
  attentionLink.update();
  void tray.capabilities().then(({ notifications }) => store.notificationsAvailable(notifications), () => undefined);

  for (const event of ["focus", "keyup", "click", "wheel"]) window.addEventListener(event, () => activeLane(), { passive: true });
  window.addEventListener("focus", () => windows.used(""));
  window.setInterval(store.environment.tick, 10_000);
  // Archived copies whose days have passed are freed (their changes saved as a patch first): soon after launch, then hourly.
  void store.workspaces.loadSettings();
  window.setTimeout(() => void store.workspaces.sweep(), 60_000);
  window.setInterval(() => void store.workspaces.sweep(), 3_600_000);
}, draw, window);
