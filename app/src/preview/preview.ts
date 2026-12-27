// Development only: the app in a plain browser (`npm run dev -w app`, then http://127.0.0.1:1420/?preview=…), with
// Tauri's IPC mocked and a scripted engine, to look at screens without the Rust core. Loaded only when Vite serves the
// app outside Tauri (main.tsx); production builds drop this file.
//   ?preview=signin   the sign-in screen (&google=1 offers Continue with Google, &google=waiting waits for the
//                       browser, &google=failed shows Google's failure; &fail=invalidCredentials|offline|rateLimited
//                       refuses the password sign-in with Rust's own sentence; &create=1 opens Create account,
//                       &create=confirm|exists|short|signedin fills it and presses Create account: check your email,
//                       an account already there, a password under 8 characters, or signed in at once)
//   ?preview=firstrun the first minutes, used without an account (&account=1 signed in, with no team; &open=needsyou
//                       for Needs you with nothing waiting; &measure=1 times New request's first paint): no project
//                       folder yet, or &projects=1 one project and no requests; &agents=none for no agent CLI on this
//                       computer, &agents=old for a Claude Code too old to use; &section=account opens Settings › Account
//   &new=…            how the New project sheet's own answers go, on any scenario (preview/newProject.ts)
//   ?preview=threads  three threads: one asking, one working, one finished (the default; &ai=done|running|failed|empty|
//                     secret|older and &prefs=1 for an AI review in the working one's Changes, &file=1 for its first
//                     file's diff with findings on their lines, &layout=split side by side: preview/aiReview.ts,
//                     preview/panel.ts; &tab=terminal&terminals=…
//                     for the working one's terminals, preview/terminal.ts; &states=1 adds one that
//                     failed, one stopped and one finished without changes, so the tree shows every state's shape)
//   ?preview=plan     review a proposal (&briefs=long: each agent's part in several sentences)
//   ?preview=laneplan an agent's own plan waits (&plan=short|refused|stopping|blocked, &several=1, &plans=older: preview/lanePlan.ts)
//   ?preview=lanes    follow an approved plan (&many=1 for seven agents, &conflict=1 blocks the credit note,
//                     &tab=raw for the raw view (&raw=dropped|empty|unsupported|older|failed: preview/rawOutput.ts), &tab=terminal for a scripted terminal (&terminals=tabs|split|big|restored|
//                     ended|menu|command|quote: preview/terminal.ts), &turns=1 for a lane of three
//                     turns with checkpoints, &rewind=confirm|done to open or finish Rewind to here on turn 1,
//                     &notify=1 for the notifications the attention rule would send, with two more threads that finish;
//                     plan and lanes mix Claude Code, Gemini CLI and Codex, with listed agents the engine doesn't run,
//                     or &agents=claude for all four on Claude Code)
//   ?preview=environment  project trust, or &state=running|failed|stopped, &fallback=1 for a busy proxy port, and
//                       &window=open|picking|picked|full|… for the lane's preview window and design mode
//                       (preview/previewWindow.ts)
//   ?preview=review   review and publish a plan (&blocked=1 for GitHub sign-in, &blocked=install for a missing CLI, &blocked=remote for a project with no remote, &blocked=bitbucket for another host, &code=gitlab on GitLab,
//                     &code=bitbucket|azure where Publish pushes the branch;
//                     &ai=done|running|failed|empty|secret|older and &prefs=1 for an AI review: preview/aiReview.ts;
//                     &proof=pictures|stale|none|failed|unknown|unsupported|older for proof: preview/proof.ts;
//                     &walk=… for a walkthrough of the change (also with ?preview=race): preview/walkthrough.ts)
//                     &app=joining|checking|settling|fixing|ready|settled|asks|broken|offline|stopped for what becomes of the
//                     agents' work once they are done, &app=failed|left for one that failed, and going on without it
//                     (preview/finish.ts);
//                     &tools=1 shows a review with two hunks. &tools=stale refuses the confirmation.
//                     &revert=1|all|kept|old reverts files and hunks, and undoes it (preview/revert.ts).
//                     &comments=1: the person's own comments from the round before, on their lines (preview/review.ts).
//                     &diff=base compares the selected lane with main (&base=trunk or &base=none).
//                     &start=pull: the lanes started from the person's own pull request #412, so Publish offers its head
//                     branch (stacked) or its base; &start=branch: from origin's release/2026-12, the one branch offered;
//                     &bases=old with either: an engine without publishBaseRefV1 (no choice, no line).
//   ?preview=refused  without Vixentio's planner: Claude Code on this Mac says what it'll do, then its plan (&mode=auto starts it:
//                     its tasks go into the panel one by one; &one=1 one agent is enough; &renew=1 the first can't renew its sign-in;
//                     &hold=thinking|exploring|planning stops there, before its plan)
//   &ask=long|code    plan, lanes, refused: the request in many lines, or with a list, a code block and a link
//   ?preview=conversation  one conversation with several messages and what came of each (preview/conversation.ts:
//                     &messages=1…6, &hold=planning|working|checking, &alone=1, &many=1)
//   ?preview=team       three viewers and a pending suggestion (&offer=1 to take the wheel)
//   &long=1             a 40-character team name (work, cloud, cloudplan) and a 40-character bot name (localbots)
//   ?preview=work       the team's work, each team's month of Vix in its header (&work=none for none yet;
//                       &open=1 opens a request read-only,
//                       &open=review|input|draft|published|viewer|restricted|lost its other states: preview/teamRequest.ts;
//                       preview/glance.ts has the glance's own switches; &follow=1 a request followed and one muted: preview/teamServer.ts)
//   ?preview=bots       the teams' routines and team agents (&bots=empty|readonly|refused|paused, &select=agent; preview/bots.ts)
//   &chat=work|queue|mention|quote|meter   the chat's power features (preview/chatPower.ts)
//   &page=search&q=refund   Search sessions: &sessions=on|reading|failed|declined|none, &open=session|elsewhere,
//                       &continue=folder|gone, &scope=, &agent=, &when= (preview/sessionSearch.ts)
//   &runtime=options|limit|switched|signin|start   a lane's model and options, usage limits and sign-ins (preview/agentsRuntime.ts)
//   &limits=reported|allowed|near|reached|signins|older|failed   the agents' own usage-limit windows (preview/limits.ts)
//   &agentupdates=card|states|cant|current|off|offline   the agents' own newer versions (preview/agentUpdates.ts)
//   &models=older   an engine that can't ask an agent's CLI for its models (the menus' fixed list)
//   &issues=open|picked|linear|used|signedout|nogithub|none   New request › From an issue (preview/issues.ts)
//   ?preview=tasks&open=review|pull&from=github|gitlab|linear   the issue a request came from: &reply=write|unsure|offline|
//                       secret|posted|close|closed, with &pr=merged for a merged pull request (preview/issues.ts)
//   ?preview=usage      what agents did and what it cost (&engine=old|none, &signedout=1, &team=none; preview/usage.ts)
//   ?preview=tasks      pull requests and requests in a table (&tab=requests, &empty=1, &signedout=1, &measure=1; preview/pages.ts;
//                       &open=pull opens #128's page: &pr=long|empty|reader|ready|merged|…, &log=1, &ship=1|stopped|ready, &merge=ask; preview/pullRequest.ts)
//   ?preview=automations  bots on a schedule and routines (&tab=runs, &empty=1, &signedout=1, &measure=1; preview/pages.ts)
//   ?preview=cloud      a cloud lane running with its Vix cost, one question, and a project that refuses cloud starts
//                       (&terminal=offered|yours|watching|free|ended|asleep|publishing|refused|lost: its Terminal, preview/cloudTerminal.ts)
//   ?preview=cloudreview  a cloud result held for approval, in Review: &state=ready (default)|review|asked|board|
//                       notyours|publishing|published|text|failed (published, its pull request link shown as text, or
//                       GitHub refused it); &change=off|reader|none|expired|updating when the change can't be read
//                       &folder=1: its project's folder is here, so it can continue on this computer once published;
//                       &open=pull with &state=published: its pull request's page, where Keep it moving only watches
//                       (&pr=…, and &ship=1 turned on; preview/pullRequest.ts)
//                       &kept=1 before that, from the change the cloud kept (secret: some files look secret; failed:
//                       its commit can't be fetched), also with ?preview=work&open=review
//   ?preview=cloudplan  a cloud plan of three agents: two running, one queued, one question (&stage=approve)
//   ?preview=move       hosted lane with an optional teammate suggestion (&asked=1) or refusal (&refused=1)
//   ?preview=hosting    hosting on, one ask waiting, one hosted run (&view=settings|ask|run, &takeover=1, &backend=codex;
//                       &hostrun=running|review|question|done|unavailable|failed: working, at review (with the agent's final
//                       message), ended asking, accepted with guidance still waiting (&guidance=1), restored without its
//                       working copy, or a decision this Mac couldn't apply;
//                       &hostrun=share|shared|refused|continue|quit for hosted result actions and the review-only tray report.
//                       &nofolder=1: on, but no registered folder is a clone of a team project, so no team is reported)
//   &notes=1            what the person wrote about their computers, in any scenario; =unread: their others can't be read
//   ?preview=settings   Settings (&section=general|agents|accounts|connectors|slack|projects|hosting|profile|account|teams|about|licences; &update=ready|failed|unset for Updates;
//                       &login=on|off|approval|unavailable|fails for Launch at login; &q=words types them into the settings search;
//                       &awake=off|unavailable|approval|waiting|battery|on|problem|fails for Keep awake with the lid closed,
//                       whose "on" also shows the status bar's "Keeping awake")
//   &section=connectors  with &accounts=listed|none|six|all|older|unavailable|loading, &signedout=1, &apps=<words>, or &card=<app> (and
//                       &disconnect=ask) for an open card (localBots.ts)
//   ?preview=teamthread a team project's request on this computer (&compose=1 the composer, &refused=1|files the team refuses,
//                       &context=missing what it started without, &pass=running|done the memory pass after it)
//   ?preview=race       three agents raced on one request: Compare (&stage=compare|pick|picked|running|new; preview/race.ts)
//   ?preview=across     one change across two projects (&stage=running|review|partly|links|linked|new|choose|
//                       planNew|planning|plan|planFailed, &open=web,
//                       &view=thread; preview/across.ts)
//   ?preview=coordinator a coordinator and its lanes (&stage=running|limit|stopped|failed|new, &open=lane, &team=1 the team's;
//                       preview/coordinator.ts)
//   ?preview=restored   the window after a restart: a lane the restart stopped (Resume), one to review, one gone
//                       (&published=2 adds two published requests, folded behind the project's "n more")
//   &unknown=1          agents or firstrun: the engine also reports an agent the app's table doesn't know
//   &unasked=1          on any of them, the Never ask switch is on (the status bar says so; New request starts in it);
//                       &unasked=overrides also gives acme-api "Always ask" and Codex "Auto" (settings&section=agents|projects)
//   &fleet=1            anywhere: every agent of the engine's table with its level, and one the person added (fleet.ts)
//   &listed=1           agents, firstrun or settings&section=agents: the engine also lists the agents it doesn't run
//                       (found here, not installed, not offered); &others=1 unfolds them; &codex=missing: Codex isn't
//                       installed (settings&section=agents|accounts, usage&settings=accounts)
//   ?preview=agents     agent choice: the picker with Codex missing and Gemini CLI limited (&stage=plan for a plan's
//                       per-row agents, &stage=lanes for lanes on Claude Code, Codex and Gemini CLI)
//                       from this Mac (&remove=1 opens Remove request, &select=review|gone opens that request)
//   ?preview=realdata   the window with real-world data: eight projects, twelve requests in one with a 40-character
//                       name, a 140-character title on an 80-character branch, 300-character words, thirty tool rows
//                       and forty files (&select=failed|gone|ask, &review=1, &needs=25, &open=projects|new; preview/realData.ts)
//   ?preview=demo       the fullest window, from the other scenarios' fixtures (preview/demo.ts); the Vix Code Demo
//                       app opens it (demo/README.md), and a demo build opens it when no scenario is named; its
//                       acme folders sit in one project group, "Acme" (preview/projectGroups.ts: &groups=none for
//                       none, &groups=1 groups the two acme folders in any other scenario)
//   ?preview=markdown   one long agent message with every Markdown construct, and a question card in Markdown
//   ?preview=longstream one lane with a long history (&items=N, &live=1; preview/longStream.ts)
//   &goal=…             on any of them, a goal (preview/goals.ts)
//   &notes=1|viewer|failed  on a team request, notes to the team (preview/teamNotes.ts)
//   &teampages=…            on any of them with a team, its shared pages (preview/teamPages.ts)
//   &link=…, &worktrees=…, &ready=…  links to places, worktrees, the check before a start (preview/places.ts)
//   &learn=…            over ?preview=restored: Share this session, agents' results, lessons (preview/learn.ts)
//   &voice=…            on any of them with a message box, voice input (preview/voice.ts); absent: no microphone button
//   &everyday=…         on any of them, the small things people use every hour (preview/everyday.ts)
//   &palette=1          on any of them, opens the command palette (&q=… types a query)
//   &fold=open          on any of them, opens every project's folded requests ("n more" reads Show fewer)
//   &checklist=open|hidden|restored  opens, hides or restores Getting started after Hide.
//                       ?preview=review&bots=unread&checklist=restored shows the completed list.
//   &page=tasks|automations|needsyou  on any of them, opens that page of the sidebar (&bots=unread adds this computer's
//                       bots, one with news); &more=1 opens the sidebar's More menu;
//                       &sidebar=hidden hides the sidebar
//   &finished=1         threads: finish without changes
//   &loading=1          the page never answers: a pull or merge request (?preview=tasks&open=pull|merge), a project's list,
//                       a session, a bot's messages keep their grey shapes
//   &startup=slow|failed   hold or refuse the initial core read
//   &engine=died        on any of them, the engine dies 1.5 s in while the window stays: lanes stop, Restart engine offered
//   &platform=windows   on any of them, a Windows engine: hosting, Publish and Move to cloud withheld (src-tauri's
//                       features.rs), with Rust's refusals; e.g. ?preview=lanes, review or settings&section=hosting

import { plainSteps } from "./steps.ts";
import { addPreviewAgent, fleet, removePreviewAgent } from "./fleet.ts";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

import { CHECKLIST_KEY } from "../model/onboarding.ts";
import type { StartPoint } from "../model/startPoint.ts";
import type { Store } from "../store.ts";
import { laneView } from "../terminal/laneView.ts";
import { rightPanel } from "../ui/rightPanel.ts";
import { requestTree } from "../ui/selectors.ts";
import { botsPreview, seedBots } from "./bots.ts";
import { handleComfortIpc, seedComfort } from "./comfort.ts";
import { localBotsOld, localBotsSharing, NORTH_PROJECT, openPreviewCard, previewLocalBots, seedLocalBots } from "./localBots.ts";
import { previewPages, previewProfile, previewPullStatus, previewScheduled, seedPages } from "./pages.ts";
import { playConversation, talkApp, talkPlan, talkTurn } from "./conversation.ts";
import { finalPassPlays, finishRun, oneFailed } from "./finish.ts";
import { lanePlanCommand, seedLanePlan } from "./lanePlan.ts";
import { previewFolderTry } from "./folderTry.ts";
import { BASE_COMMANDS, previewBase, previewBaseMerge } from "./baseSync.ts";
import { previewMergeCommand } from "./mergeRequest.ts";
import { previewProjectPulls } from "./projectPulls.ts";
import { PREVIEW_HOST, PREVIEW_PULL, previewMerge, previewPullCommand, seedCloudPull } from "./pullRequest.ts";
import { LANE_CONFLICT_COMMANDS, previewJoins, previewLaneConflicts } from "./laneConflicts.ts";
import { previewUsage, previewUsageCalls, seedUsage } from "./usage.ts";
import { previewRevert, revertAll, revertScene, seedReverts, seedSecondTurn } from "./revert.ts";
import { reviewChanges as standardChanges, seedComments, toolChanges } from "./review.ts";
import { previewNotices } from "./notify.ts";
import { playRemote, previewRemote } from "./remote.ts";
import { playMachines, playProjectTerminals, playTerminalScenario, previewTerminal } from "./terminal.ts";
import { seedMarkdown } from "./markdown.ts";
import { seedLongStream } from "./longStream.ts";
import { playTurns, previewTurns } from "./turns.ts";
import { previewRestored, seedRestored } from "./restored.ts";
import { previewTeamChangesShare, previewTeamReview } from "./teamReview.ts";
import { previewTeamServer } from "./teamServer.ts";
import { previewLocalReview, previewWaiting } from "./localReview.ts";
import { previewRealData, seedRealData } from "./realData.ts";
import { seedSteer } from "./steer.ts";
import { previewSessions } from "./sessionSearch.ts";
import { previewChatPower, previewDiskSearch, seedChatPower } from "./chatPower.ts";
import { AGENT_OPTIONS, previewAgentsRuntime, seedAgentsRuntime } from "./agentsRuntime.ts";
import { previewAgentUpdates } from "./agentUpdates.ts";
import { previewLimits } from "./limits.ts";
import { previewRawOutput } from "./rawOutput.ts";
import { previewNewProject } from "./newProject.ts";
import { openIssuePreview, openReplyPreview, previewIssues } from "./issues.ts";
import { ACROSS_COMMANDS, previewAcross, seedAcross } from "./across.ts";
import { previewRace, RACE_COMMANDS, seedRace } from "./race.ts";
import { COORDINATOR_COMMANDS, previewCoordinator, seedCoordinator } from "./coordinator.ts";
import { previewAttachments, seedAttachments } from "./attachments.ts";
import { liveRow, previewLiveBackend, previewTeamLive, seedLive } from "./teamLive.ts";
import { seedPanel } from "./panel.ts";
import { previewFiles, seedFiles } from "./filesGit.ts";
import { previewLineAuthors } from "./lineAuthors.ts";
import { previewLaneControls, previewPauseList, seedLaneControls } from "./laneControls.ts";
import { previewAiReview, seedAiReview } from "./aiReview.ts";
import { previewProof } from "./proof.ts";
import { seedWalkthrough, walkedDiff } from "./walkthrough.ts";
import { previewWorkspaces, seedWorkspaces } from "./workspaces.ts";
import { previewWindowCommand, previewWindowPicture, seedPreviewWindow } from "./previewWindow.ts";
import { lanes as browserLanes, laneFor as browserLane, previewBrowserCommand, seedBrowser } from "./browser.ts";
import { playBrowserTabs, previewBrowserTabCommand } from "./browserTabs.ts";
import { playCloudTerminal, previewCloudTerminal } from "./cloudTerminal.ts";
import { previewComputers, seedComputers } from "./computers.ts";
import { openComputers, previewGlance, previewRunHost, seedNotes, SHARE_SIDE } from "./glance.ts";
import { previewMemoryFeature, previewRole, previewTeamMemory } from "./teamMemory.ts";
import { previewInvitations, previewTeamPeople, teamPeoplePreview } from "./teamPeople.ts";
import { openSlackResult, previewSlack, slackRowProject } from "./slack.ts";
import { applyCloudEnvPreview, cloudEnvPreviewRole, previewCloudEnv, triggersPreviewMode } from "./cloudEnv.ts";
import { previewTeamNotes } from "./teamNotes.ts";
import { ACME_TITLE, openedTeamRequest, previewTeamRequest, TEAM_WORK } from "./teamRequest.ts";
import { demoPlan, previewDemo, seedDemo } from "./demo.ts";
import { previewProjectGroups } from "./projectGroups.ts";
import { previewEveryday, seedEveryday } from "./everyday.ts";
import { previewVoice, seedVoice } from "./voice.ts";
import { previewPageCommand, previewTeamPages, scenePages } from "./teamPages.ts";
import { previewGoals, seedGoals } from "./goals.ts";
import { previewNight, previewVariables, seedNight } from "./night.ts";
import { previewPlaces, seedPlaces } from "./places.ts";
import { previewLearn, seedLearn } from "./learn.ts";

const NEVER_READ = new Set(["pull_request_page", "merge_request_page", "project_pulls", "session_read", "bots_messages"]);

const projects = [
  { id: "p-web", name: "acme-web", root: "/Users/ada/code/acme-web" },
  { id: "p-api", name: "acme-api", root: "/Users/ada/code/acme-api" },
];

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const work = TEAM_WORK;

const chartDiff = `--- a/src/charts/RevenueChart.tsx
+++ b/src/charts/RevenueChart.tsx
@@ -1,14 +1,16 @@
 import { useMemo } from "react"
+import { useChartTokens } from "@/theme/tokens"

 export function RevenueChart({ series }: { series: Point[] }) {
-  const stroke = "#1F5FD6"
-  const muted = "#A6B0C5"
+  const tokens = useChartTokens()
+  const stroke = tokens.primary
+  const muted = tokens.muted
   const points = useMemo(() => smooth(series), [series])
   return (
     <Chart>
-      <Line color={stroke} width={2} />
-      <Area color={muted} opacity={0.2} />
+      <Line color={stroke} width={tokens.lineWidth} />
+      <Area color={muted} opacity={tokens.areaOpacity} />
       <Legend />
     </Chart>
   )
`;

const files = [
  { path: "src/charts/RevenueChart.tsx", change: "modified", added: 7, removed: 4 },
  { path: "src/theme/tokens.ts", change: "modified", added: 9, removed: 0 },
  { path: "src/charts/RevenueChart.test.tsx", change: "created", added: 24, removed: 0 },
];

type Step = [number, string, Record<string, unknown>];

/** A scripted engine run: each step after its delay, as `engine://notification`. */
/** The agent each started lane asked for, so its task updates carry it as the engine's do (protocol 1.9). */
const agentOf = new Map<string, string>();

function play(thread: string, steps: Step[]) {
  for (const [delay, method, params] of steps) {
    const agent = method === "thread.task" && agentOf.get(thread);
    setTimeout(() => void emit("engine://notification", { method, params: { thread, ...params, ...(agent ? { agent } : {}) } }), delay);
  }
}

const task = (status: string, extra: Record<string, unknown> = {}) => ({ task: "k", title: null, state: "executing", status, isDraft: false, files: 0, added: 0, removed: 0, ...extra });

/** What `agents.list` answers in the preview: Claude Code ready, Gemini CLI reads and edits only, Codex installed or not. */
/** `&others=1`: unfolds the agents a list folds below the ones Vix Code runs. */
function unfoldOtherAgents() {
  if (new URLSearchParams(location.search).get("others") !== "1") return;
  setTimeout(() => document.querySelectorAll<HTMLDetailsElement>("details:has(> summary)").forEach((details) => {
    if (details.querySelector(":scope > summary")?.textContent?.startsWith("Show all")) details.open = true;
  }), 400);
}

function previewAgents(codexMissing: boolean) {
  return {
    agents: [
      { kind: "claudeCode", name: "Claude Code", installed: true, version: "2.1.300", supported: true, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: true },
      codexMissing
        ? { kind: "codex", name: "Codex", installed: false, version: null, supported: false, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: false }
        : { kind: "codex", name: "Codex", installed: true, version: "0.164.0", supported: true, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: false },
      { kind: "gemini", name: "Gemini CLI", installed: true, version: "0.65.0", supported: true, minimumVersion: null, commands: false, vixentioTools: false, claudeModels: false },
      { kind: "opencode", name: "OpenCode", adapter: "acp", status: "runs", installed: true, version: new URLSearchParams(location.search).get("opencode") === "2" ? "2.6.7" : "1.19.5", supported: true, minimumVersion: null, commands: true,
        vixentioTools: false, claudeModels: false, capabilities: { edit: true, shell: true, publish: false, vixentioTools: false }, models: [],
        note: "Publishes through Vix Code, not the agent." },
    ].map((agent) => ({ ...agent, ...AGENT_OPTIONS[agent.kind] })),
  };
}

/** What `agents.models` answers in the preview: Claude Code's and Codex's lists as their CLIs gave them on 2026-12-22,
 *  shortened; the others have none of their own. */
function previewModels(agent: string) {
  const all = ["low", "medium", "high", "xhigh", "max"];
  const models = agent === "claudeCode" ? [
    { id: "claude-opus-5-6", name: "Opus 5.6", efforts: all }, { id: "claude-fable-5-2", name: "Fable 5.2", efforts: all },
    { id: "claude-sonnet-5-6", name: "Sonnet 5.6", efforts: all }, { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: all },
    { id: "claude-opus-5-5", name: "Opus 5.5", older: true, efforts: all }, { id: "claude-sonnet-5-5", name: "Sonnet 5.5", older: true, efforts: all },
    { id: "claude-fable-5-1", name: "Fable 5.1", older: true, efforts: all },
    { id: "claude-opus-4-6", name: "Opus 4.6", older: true, efforts: ["low", "medium", "high", "max"] },
  ] : agent === "codex" ? [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }, { id: "gpt-6.2-sol", name: "GPT-6.2-Sol" }]
    : agent === "opencode" && new URLSearchParams(location.search).get("opencode") === "2" ? ["deepseek/deepseek-flash", "deepseek/deepseek-v4-pro", "opencode/zen-coder-free", "opencode/zen-mini-free", "anthropic/claude-opus-5-5", "anthropic/claude-opus-5-5-20270801", "anthropic/claude-opus-5-6",
      "anthropic/claude-sonnet-5-5", "anthropic/claude-sonnet-5-6", "anthropic/claude-haiku-5-5", "openai/gpt-6.3-astra", "openai/gpt-6.2-sol", "github-copilot/claude-sonnet-5-6", "openrouter/deepseek/deepseek-flash-latest"].map((id, index) => ({ id, name: id, ...(index === 0 && { isDefault: true }) })) : [];
  return { agent, profile: "default", state: models.length ? "reported" : "notReported", models };
}

/** `&unknown=1`: an agent the app's table doesn't know, as a registry engine reports it (its own id, name and
 *  capabilities), to check it flows through with the neutral mark. */
const unknownAgent = {
  kind: "exampleAgent", adapter: "acp", name: "Example Agent", installed: true, version: "0.3.1", supported: true, minimumVersion: null,
  capabilities: { edit: true, shell: true, publish: false, vixentioTools: false }, models: [{ id: "example-large", name: "Example Large" }],
};

/** `&listed=1`: the agents a registry engine lists but doesn't run, as it answers on a computer with OpenCode, Aider and
 *  Cursor's CLI installed (the engine's own notes and install lines). Never selectable. */
const notRun = (kind: string, name: string, status: string, note: string, extra: Record<string, unknown> = {}) => ({
  kind, name, installed: status === "found", version: null, supported: false, minimumVersion: null, commands: false, vixentioTools: false,
  claudeModels: false, adapter: null, capabilities: { edit: false, shell: false, publish: false, vixentioTools: false }, models: [], note, status,
  install: null, ...extra,
});
const needs = "Vix Code needs an adapter for it that asks before every tool call.";
const site = " Install it from its own site.";
const listedAgents = [
  notRun("opencode", "OpenCode", "found", "Vixentio runs it only on cloud hosts so far: its guarded setup isn't measured on a computer yet.", { version: "1.20.0" }),
  notRun("aider", "Aider", "found", needs, { version: "0.86.1" }),
  notRun("hermes", "Hermes", "notInstalled", "Vixentio runs it only on cloud hosts, inside their sandbox." + site),
  notRun("qwenCode", "Qwen Code", "notInstalled", needs, { install: "npm install -g @qwen-code/qwen-code" }),
  notRun("goose", "Goose", "notInstalled", needs + site),
  notRun("amp", "Amp", "notInstalled", needs, { install: "npm install -g @sourcegraph/amp" }),
  notRun("copilot", "Copilot CLI", "notInstalled", needs, { install: "npm install -g @github/copilot" }),
  notRun("kiro", "Kiro CLI", "notInstalled", needs + site),
  notRun("crush", "Crush", "notInstalled", needs, { install: "brew install charmbracelet/tap/crush" }),
  notRun("cursor", "Cursor CLI", "notOffered", "Not offered: its sign-in would have to be inside the agent's sandbox, its model traffic can't go through a proxy Vixentio runs, and it reports no usage.", { installed: true }),
  notRun("deepseek", "DeepSeek", "notOffered", "A model, not an agent: it would run through an agent that speaks ACP or an OpenAI-compatible endpoint. Not offered yet."),
];

/** The first run's agents: none installed, or Claude Code too old (Codex and Gemini CLI missing). */
function firstRunAgents(word: string | null) {
  const missing = (kind: string, name: string) => ({ kind, name, installed: false, version: null, supported: false, minimumVersion: null, commands: true, vixentioTools: kind !== "gemini", claudeModels: false });
  if (word === "none") return { agents: [missing("claudeCode", "Claude Code"), missing("codex", "Codex"), missing("gemini", "Gemini CLI")] };
  if (word === "old") {
    return { agents: [
      { kind: "claudeCode", name: "Claude Code", installed: true, version: "1.0.12", supported: false, minimumVersion: "2.0.0", commands: true, vixentioTools: true, claudeModels: true },
      missing("codex", "Codex"), missing("gemini", "Gemini CLI"),
    ] };
  }
  return previewAgents(false);
}

/** `&briefs=long`: close to the 300 characters a planner may write. */
const longBriefs = (plan: typeof refunds) => ({ ...plan, agents: plan.agents.map((agent) => ({ ...agent, brief: `${agent.brief} Read how a full refund works today before changing it, and keep every call it makes. Amounts are in cents, rounded once at the end. An order already refunded in part offers what is left.` })) });
const refunds = {
  status: "planned",
  title: "Partial refunds for EU orders",
  summary: "I’ll start the API, dialog and VAT tests together. The credit note waits for the API.",
  agents: [
    { name: "Refund API", responsibility: "implement", brief: "Calculate the refundable amount and VAT for each item.",
      areas: ["Refund endpoint", "Tax calculation"], depends_on: [] },
    { name: "Refund dialog", responsibility: "implement", brief: "Let support choose items or enter a partial amount.",
      areas: ["Order details", "Refund form"], depends_on: [] },
    { name: "VAT tests", responsibility: "test", brief: "Cover rounding and full refunds across EU countries.",
      areas: ["Tax fixtures", "Refund tests"], depends_on: [] },
    { name: "Credit note", responsibility: "investigate", brief: "Check which totals the email template needs.",
      areas: ["Credit note email"], depends_on: ["Refund API"] },
  ],
};

// `&shared=1` (plan, lanes, review): two agents on one task, the others on their own.
if (new URLSearchParams(globalThis.location?.search ?? "").get("shared") === "1") {
  const tasks = ["Refund part of an EU order", "Refund part of an EU order", "Cover rounding with tests", "Check the credit note’s totals"];
  refunds.agents.forEach((agent, index) => Object.assign(agent, { task: tasks[index] }));
}

// `&many=1` (plan, lanes): seven agents, the most a local plan with writers holds (PLAN_LIMITS), one named in 40
// characters, the planner's longest: for the conversation's rows and the agent on the right.
if (new URLSearchParams(globalThis.location?.search ?? "").get("many") === "1") {
  refunds.agents.push(
    { name: "Signed archive manifest and its verifier", responsibility: "implement",
      brief: "Write one signed manifest per quarter and a command that verifies it.", areas: ["Archive manifest"], depends_on: [] },
    { name: "Ledger sync", responsibility: "implement", brief: "Post partial refunds to the ledger.", areas: ["Ledger"], depends_on: [] },
    { name: "Refund audit log", responsibility: "investigate", brief: "Find where refunds should be recorded.", areas: ["Audit"], depends_on: [] },
  );
}

const runs = [
  {
    intro: "I’ll extend the existing refund endpoint and keep the full refund path unchanged.",
    reads: ["src/server/refunds/routes.ts", "src/server/vat/VatTable.ts"],
    detail: "The tax table already handles reverse charge. I’ll use the shipping country for each line item.",
    path: "src/server/refunds/partial.ts",
    line: "const tax = VatTable.forCountry(order.shippingCountry)",
  },
  {
    intro: "I’ll check how support starts a full refund from the order page.",
    reads: ["src/orders/OrderDetails.tsx", "src/orders/RefundDialog.tsx"],
    detail: "The dialog already lists the items. I’ll add a quantity field and show the new total before confirmation.",
    path: "src/orders/RefundDialog.tsx",
    line: "const total = sumRefunds(selectedItems)",
  },
  {
    intro: "I’ll check the VAT fixtures against the current EU rates before adding the rounding cases.",
    reads: ["tests/refunds.test.ts", "tests/fixtures/vat.ts"],
    detail: "The local fixture is missing two reduced rates. I’ll refresh it from the tax service.",
    path: "", line: "",
  },
];

function playLane(thread: string, run: typeof runs[number]) {
  const at = Date.now();
  const steps: Step[] = [
    [0, "thread.task", task("applying")],
    [10, "thread.activity", { kind: "narration", text: run.intro, at }],
  ];
  run.reads.forEach((path, i) => {
    steps.push([20 + i * 10, "thread.activity", { kind: "tool", id: path, text: "Read " + path, at }],
      [25 + i * 10, "thread.activity", { kind: "toolFinished", id: path, succeeded: true, at: at + (i ? 200 : 300), durationMs: i ? 200 : 300 }]);
  });
  steps.push([40, "thread.activity", { kind: "narration", text: run.detail, at: at + 300 }]);
  if (run.path) {
    steps.push(
      [50, "thread.activity", { kind: "tool", id: "edit", text: "Edit " + run.path, at: at + 300 }],
      [54, "thread.activity", { kind: "toolFinished", id: "edit", succeeded: true, durationMs: 1100, at: at + 1400 }],
      // Gemini CLI reads and edits only: it never runs a command, so its lane goes on to its next edit instead.
      agentOf.get(thread) === "gemini"
        ? [56, "thread.activity", { kind: "tool", id: "edit-2", text: "Edit " + run.path.replace(/\.tsx$/, ".css"), at: at + 1400 }]
        : [56, "thread.activity", { kind: "tool", id: "check", text: "Run pnpm typecheck", at: at + 1400 }],
      [60, "thread.task", task("applying", { files: 1, added: 1 })],
    );
  } else {
    steps.push(
      [50, "thread.activity", { kind: "tool", id: "rates", text: "Run pnpm refresh-vat" }],
      [60, "thread.question", { question: thread, summary: "Allow `pnpm refresh-vat` to update the tax fixtures?", reason: "This command connects to the tax service." }],
      [70, "thread.task", task("applying", { attention: "permission", state: "awaitingPermission" })],
    );
  }
  play(thread, steps);
}

const SHARE_ACME = "11111111-1111-4111-8111-111111111111";
const PROJ_WEB = "22222222-2222-4222-8222-222222222222";
const PROJ_API = "33333333-3333-4333-8333-333333333333";
const PROJ_DOCS = "44444444-4444-4444-8444-444444444444";
const CLOUD_RUN_ID = "55555555-5555-4555-8555-555555555555";
const CLOUD_QUESTION_ID = "66666666-6666-4666-8666-666666666666";
const CLOUD_STEER_ID = "77777777-7777-4777-8777-777777777777";
const CLOUD_PLAN_PROPOSAL = {
  status: "planned",
  title: "Webhook retry backoff",
  summary: "I’ll run the webhook dispatcher update and retry test suite in parallel in the cloud. Integrate combines both changes once they finish.",
  agents: [
    {
      name: "Webhook API",
      responsibility: "implement",
      brief: "Switch webhook delivery retries to capped exponential backoff with jitter and preserve existing headers.",
      areas: ["Webhook dispatcher", "Retry schedule"],
      depends_on: [],
    },
    {
      name: "Retry tests",
      responsibility: "test",
      brief: "Add unit and integration tests covering backoff ceilings, jitter bounds and idempotency keys.",
      areas: ["Webhook tests", "Test fixtures"],
      depends_on: [],
    },
  ],
};

/** `&ask=`: requests too long to show whole. */
const LONG_ASKS: Record<string, string> = {
  long: `Extend Resolve with a complete SLA management and notification system.

Policies: each one sets a response and a resolution time per priority, for the hours a team works. An admin adds, edits and switches them off in Settings.

Tickets: show the deadline that comes next on each ticket, in the inbox, on the board and in the ticket itself. Say how long is left, and mark the ones that are late.

Filters: due today, due this week, late.

Notifications: tell the person a ticket belongs to an hour before its deadline, and its team's lead once it is late. Everyone can turn theirs off.

Dashboard: how many deadlines were met this week, and which team is behind.

Analytics: met and missed deadlines over time, by team, priority and customer.

Keep everything that works today working, and add tests for the hours a team works across a weekend and a change to summer time.`,
  code: `Read the policy from a file like this one, and refuse one that doesn't fit it:

\`\`\`json
{
  "priority": "high",
  "respondWithin": "1h",
  "resolveWithin": "8h",
  "hours": { "from": "09:00", "to": "17:30", "days": [1, 2, 3, 4, 5] }
}
\`\`\`

- \`respondWithin\` is required.
- \`hours\` falls back to the team's.
- An unknown key is an error that names it.

The format is described at https://example.test/docs/sla-policy, and the parser belongs next to the other settings.`,
};

/** Claude Code on this Mac working out a plan: it says what it’s going to do as it writes it (`plan.hereActivity`), then answers. */
async function thinkAloud(plan: string, planned: unknown, hold: string | null) {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const say = (params: Record<string, unknown>) => void emit("engine://notification", { method: "plan.hereActivity", params: { plan, at: Date.now(), ...params } });
  const write = async (text: string) => {
    const words = text.split(" ");
    for (let index = 1; index <= words.length; index += 2) { say({ kind: "writing", text: words.slice(0, index).join(" ") }); await wait(45); }
    say({ kind: "message", text });
  };
  await wait(1_400);
  if (hold === "exploring") say({ kind: "progress", reads: 2 });
  if (hold === "planning") await write("Let me look at how refunds are made today first.");
  if (hold) return new Promise(() => undefined);
  if (!planned) {
    await write("I’ll add partial refunds where full ones are made today, so the amount, its VAT and the email stay in step, and cover it with tests.");
    return { succeeded: true, proposal: { status: "one_agent", summary: "One agent can handle this request.", agents: [] }, costUSD: 0.01 };
  }
  await write("Let me look at how refunds are made today first.");
  say({ kind: "progress", reads: 2 });
  await wait(900);
  await write("I’ll start with the refund itself on the server. Then the dialog for support and the VAT sums get built on top of it side by side, and the email follows once the amounts are final.");
  await wait(500);
  return { succeeded: true, proposal: planned, costUSD: 0.01 };
}

/** Team threads: Rust matched acme-web's folder to the team's acme-web (set by `installPreview`). */
let matchLocalFolder = false;
/** Team memory and Settings › Team setup (teamMemory.ts): Ada's role is the scenario's `&as=`. */
let teamSetupScenario = false;

const teamProjectsList = [
  { share: SHARE_ACME, project: PROJ_WEB, name: "acme-web", teamTitle: ACME_TITLE, role: "editor", owner: "u0", ownerName: "Ada" },
  { share: SHARE_ACME, project: PROJ_API, name: "acme-api", teamTitle: ACME_TITLE, role: "editor", owner: "u0", ownerName: "Ada" },
  { share: SHARE_ACME, project: PROJ_DOCS, name: "acme-docs", teamTitle: ACME_TITLE, role: "editor", owner: "u0", ownerName: "Ada" },
];

const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const HOST_DEVICE = "99999999-9999-4999-8999-000000000001";
const HOST_ASK_ID = "99999999-9999-4999-8999-000000000010";
const HOST_TASK_ID = "99999999-9999-4999-8999-000000000020";
const HOST_WORK_ASK = "99999999-9999-4999-8999-000000000030";
const MAC_RUN = "99999999-9999-4999-8999-000000000032";
const HOST_WORK_RUN = "99999999-9999-4999-8999-000000000031";
// `?preview=hosting&guidance=1`: a teammate's guidance waiting for this Mac's person as the hosted request's driver, and
// one already applied; `&hostrun=running` keeps the hosted run working; `&reviews=1` adds a second run that finished.
const HOST_GUIDANCE_ID = "99999999-9999-4999-8999-000000000040";
const HOST_GUIDANCE_DONE = "99999999-9999-4999-8999-000000000041";
const HOST_TASK_REVIEW = "99999999-9999-4999-8999-000000000021";
const HOST_WORK_REVIEW = "99999999-9999-4999-8999-000000000033";
const teammates = [
  { user: ada, name: "Ada Park", role: "owner" },
  { user: jun, name: "Jun Ortiz", role: "editor" },
  { user: mira, name: "Mira Patel", role: "editor" },
  { user: maya, name: "Maya Singh", role: "commenter" },
];

// A cloud run that holds its result, as `?preview=cloudreview&state=…` asks (the run's `publish` projection).
const NO_REVIEW = { required: false, reason: "no_review" };
function heldRun(state: string): Record<string, unknown> {
  const publish = (fields: Record<string, unknown>) =>
    ({ requested: false, started: false, canRequest: true, canWithdraw: false, review: NO_REVIEW, ...fields });
  const waiting = { state: "running", step: "awaiting_approval", counts: { filesChanged: 2 } };
  switch (state) {
    case "review": return { ...waiting, publish: publish({ review: { required: true, reason: null } }) };
    case "asked": return { ...waiting, publish: publish({ requested: true, canRequest: false, canWithdraw: true, review: { required: true, reason: null } }) };
    case "board": return { ...waiting, publish: publish({ review: { required: true, reason: "review_board_needed" } }) };
    case "notyours": return { ...waiting, publish: publish({ canRequest: false }) };
    case "publishing": return { ...waiting, publish: publish({ requested: true, started: true, canRequest: false }) };
    case "published": case "text": case "failed":
      return { state: "finished", result: "accepted", step: null, counts: { filesChanged: 2 },
        publish: publish({ requested: true, started: true, canRequest: false }) };
    default: return { ...waiting, publish: publish({}) };
  }
}

function createCloudMock(team: boolean, hosting = false) {
  const reviewState = new URLSearchParams(location.search).get("preview") === "cloudreview"
    ? new URLSearchParams(location.search).get("state") ?? "ready" : null;
  const changeState = new URLSearchParams(location.search).get("change");
  const published = new Set<string>();
  const invited = team && new URLSearchParams(location.search).has("offer");
  let driver = invited ? jun : ada;
  let pending = invited;
  let offeredWork: string | undefined;
  let hostSharing: { limited: boolean; people: string[] } = { limited: false, people: [] };
  const authority = () => team ? {
    driver, driverName: driver === ada ? "Ada" : "Jun", canPropose: true, canDecide: driver === ada,
  } : { canPropose: true, canDecide: true };
  const protocol = { current: 1, minimum: 1 };
  const works = new Map<string, { id: string; share: string; project: string; title: string; brief: string; state: string; revision: number }>();
  const runsByWork = new Map<string, Record<string, unknown>[]>();
  const runsById = new Map<string, Record<string, unknown>>();
  const runFeeds = new Map<string, { events: Record<string, unknown>[]; trace: Record<string, unknown>[] }>();
  const planAgentsByWork = new Map<string, {
    id: string;
    name: string;
    responsibility: string;
    writes: boolean;
    integration: boolean;
    dependencies: string[];
    backend: string;
  }[]>();
  const planningByWork = new Map<string, { run: string; holdMilli: number }>();
  const questionsByWork = new Map<string, Record<string, unknown>[]>();
  const instructionsByWork = new Map<string, Record<string, unknown>[]>();
  let nextRunSeq = 1;
  let nextAgentSeq = 1;
  let nextQuestionSeq = 1;

  const makeRun = (work: string, model: string, capMilli: number, first: boolean) => {
    const id = first ? CLOUD_RUN_ID : `55555555-5555-4555-8555-${String(++nextRunSeq).padStart(12, "0")}`;
    const run: Record<string, unknown> = {
      id,
      work,
      agent: null,
      hostKind: "cloud",
      runner: null,
      backend: "claude-code",
      permissionMode: "auto",
      state: first ? "waiting_permission" : "running",
      step: "editing",
      revision: 2,
      model,
      capMilli,
      costMilli: first ? 38_400 : 12_100,
      counts: { filesChanged: first ? 2 : 0 },
      result: null,
      resultSummary: null,
    };
    if (first && reviewState) Object.assign(run, heldRun(reviewState));
    runsById.set(id, run);
    runsByWork.set(work, [...(runsByWork.get(work) ?? []), run]);
    if (first && reviewState) return run;
    if (first) {
      questionsByWork.set(work, [{
        id: CLOUD_QUESTION_ID,
        run: id,
        kind: "permission",
        status: "open",
        canAnswer: true,
        answers: ["allow_once", "allow_always", "deny"],
        card: {
          summary: "Allow `pnpm test --run webhooks` in the cloud sandbox?",
          reason: "This command runs the integration test suite against the sandbox fixture server.",
          alwaysAllow: true,
        },
      }]);
      instructionsByWork.set(work, [{
        id: CLOUD_STEER_ID,
        seq: 1,
        revision: 1,
        kind: "guidance",
        status: "accepted",
        body: "Keep the existing retry header names so older webhook consumers keep working.",
        authorName: "Maya",
        agent: null,
        run: id,
      }]);
    }
    return run;
  };

  // ?preview=hosting&view=run&hostrun=review|question|guidance reproduces a run after the lease ends.
  const hostedState = new URLSearchParams(location.search).get("hostrun");
  const question = hostedState === "question";
  if (hosting) {
    const mac = { id: MAC_RUN, work: HOST_WORK_RUN, hostKind: "mac", isHost: true, agent: null,
      state: hostedState === "running" ? "running" : "finished",
      result: hostedState === "running" ? null : question ? "no_changes" : hostedState === "done" ? "accepted" : "ready_for_review" };
    runsByWork.set(HOST_WORK_RUN, [mac]);
    runsById.set(MAC_RUN, mac);
    // Accepted, or answered and not applied: the result question isn't open any more.
    const answered = hostedState === "done" || hostedState === "failed";
    if (!question) questionsByWork.set(HOST_WORK_RUN, [{ id: "99999999-9999-4999-8999-000000000050", work: HOST_WORK_RUN, run: MAC_RUN,
      kind: "result", status: answered ? "answered" : "open", canAnswer: !answered, answers: ["accept", "refine", "revert"],
      card: { filesChanged: 2, checks: "none" } }]);
    runFeeds.set(MAC_RUN, {
      events: question ? [] : [{ seq: 1, type: "plan", payload: { summary: "Cap webhook retries and add jitter to the delay.", steps: [] } }],
      trace: question ? [{ seq: 1, name: "Read", status: "ok" }] : [
        { seq: 1, name: "Read", status: "ok" }, { seq: 2, name: "Edit", status: "ok" }, { seq: 3, name: "Edit", status: "ok" },
      ],
    });
  }
  if (hosting && (hostedState === "guidance" || new URLSearchParams(location.search).has("guidance"))) {
    instructionsByWork.set(HOST_WORK_RUN, [
      { id: HOST_GUIDANCE_DONE, seq: 1, revision: 2, kind: "guidance", status: "applied", body: "Start the backoff at 2 seconds.",
        author: jun, authorName: "Jun Ortiz", agent: null, run: MAC_RUN },
      { id: HOST_GUIDANCE_ID, seq: 2, revision: 1, kind: "guidance", status: "received",
        body: "Keep the retry count at 5 and only change the delay. Log each retry at debug level.",
        author: jun, authorName: "Jun Ortiz", agent: null, run: hostedState === "guidance" ? MAC_RUN : null },
    ]);
  }
  if (hosting && hostedState === "continue") {
    instructionsByWork.set(HOST_WORK_RUN, [{
      id: HOST_GUIDANCE_ID, work: HOST_WORK_RUN, seq: 1, revision: 2, kind: "guidance", status: "queued",
      body: "Add a test for the retry limit.", decidedAt: new Date().toISOString(),
      author: jun, authorName: "Jun Ortiz", agent: null, run: null,
    }]);
  }
  if (hosting && new URLSearchParams(location.search).has("asked")) {
    instructionsByWork.set(HOST_WORK_RUN, [{
      id: HOST_ASK_ID, seq: 1, revision: 1, kind: "guidance", status: "received",
      body: "Move to cloud", author: jun, authorName: "Jun Ortiz", agent: null, run: MAC_RUN,
    }]);
  }
  return (body: Record<string, unknown>) => {
    const action = String(body.action ?? "");
    if (/^page[A-Z]/.test(action)) return previewTeamPages(action, body, SHARE_ACME, PROJ_WEB);
    const noted = previewTeamNotes(action, body);
    if (noted !== undefined) return noted;
    const kept = previewTeamServer(action, body);
    if (kept !== undefined) return kept;
    const reviewed = previewTeamReview(action, body);
    if (reviewed !== undefined) return reviewed;
    const opened = previewTeamRequest(action, body);
    if (opened !== undefined) return opened;
    const computers = previewComputers(action, body);
    if (computers !== undefined) return computers;
    const glance = previewGlance(action, body);
    if (glance !== undefined) return glance;
    const memory = previewTeamMemory(action, body);
    if (memory !== undefined) return memory;
    switch (action) {
      case "previewPlanAgents":
        return (planAgentsByWork.get(String(body.work ?? "").toLowerCase()) ?? []).map((agent) => agent.id);
      case "previewMove":
        return { run: makeRun(HOST_WORK_RUN, "claude-sonnet-5-5", Number(body.capMilli), false).id };
      case "teamMembers":
        return { members: team || hosting || teamSetupScenario ? teammates : [] };
      case "hostSharingRead":
        return {
          hostSharing: {
            share: String(body.share ?? SHARE_ACME),
            limited: hostSharing.limited,
            people: hostSharing.people.map((user) => {
              const member = teammates.find((m) => m.user === user);
              return { user, name: member?.name ?? user, role: member?.role ?? "editor" };
            }),
            notSharedBy: [],
          },
          protocol,
        };
      case "hostSharingSet": {
        const limited = body.limited === true;
        const people = limited && Array.isArray(body.people) ? body.people.map(String) : [];
        hostSharing = { limited, people };
        return {
          hostSharing: {
            share: String(body.share ?? SHARE_ACME),
            limited,
            people: people.map((user) => {
              const member = teammates.find((m) => m.user === user);
              return { user, name: member?.name ?? user, role: member?.role ?? "editor" };
            }),
            notSharedBy: [],
          },
          protocol,
        };
      }
      case "handoffAnswer":
      case "handoffPropose":
      case "handoffSnapshot": {
        if (action === "handoffSnapshot" && pending) offeredWork ??= String(body.work);
        const currentWork = String(body.work ?? offeredWork);
        if (action === "handoffAnswer") {
          pending = false;
          if (body.accept) driver = ada;
        } else if (action === "handoffPropose") {
          // The other viewer accepts in this scripted session.
          driver = jun;
        }
        return { handoffs: {
          work: currentWork,
          ...(new URLSearchParams(location.search).get("open") === "1" ? previewRunHost() : {}),
          ...(team ? authority() : {}), canTransferDriver: team && driver === ada,
          transfers: team && driver === ada ? [{ from: jun, to: ada }] : [],
          handoffs: pending && currentWork === offeredWork ? [{ id: CLOUD_QUESTION_ID, work: currentWork, recipient: ada,
            revision: 1, kind: "driver", status: "proposed" }] : [],
        } };
      }
      case "workList":
        // `&work=none`: the teams have no work yet.
        if (new URLSearchParams(globalThis.location?.search ?? "").get("work") === "none" ||
          new URLSearchParams(globalThis.location?.search ?? "").get("empty") === "1") return { work: [], protocol };
        return { work: [...(new URLSearchParams(location.search).get("folder") === "1" ? works.values() : []), ...work.map((item, i) => ({
          ...item, share: item.teamTitle === ACME_TITLE ? SHARE_ACME : SHARE_SIDE,
          // The hosted run's request keeps its id: this Mac's hosted run names it (`&open=hosted`).
          id: item.id === HOST_WORK_RUN ? item.id : `dddd0000-aaaa-4aaa-8aaa-00000000000${i}`, ...slackRowProject(), ...liveRow(i),
        }))], protocol };
      case "teamProjects":
        if (new URLSearchParams(location.search).get("preview") === "firstrun" && new URLSearchParams(location.search).get("team") !== "owner") {
          return { projects: [] };
        }
        return { projects: [...teamProjectsList, ...(["localbots", "demo"].includes(new URLSearchParams(location.search).get("preview") ?? "") ? [NORTH_PROJECT] : [])]
          .map(p => matchLocalFolder && p.project === PROJ_WEB ? { ...p, localProjectIds: ["p-web"] } : p)
          // &missing=1: one with no folder here, and one of the person's own whose repository moved.
          .map(p => !new URLSearchParams(location.search).has("missing") || p.project === PROJ_WEB ? p : p.project === PROJ_API ? { ...p, localProjectIds: [] }
            : { ...p, role: "owner", localProjectIds: [], moved: { id: PROJ_WEB, repository: "github.com/acme-inc/acme-docs" } })
          .map(p => {
            const envRole = cloudEnvPreviewRole();
            if (envRole) return { ...p, role: envRole };
            return teamSetupScenario ? { ...p, role: previewRole() } : new URLSearchParams(location.search).get("team") === "owner" ? { ...p, role: "owner" } : p;
          }) };
      case "cloudProjectRead": {
        const project = String(body.project ?? "").toLowerCase();
        const share = String(body.share ?? "").toLowerCase();
        const enabled = project !== PROJ_DOCS;
        return {
          project: {
            id: project,
            share,
            projectID: project,
            name: teamProjectsList.find((p) => p.project === project)?.name ?? "project",
            enabled,
            available: true,
            setupRequired: true,
            region: "iad1",
            repository: project === PROJ_API ? "acme/acme-api" : project === PROJ_DOCS ? "acme/acme-docs" : "acme/acme-web",
            repositoryConnected: true,
            modelAccess: "credits",
            modelKey: null,
            modelKeys: [],
            models: {
              anthropic: { models: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1"] },
              openai: { models: ["gpt-6.3-astra"] },
              google: { models: ["gemini-4-neon"] },
            },
            defaultCapMilli: 200_000,
            minCapMilli: 200_000,
            maxCapMilli: 5_000_000,
            availableMilli: 1_250_000,
            settings: { agent: "claude-code", permissionMode: "auto" },
          },
          protocol,
        };
      }
      case "workCreate": {
        const id = String(body.work ?? "").toLowerCase();
        const record = {
          id,
          share: String(body.share ?? "").toLowerCase(),
          project: String(body.project ?? "").toLowerCase(),
          title: String(body.title ?? ""),
          brief: String(body.brief ?? ""),
          state: String(body.state ?? "ready"),
          schema: 1,
          revision: 1,
        };
        works.set(id, record);
        return { work: record, protocol };
      }
      case "cloudRunStart": {
        const workId = String(body.work ?? "").toLowerCase();
        const record = works.get(workId);
        if (record?.project === PROJ_API) {
          throw { reason: "credit_insufficient", message: "Vixentio refused the request." };
        }
        const model = typeof body.model === "string" && body.model ? body.model : "claude-sonnet-5-5";
        const capMilli = typeof body.capMilli === "number" ? body.capMilli : 200_000;
        const first = runsById.size === 0;
        return { run: makeRun(workId, model, capMilli, first), protocol };
      }
      case "cloudPlanStart": {
        const workId = String(body.work ?? "").toLowerCase();
        const record = works.get(workId);
        if (record?.project === PROJ_API) {
          throw { reason: "credit_insufficient", message: "Vixentio refused the request." };
        }
        const model = typeof body.model === "string" && body.model ? body.model : "claude-sonnet-5-5";
        const capMilli = typeof body.capMilli === "number" ? body.capMilli : 200_000;
        const run = makeRun(workId, model, capMilli, false);
        planningByWork.set(workId, { run: String(run.id), holdMilli: capMilli });
        return { run, planning: true, protocol };
      }
      case "cloudPlanRead": {
        const workId = String(body.work ?? "").toLowerCase();
        const planning = planningByWork.get(workId);
        if (!planning) return { planning: null, model: "claude-sonnet-5-5", protocol };
        return {
          planning: {
            run: planning.run,
            state: "finished",
            result: "no_changes",
            summary: "",
            holdMilli: planning.holdMilli,
            costMilli: 28_400,
            proposal: CLOUD_PLAN_PROPOSAL,
          },
          model: "claude-sonnet-5-5",
          protocol,
        };
      }
      case "agentPlanAdd": {
        const workId = String(body.work ?? "").toLowerCase();
        const existing = planAgentsByWork.get(workId);
        if (existing) {
          return {
            execution: { work: workId },
            plan: { created: false, agents: existing, revision: 1 },
            protocol,
          };
        }
        const rawAgents = Array.isArray(body.agents) ? body.agents as Record<string, unknown>[] : [];
        const idByName = new Map<string, string>();
        const built = rawAgents.map((item) => {
          const id = `88888888-8888-4888-8888-${String(nextAgentSeq++).padStart(12, "0")}`;
          const name = String(item.name ?? "Agent");
          idByName.set(name.toLowerCase(), id);
          const responsibility = String(item.responsibility ?? "implement");
          const writes = responsibility !== "review" && responsibility !== "investigate";
          const backend = typeof item.backend === "string" && item.backend ? item.backend : "claude-code";
          return { id, name, responsibility, writes, integration: responsibility === "integrate", rawDeps: Array.isArray(item.dependsOn) ? item.dependsOn : [], backend };
        });
        const planned = built.map(({ rawDeps, ...rest }) => ({
          ...rest,
          dependencies: rawDeps
            .map((dep) => idByName.get(String(dep).toLowerCase()))
            .filter((depId): depId is string => Boolean(depId)),
        }));
        const writers = planned.filter((a) => a.writes && a.responsibility !== "integrate");
        if (writers.length > 0 && !planned.some((a) => a.responsibility === "integrate")) {
          planned.push({
            id: `88888888-8888-4888-8888-${String(nextAgentSeq++).padStart(12, "0")}`,
            name: "Integrate",
            responsibility: "integrate",
            writes: true,
            integration: true,
            dependencies: writers.map((w) => w.id),
            backend: "claude-code",
          });
        }
        planAgentsByWork.set(workId, planned);
        return {
          execution: { work: workId },
          plan: {
            created: true,
            agents: planned.map(({ backend: _backend, ...rest }) => rest),
            revision: 1,
          },
          protocol,
        };
      }
      case "cloudAgentsQueue": {
        const workId = String(body.work ?? "").toLowerCase();
        const record = works.get(workId);
        if (record?.project === PROJ_API) {
          throw { reason: "credit_insufficient", message: "Vixentio refused the request." };
        }
        const entries = Array.isArray(body.agents) ? body.agents : [];
        if (entries.length === 0) {
          return { queue: { agents: [], capMilli: null, planCapMilli: 0 }, started: [], protocol };
        }
        const defaultCap = typeof body.capMilli === "number" ? body.capMilli : 200_000;
        const defaultModel = typeof body.model === "string" && body.model ? body.model : null;
        const planAgents = planAgentsByWork.get(workId) ?? [];
        const queuedIds: string[] = [];
        const started: string[] = [];
        let planCapMilli = 0;

        entries.forEach((entry, index) => {
          const agentId = (typeof entry === "string" ? entry : String((entry as { agent?: string }).agent ?? "")).toLowerCase();
          const ownCap = typeof entry === "object" && entry && typeof (entry as { capMilli?: unknown }).capMilli === "number"
            ? Number((entry as { capMilli: number }).capMilli)
            : defaultCap;
          const ownModel = typeof entry === "object" && entry && typeof (entry as { model?: unknown }).model === "string"
            ? String((entry as { model: string }).model)
            : defaultModel;
          queuedIds.push(agentId);
          planCapMilli += ownCap;

          const meta = planAgents.find((a) => a.id === agentId);
          if (!meta || meta.dependencies.length > 0) return;

          const runId = `55555555-5555-4555-8555-${String(++nextRunSeq).padStart(12, "0")}`;
          const tests = index === 1;
          const model = ownModel ?? (tests ? "claude-haiku-5-5" : "claude-sonnet-5-5");
          const run: Record<string, unknown> = {
            id: runId,
            work: workId,
            agent: agentId,
            hostKind: "cloud",
            runner: null,
            backend: meta.backend,
            permissionMode: "auto",
            state: tests && !team ? "waiting_permission" : "running",
            step: tests ? "validating" : "editing",
            revision: 2,
            model,
            capMilli: ownCap,
            costMilli: tests ? 18_600 : 34_200,
            counts: { filesChanged: tests ? 1 : 2 },
            result: null,
            resultSummary: null,
          };
          runsById.set(runId, run);
          runsByWork.set(workId, [...(runsByWork.get(workId) ?? []), run]);
          started.push(agentId);

          if (tests) {
            runFeeds.set(runId, {
              events: [
                { seq: 1, type: "step", payload: { summary: "Reviewed existing webhook test fixtures and added backoff jitter ceiling cases." }, createdAt: iso(2) },
                { seq: 2, type: "step", payload: { summary: team ? "Running the idempotency key replay tests." : "Added idempotency key replay tests. Waiting for permission to run the webhook suite." }, createdAt: iso(1) },
                { seq: 3, type: "progress", payload: { counts: { filesChanged: 1 } }, createdAt: iso(1) },
              ],
              trace: [
                { seq: 0, kind: "read", name: "Read", path: "tests/billing/webhooks.test.ts", status: "ok", startedAt: iso(2), endedAt: iso(2), durationMs: 70 },
                { seq: 1, kind: "edit", name: "Edit", path: "tests/billing/webhooks.test.ts", status: "ok", startedAt: iso(1), endedAt: iso(1), durationMs: 120 },
              ],
            });
            if (team) return;
            const qId = `66666666-6666-4666-8666-${String(++nextQuestionSeq).padStart(12, "0")}`;
            questionsByWork.set(workId, [...(questionsByWork.get(workId) ?? []), {
              id: qId,
              run: runId,
              kind: "permission",
              status: "open",
              canAnswer: true,
              answers: ["allow_once", "allow_always", "deny"],
              card: {
                summary: "Allow `pnpm test --run webhooks` in the cloud sandbox?",
                reason: "This command runs the webhook retry integration suite against the sandbox fixture server.",
                alwaysAllow: true,
              },
            }]);
          } else {
            runFeeds.set(runId, {
              events: [
                { seq: 1, type: "step", payload: { summary: "Inspected the webhook dispatcher and retry schedule in src/billing/webhooks.ts." }, createdAt: iso(2) },
                { seq: 2, type: "step", payload: { summary: "Switched retries to capped exponential backoff with jitter while keeping the existing retry headers." }, createdAt: iso(1) },
                { seq: 3, type: "progress", payload: { counts: { filesChanged: 2 } }, createdAt: iso(1) },
              ],
              trace: [
                { seq: 0, kind: "read", name: "Read", path: "src/billing/webhooks.ts", status: "ok", startedAt: iso(2), endedAt: iso(2), durationMs: 85 },
                { seq: 1, kind: "read", name: "Read", path: "src/billing/retryPolicy.ts", status: "ok", startedAt: iso(2), endedAt: iso(2), durationMs: 60 },
                { seq: 2, kind: "edit", name: "Edit", path: "src/billing/retryPolicy.ts", status: "ok", startedAt: iso(1), endedAt: iso(1), durationMs: 110 },
                { seq: 3, kind: "edit", name: "Edit", path: "src/billing/webhooks.ts", status: "ok", startedAt: iso(1), endedAt: iso(1), durationMs: 135 },
              ],
            });
            instructionsByWork.set(workId, [...(instructionsByWork.get(workId) ?? []), {
              id: `77777777-7777-4777-8777-${String(++nextQuestionSeq).padStart(12, "0")}`,
              seq: 1,
              revision: 1,
              kind: "guidance",
              status: team ? "received" : "accepted",
              body: team ? "Honor Retry-After on a 429 response before falling back to exponential backoff." : "Keep the existing retry header names so older webhook consumers keep working.",
              authorName: team ? "Maya Singh" : "Maya",
              agent: agentId,
              run: runId,
            }]);
          }
        });

        return {
          queue: { agents: queuedIds, capMilli: defaultCap, planCapMilli },
          started,
          plan: { revision: 1, approvedRevision: 1, approvedByName: "Ada", needsApproval: false, voided: false },
          protocol,
        };
      }
      case "cloudRunStop": {
        const runId = String(body.run ?? "").toLowerCase();
        const run = runsById.get(runId);
        if (!run) throw { reason: "run_not_found", message: "Vixentio refused the request." };
        run.state = "stopped";
        run.result = "stopped";
        run.revision = Number(run.revision ?? 1) + 1;
        return { run: { ...run }, protocol };
      }
      case "cloudRunPublish": {
        const run = runsById.get(String(body.run ?? "").toLowerCase());
        if (!run) throw { reason: "run_not_found", message: "Vixentio refused the request." };
        run.publish = { ...(run.publish as object), requested: true, started: true, canRequest: false };
        // The stand-in host pushes the branch and ends the run a moment later.
        setTimeout(() => {
          Object.assign(run, { state: "finished", result: "accepted", step: null, revision: Number(run.revision) + 1 });
          published.add(String(run.work));
        }, 4000);
        return { run: { ...run }, publishRequested: true, protocol };
      }
      case "cloudRunPublishWithdraw": {
        const run = runsById.get(String(body.run ?? "").toLowerCase());
        if (!run) throw { reason: "run_not_found", message: "Vixentio refused the request." };
        run.publish = { ...(run.publish as object), requested: false, canRequest: true, canWithdraw: false };
        return { run: { ...run }, publishRequested: false, protocol };
      }
      // &kept=1|secret|failed: the cloud kept the result's change (and some of its files look secret, or it can't be taken).
      case "changeTakeState": return new URLSearchParams(location.search).has("kept") ? { take: { run: "cccc0000-cccc-4ccc-8ccc-000000000001", kept: "ab".repeat(32) }, protocol } : { take: null, reason: "off", protocol };
      case "agentChangeList":
      case "agentChangeRead": {
        const run = (runsByWork.get(String(body.work ?? "").toLowerCase()) ?? [])[0];
        if (changeState === "reader") return action === "agentChangeList" ? { shown: false, changes: [] } : { shown: false, change: null };
        if (changeState === "off") return action === "agentChangeList"
          ? { shown: true, settings: { visible: false, canSet: false }, changes: [] } : { shown: true, change: null, visible: false };
        if (!run || changeState === "none") return action === "agentChangeList"
          ? { shown: true, settings: { visible: true, canSet: false }, changes: [] } : { shown: true, change: null, visible: true };
        const slot = { agent: null, run: run.id, files: 2, shown: 2, hidden: 0, additions: 14, deletions: 3,
          state: changeState === "updating" ? "updating" : changeState === "expired" ? "unavailable" : "available",
          reason: changeState === "expired" ? "expired" : null };
        if (action === "agentChangeList") return { shown: true, settings: { visible: true, canSet: false }, changes: [slot] };
        return { shown: true, visible: true, change: { ...slot, content: [
          { path: "src/billing/webhooks.ts", change: "modified", additions: 11, deletions: 3, diff: [
            "--- a/src/billing/webhooks.ts", "+++ b/src/billing/webhooks.ts", "@@ -40,7 +40,15 @@ export async function deliver(event: WebhookEvent) {",
            "   const attempts = event.attempts ?? 0;", "-  const delay = 30_000;", "-  if (attempts > 3) return giveUp(event);",
            "-  return schedule(event, delay);", "+  if (attempts >= MAX_ATTEMPTS) return giveUp(event);",
            "+  // Capped exponential backoff with full jitter.", "+  const ceiling = Math.min(MAX_DELAY, BASE_DELAY * 2 ** attempts);",
            "+  const delay = Math.floor(Math.random() * ceiling);", "+  return schedule(event, delay, {",
            "+    idempotencyKey: `${event.id}:${attempts + 1}`,", "+  });", "+}", "+", "+export const MAX_ATTEMPTS = 8;", " }",
          ].join("\n") },
          { path: "config/.env.example", change: "modified", additions: 3, deletions: 0, omitted: "sensitive" },
        ] } };
      }
      case "reviewRead": {
        const workId = String(body.work ?? "").toLowerCase();
        const done = published.has(workId) || ["published", "text", "failed"].includes(reviewState ?? "");
        const url = reviewState === "text" ? "https://ghe.acme.test/acme/web/pull/57" : "https://github.com/acme/web/pull/57";
        return { review: { work: workId, delivery: !done ? null : reviewState === "failed"
          ? { branch: "vixentio/webhook-retries", pushed: true, prNumber: null, prURL: null, pullRequestFailure: "github_unavailable" }
          : { branch: "vixentio/webhook-retries", pushed: true, prNumber: 57, prURL: url } }, protocol };
      }
      // `&rounds=1`: the server lets a cloud run add to the pull request; `&rounds=<problem>`: not for this one.
      case "cloudFollowUpRead": {
        const rounds = new URLSearchParams(location.search).get("rounds");
        return { followUp: rounds ? { offered: true, problem: rounds === "1" ? null : rounds, number: 57, url: null, head: null } : { offered: false }, protocol };
      }
      case "cloudFollowUpStart": {
        const run = makeRun(String(body.work ?? "").toLowerCase(), "claude-sonnet-5-5", 200_000, false);
        return { run, created: true, followUp: { number: 57 }, protocol };
      }
      case "runSnapshot": {
        const workId = String(body.work ?? "").toLowerCase();
        return { runs: (runsByWork.get(workId) ?? []).map((r) => ({ ...r })), protocol };
      }
      case "runEvents": {
        const runId = String(body.run ?? "").toLowerCase();
        const after = Number(body.after ?? 0);
        const traceFrom = Number(body.trace ?? 0);
        const allEvents = [
          { seq: 1, type: "step", payload: { summary: "I inspected the webhook dispatcher and retry schedule in src/billing/webhooks.ts." }, createdAt: iso(2) },
          { seq: 2, type: "step", payload: { summary: "Added capped exponential backoff with jitter and an idempotency key test fixture. Ready to run the webhook tests." }, createdAt: iso(1) },
          { seq: 3, type: "progress", payload: { counts: { filesChanged: 2 } }, createdAt: iso(1) },
        ];
        const allTrace = [
          { seq: 0, kind: "read", name: "Read", path: "src/billing/webhooks.ts", status: "ok", startedAt: iso(2), endedAt: iso(2), durationMs: 90 },
          { seq: 1, kind: "read", name: "Read", path: "tests/billing/webhooks.test.ts", status: "ok", startedAt: iso(2), endedAt: iso(2), durationMs: 65 },
          { seq: 2, kind: "edit", name: "Edit", path: "src/billing/webhooks.ts", status: "ok", startedAt: iso(1), endedAt: iso(1), durationMs: 140 },
          { seq: 3, kind: "edit", name: "Edit", path: "tests/billing/webhooks.test.ts", status: "ok", startedAt: iso(1), endedAt: iso(1), durationMs: 110 },
        ];
        const run = runsById.get(runId);
        const feed = runFeeds.get(runId);
        const events = feed?.events ?? allEvents;
        const traceEntries = feed?.trace ?? allTrace;
        return {
          events: events.filter((e) => Number(e.seq ?? 0) > after),
          trace: {
            entries: traceEntries.slice(traceFrom),
            count: traceEntries.length,
            dropped: 0,
            paths: true,
            usage: { invocations: [{ phase: "execute", model: String(run?.model ?? "claude-sonnet-5-5") }] },
          },
          protocol,
        };
      }
      case "workHandBacks":
        return { handBacks: question && body.work === HOST_WORK_RUN ? [{
          id: "99999999-9999-4999-8999-000000000051", run: MAC_RUN, work: HOST_WORK_RUN, status: "open",
          reason: "needs_decision", note: "There’s no `src/` folder in this project. Should `docs/file-map.md` map `app/` and `packages/` instead?",
        }] : [] };
      case "runQuestionsRead": {
        const workId = String(body.work ?? "").toLowerCase();
        return {
          questions: {
            questions: (questionsByWork.get(workId) ?? []).map((q) => ({ ...q })),
            authority: { canDecide: true, driverName: "Ada" },
          },
          protocol,
        };
      }
      case "runQuestionAnswer": {
        const qId = String(body.question ?? "").toLowerCase();
        for (const list of questionsByWork.values()) {
          const found = list.find((q) => q.id === qId);
          if (found) {
            found.status = "answered";
            found.answer = body.answer;
            const run = runsById.get(String(found.run));
            if (run && run.state === "waiting_permission") {
              run.state = "running";
              run.revision = Number(run.revision ?? 1) + 1;
            }
            return { question: { ...found }, protocol };
          }
        }
        throw { reason: "run_question_not_found", message: "Vixentio refused the request." };
      }
      case "steerSnapshot": {
        const workId = String(body.work ?? "").toLowerCase();
        return {
          steering: {
            work: workId,
            workRevision: 2,
            authority: authority(),
            instructions: (instructionsByWork.get(workId) ?? []).map((i) => ({ ...i })),
          },
          protocol,
        };
      }
      case "steerPropose": {
        const workId = String(body.work ?? "").toLowerCase();
        const list = instructionsByWork.get(workId) ?? [];
        const id = String(body.instruction ?? "").toLowerCase();
        if (!list.some((item) => item.id === id)) {
          list.push({
            id,
            seq: list.length + 1,
            revision: 1,
            kind: "guidance",
            status: team && driver === ada ? "accepted" : "received",
            body: String(body.body ?? ""),
            authorName: "You",
            agent: body.agent ?? null,
            run: null,
          });
          instructionsByWork.set(workId, list);
        }
        return {
          steering: {
            work: workId,
            workRevision: 2,
            authority: authority(),
            instructions: list.map((i) => ({ ...i })),
          },
          protocol,
        };
      }
      case "steerDecide": {
        const id = String(body.instruction ?? "").toLowerCase();
        for (const [workId, list] of instructionsByWork.entries()) {
          const item = list.find((entry) => entry.id === id);
          if (item) {
            item.status = body.accept === true ? "accepted" : "rejected";
            if (workId === HOST_WORK_RUN && body.accept && !item.run && !item.agent && hostedState !== "running") {
              Object.assign(item, { status: "queued", work: workId, decidedAt: new Date().toISOString() });
            }
            item.revision = Number(item.revision ?? 1) + 1;
            return {
              steering: {
                work: workId,
                workRevision: 2,
                authority: authority(),
                instructions: list.map((i) => ({ ...i })),
              },
              protocol,
            };
          }
        }
        throw { reason: "instruction_not_found", message: "Vixentio refused the request." };
      }
      default:
        return { work, protocol };
    }
  };
}

function previewOnboarding(checklist: string | null) {
  try {
    if (checklist === "hidden" || checklist === "restored") localStorage.setItem(CHECKLIST_KEY, "hidden");
    else localStorage.removeItem(CHECKLIST_KEY);
  } catch {
    // A browser without storage starts fresh anyway.
  }
  if (checklist !== "open") return;
  const press = () => {
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-expanded][aria-label^="Getting started"]');
    if (toggle) toggle.click();
    else requestAnimationFrame(press);
  };
  requestAnimationFrame(press);
}

export function installPreview(): string {
  const search = new URLSearchParams(location.search);
  // Launch at login as the person last set it in this preview (`&login=`).
  let previewLogin: string | null = null;
  // Keep awake with the lid closed as the person last set it in this preview (`&awake=`).
  let previewAwake: string | null = null;
  // A demo build opens the demo when no scenario is named, and puts it in the address, which other modules read.
  if (import.meta.env.VITE_DEMO === "1" && !search.has("preview")) {
    search.set("preview", "demo");
    history.replaceState(null, "", `${location.pathname}?${search}`);
  }
  const scenario = search.get("preview") ?? "threads";
  // `&layout=split` opens diffs side by side, as the person's own choice does (DiffPanel keeps it per person).
  if (search.get("layout") === "split") for (const person of ["local", ada]) localStorage.setItem(`vix.diffLayout.${person}`, "split");
  // `&theme=light|dark` draws any preview in that theme, whatever the system's appearance (for pictures of both).
  const theme = search.get("theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  // Getting started starts as a new window has it, whatever an earlier preview remembered;
  // `&checklist=open` opens the list, `&checklist=hidden` hides it.
  previewOnboarding(search.get("checklist"));
  if (scenario === "faces") void import("./faces.tsx").then(({ showFaces }) => showFaces()); // bots' faces on one sheet
  // The core's native confirmations: the preview answers yes, or no with `&confirm=no` to see a declined dialog.
  const confirmsNo = search.get("confirm") === "no";
  const nativeConfirmation = (widens: boolean) => {
    if (widens && confirmsNo) throw { reason: "declined", message: "Nothing was changed." };
  };
  const environment = scenario === "environment";
  teamSetupScenario = scenario === "memory" || scenario === "teamsetup";
  matchLocalFolder = search.get("folder") === "1" || scenario === "teamthread" || scenario === "memory" || scenario === "teamsetup" || (scenario === "coordinator" && search.has("team")) || (search.has("learn") && !search.has("noteam"));
  const devState = search.get("state");
  let trusted = !!devState;
  const projectFile = {
    sha256: "a".repeat(64), include: ["config/local.json", "fixtures/tax-rates.csv"],
    setup: "pnpm install --frozen-lockfile", devCommand: "pnpm run dev", devPort: 3000, checks: ["typecheck", "test"],
  };
  const environments = new Map<string, { copy: string; port: number; preview: string }>();
  const starting = new Map<string, number>();
  let nextPort = 41000;
  const conflict = scenario === "lanes" && search.get("conflict") === "1";
  const moving = scenario === "move";
  // `?preview=work&open=hosted`: a teammate's request this Mac hosts, opened from Team work.
  const isHosting = scenario === "hosting" || scenario === "needsyou" || scenario === "demo" || moving ||
    (scenario === "work" && search.get("open") === "hosted");
  const reviewing = scenario === "review";
  // `?preview=tasks&open=review&followup=working|ready|moved`: a follow-up round on the published #128 (pages.ts).
  const followUpPreview = scenario === "tasks" && !!search.get("followup");
  const tools = reviewing && (search.has("tools") || !!revertScene());
  const reviewChanges = tools ? toolChanges : standardChanges;
  const reviewFiles = new Map<string, typeof reviewChanges[number]>();
  const branch = reviewing ? "vixentio/partial-refunds-for-eu-orders-73ad6a2f" : "vixentio/filter-tests-4cb55c8e";
  const source = encodeURIComponent(branch);
  const site = { bitbucket: { codeHost: "bitbucket", remoteHost: "bitbucket.org", url: `https://bitbucket.org/acme/acme-web/pull-requests/new?source=${source}` },
    azure: { codeHost: "azureDevOps", remoteHost: "dev.azure.com", url: `https://dev.azure.com/acme/Web%20Shop/_git/acme-web/pullrequestcreate?sourceRef=${source}&targetRef=main` } }[search.get("code") ?? ""];
  // `&start=pull|branch`: where Publish may open the pull request (`publishBaseRefV1`); an older engine lists none.
  const startWord = reviewing ? search.get("start") : null;
  const pullRequestBases = search.get("bases") === "old" ? undefined
    : startWord === "pull" ? (search.get("newest") === "merged" ? ["main"] : ["feature/partial-refunds", "main"]) : startWord === "branch" ? ["release/2026-12"] : undefined;
  let blocked = search.get("blocked");
  // The engine's child reaper isn't running (src-tauri/src/health.rs): `&engine=needsRestart` (the person restarts it)
  // or `&engine=restartWaiting` (Vix Code restarts it when the agents finish). Restart engine brings it back.
  const engineWord = search.get("engine");
  const windows = search.get("platform") === "windows";
  // `&lanes=old`: an engine before protocol 1.10, without side chats, fork, pause or usage.
  const laneWords = search.get("lanes") === "old"
    ? { sideChat: "engine", fork: "engine", pause: "engine", usage: "engine", bots: "engine", connectors: "engine", attachments: "engine", attachmentSecrets: "engine" }
    : { sideChat: "available", fork: "available", pause: "available", usage: "available", bots: localBotsOld() ? "engine" : "available",
      baseRef: "available", attachments: "available",
      // `&agents=old`: an engine without laneBrowserV1 (agents can't use the lane's browser).
      browser: search.get("agents") === "old" ? "engine" : "available",
      // `&limits=older`: an engine without agentLimitsV1.
      agentLimits: search.get("limits") === "older" ? "engine" : "available",
      // `&models=older`: an engine without agentModelsV1 (the menus' fixed list).
      agentModels: search.get("models") === "older" ? "engine" : "available",
      // `&raw=older`: an engine without rawOutputV1 (the Raw view rebuilt from the conversation, preview/rawOutput.ts).
      rawOutput: search.get("raw") === "older" ? "engine" : "available",
      // `&ai=older`: an engine without aiReviewV1 (no Review with AI; preview/aiReview.ts).
      aiReview: search.get("ai") === "older" ? "engine" : "available",
      // `&proof=older`: an engine without proofV1 (no Proof in Review; preview/proof.ts).
      proof: search.get("proof") === "older" ? "engine" : "available",
      // Without `&clouds=…`, an engine that can't use a company's cloud (claudeProvidersV1): the choice isn't there.
      claudeProviders: search.has("clouds") || search.has("gateways") ? "available" : "engine",
      // Without `&gateways=…`, an engine that can't use a gateway (claudeGatewaysV1).
      claudeGateways: search.has("gateways") ? "available" : "engine",
      // `&revert=old`: an engine without revertFileV1 (Publish waits for the agent after a revert; preview/revert.ts).
      revertFile: revertScene() === "old" ? "engine" : "available",
      contextUsage: "available",
      folderTry: "available",
      finishedApp: "available",
      finishedChecks: "available",
      settles: "available",
      lineAuthors: "available",
      laneFolders: "available",
      teardown: "available",
      backgroundStop: "available",
      ownTerminal: "available",
      summarise: "available",
      laneMessages: "available",
      // `&memory=older`: an engine without botMemoryV1 (a bot has no Memory tab and no skipped runs).
      botMemory: localBotsOld() || search.get("memory") === "older" ? "engine" : "available",
      // `&chat=older`: an engine without botChatV1 (a bot keeps notes and a suggestion opens New request).
      botChat: localBotsOld() || search.get("chat") === "older" ? "engine" : "available",
      // `&coordinate=older`: an engine without coordinateV1 (New request offers no Coordinate; preview/coordinator.ts).
      coordinate: search.get("coordinate") === "older" ? "engine" : "available",
      planHere: "available",
      collab1: "available",
      planFollowUps: "available",
      // `&plans=older`: an engine without plansV2, stopTaskV1 and retryFailedV1 (a waiting plan takes no words).
      ...(search.get("plans") === "older" ? { plans2: "engine", stopTask: "engine", retryFailed: "engine" } : { plans2: "available", stopTask: "available", retryFailed: "available" }),
      sessionSearch: search.has("older") ? "engine" : "available",
      // `&coordinate=single`: an engine that coordinates one project only, without planAcrossV1.
      planAcross: ["older", "single"].includes(search.get("coordinate") ?? "") ? "engine" : "available",
      teamContext: search.has("older") ? "engine" : "available",
      // `&workspaces=old`: an engine without projectRunsV1, startProgressV1 or restorePatchV1.
      ...(search.get("workspaces") === "old" ? { projectRuns: "engine", startProgress: "engine", restorePatch: "engine" }
        : { projectRuns: "available", startProgress: "available", restorePatch: "available" }),
      // `&attach=unscanned`: an engine that takes attachments but doesn't read text files for passwords and keys.
      attachmentSecrets: search.get("attach") === "unscanned" ? "engine" : "available",
      // `&botagents=older`: an engine without botAgentsV1 (a bot has no agent to choose).
      botAgents: localBotsOld() || search.get("botagents") === "older" ? "engine" : "available",
      // `&accounts=older`: an engine without connectorReadsV1 (a bot can't read a connected account).
      connectors: localBotsOld() || search.get("accounts") === "older" ? "engine" : "available" };
  const features = windows
    ? { hosting: "platform", publish: "platform", move: "platform", publishFollowUp: "platform", publishBaseRef: "platform", updateBranch: "platform", syncBase: "platform", laneConflicts: "platform", ...laneWords }
    : { hosting: "available", publish: "available", move: "available", ...laneWords,
      // `&followups=old`: an engine without publishFollowUpV1 (a published lane takes no follow-up).
      publishFollowUp: search.get("followups") === "old" ? "engine" : "available",
      // `&bases=old`: an engine without publishBaseRefV1 (Publish offers no choice of where the pull request goes).
      publishBaseRef: search.get("bases") === "old" ? "engine" : "available",
      // `&update=old`: an engine without updateBranchV1 (a conflict stays the person's; GitHub updates the branch).
      updateBranch: search.get("update") === "old" ? "engine" : "available",
      // `&newest=old`: an engine without syncBaseV1 (Review says nothing about the base; preview/baseSync.ts).
      syncBase: search.get("newest") === "old" ? "engine" : "available",
      // `&conflict=old`: an engine without laneConflictsV1 (Review lists the files; preview/laneConflicts.ts).
      laneConflicts: search.get("conflict") === "old" ? "engine" : "available",
      // An engine that asks the team's review rule before Publish (localReview.ts).
      macReview: search.get("tr") === "rule" ? "available" : "engine" };
  let engineStatus: Record<string, unknown> = engineWord === "needsRestart"
    ? { state: "ready", message: null, reaper: "lost", restart: "needed", features }
    : engineWord === "restartWaiting"
      ? { state: "ready", message: null, reaper: "lost", restart: "waiting", features }
      : { state: "ready", message: null, reaper: windows ? "none" : "running", restart: null, features };
  // `&engine=died`: the engine dies while the window stays open, after the threads have started; Restart engine brings it back.
  if (engineWord === "died") setTimeout(() => { engineStatus = { ...engineStatus, state: "stopped", message: null }; void emit("engine://status", engineStatus); }, 1500);
  // What Rust answers a Windows engine's withheld methods (features.rs): before any native question.
  const withheld: Record<string, string> = {
    thread_publish_preflight: "Publish isn't available on Windows yet.",
    thread_publish: "Publish isn't available on Windows yet.",
    thread_request_diff: "Publish isn't available on Windows yet.",
    host_move: "Moving a lane to the cloud isn't available on Windows yet.",
    host_takeover_bridge: "Hosting isn't available on Windows yet.",
  };
  const firstRun = scenario === "firstrun";
  let firstRunProjects = firstRun ? projects.slice(0, Math.min(Number(search.get("projects") ?? 0) || 0, 1)) : projects;
  // Never ask as Rust would keep it; turning it on stands for the native yes (&confirm=no declines it).
  const unasked = search.get("unasked");
  let runWithoutAsking: { on: boolean; projects: Record<string, string>; agents: Record<string, string> } = {
    on: unasked === "1" || unasked === "overrides",
    projects: unasked === "overrides" ? { "p-api": "alwaysAsk" } : {},
    agents: unasked === "overrides" ? { codex: "auto" } : {},
  };
  const connectorSettings = scenario === "settings" && search.get("section") === "connectors";
  let signedIn = scenario !== "signin" && (!firstRun || search.get("account") === "1")
    && !((scenario === "usage" || scenario === "localbots" || connectorSettings) && search.get("signedout") === "1");
  // Bots signed out: the person chose Use without an account, so the window shows rather than the sign-in page.
  if (scenario === "localbots" && search.get("signedout") === "1") localStorage.setItem("localOnly", "yes");
  const signInFailures: Record<string, string> = {
    invalidCredentials: "That email and password don't match an account.",
    offline: "Vix Code can't reach Vixentio. Check the connection and try again.",
    rateLimited: "Too many tries. Wait a minute, then try again.",
  };
  // Every scenario is past setup; &setup=1 opens it (seedPreview).
  localStorage.setItem("setup", "done");
  const signInFailure = scenario === "signin" ? search.get("fail") : null;
  if (signInFailure) {
    // Types a made-up address and password and presses Sign in once the screen is up, to show the refusal.
    const fill = () => {
      const email = document.querySelector<HTMLInputElement>("input[type=email]");
      const password = document.querySelector<HTMLInputElement>("input[type=password]");
      if (!email || !password) return requestAnimationFrame(fill);
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(email, "ada@example.test");
      email.dispatchEvent(new Event("input", { bubbles: true }));
      set.call(password, "not-the-password");
      password.dispatchEvent(new Event("input", { bubbles: true }));
      requestAnimationFrame(() => email.form?.requestSubmit());
    };
    requestAnimationFrame(fill);
  }
  // Create account: &create=1 opens it; the other values fill it and press Create account once the screen is up.
  const createMode = scenario === "signin" ? search.get("create") : null;
  if (createMode) {
    const open = () => {
      const segment = [...document.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((radio) => radio.textContent === "Create account");
      if (!segment) return requestAnimationFrame(open);
      segment.click();
      if (createMode === "1") return;
      const fill = () => {
        const email = document.querySelector<HTMLInputElement>("input[type=email]");
        const password = document.querySelector<HTMLInputElement>("input[name=password]");
        if (!email || !password || password.autocomplete !== "new-password") return requestAnimationFrame(fill);
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
        set.call(email, createMode === "exists" ? "ada@example.test" : "grace@example.test");
        email.dispatchEvent(new Event("input", { bubbles: true }));
        set.call(password, createMode === "short" ? "hopper" : "compiler-1952");
        password.dispatchEvent(new Event("input", { bubbles: true }));
        requestAnimationFrame(() => email.form?.requestSubmit());
      };
      requestAnimationFrame(fill);
    };
    requestAnimationFrame(open);
  }
  // Google sign-in: offered with &google=…; waiting and failed press the button once the screen is up.
  const googleMode = scenario === "signin" ? search.get("google") : null;
  let cancelGoogle: (() => void) | null = null;
  if (googleMode === "waiting" || googleMode === "failed") {
    const press = () => {
      const button = document.querySelector<HTMLButtonElement>("[data-google-sign-in]");
      if (button) button.click();
      else requestAnimationFrame(press);
    };
    requestAnimationFrame(press);
  }
  const lanes = new Map<string, typeof runs[number]>();
  const cloudSharing = createCloudMock(scenario === "team" || scenario === "demo", isHosting);

  let hostSharingEnabled = isHosting && !windows;
  let memoryPass = true;
  let hostTakeover = hostSharingEnabled && search.get("takeover") === "1";
  // Rust offers the engine no team without a matching folder here (host.rs `build_places`): nothing opens.
  const hostNoFolder = isHosting && search.get("nofolder") === "1";
  let publishReady = false;
  const hostPolicies: Record<string, Record<string, unknown>> = isHosting
    ? {
        [SHARE_ACME]: {
          acceptance: "ask",
          people: [],
          modes: ["alwaysAsk", "auto"],
          agentLimit: 3,
          maxAgents: 3,
          hours: { start: 9 * 60, end: 18 * 60 },
        },
      }
    : {};
  let hostIncoming: Record<string, unknown>[] = isHosting && !moving && !hostNoFolder
    ? [
        {
          id: HOST_ASK_ID,
          share: SHARE_ACME,
          work: HOST_WORK_ASK,
          workTitle: "Rate limit the CSV export",
          project: PROJ_API,
          projectName: "acme-api",
          askerId: mira,
          askerName: "Mira Patel",
          mode: "auto",
          note: "Apply a 30 requests per minute limit per team and keep existing 429 headers.",
          isOwn: false,
          agent: null,
          agentName: null,
          changesVisible: true,
          expiresAt: new Date(now + 15 * 60_000).toISOString(),
        },
      ]
    : [];
  let hostTasks: Record<string, unknown>[] = isHosting && !hostNoFolder
    ? [
        {
          task: HOST_TASK_ID,
          teamProject: PROJ_WEB,
          run: moving || ["running", "done", "unavailable", "failed", "share", "shared", "refused", "continue", "quit"].includes(search.get("hostrun") ?? "") ? MAC_RUN : undefined,
          request: "99999999-9999-4999-8999-000000000011",
          share: SHARE_ACME,
          work: HOST_WORK_RUN,
          project: PROJ_WEB,
          projectName: "acme-web",
          title: search.get("hostrun") === "question" ? "Map the source folders in docs/file-map.md" : "Add retry backoff to webhook delivery",
          askerName: "Jun Ortiz",
          mode: "auto",
          agent: null,
          agentName: moving ? "Claude Code" : null,
          ...(search.has("backend") && { backend: search.get("backend") }),
          state: moving || search.get("hostrun") === "running" ? "running" : search.get("hostrun") === "done" ? "accepted" : "readyForReview",
          status: moving || search.get("hostrun") === "running" ? "applying" : search.get("hostrun") === "done" ? "complete" : "needsReview",
          ...(search.get("hostrun") === "unavailable" && { unavailable: true }),
          ...(search.get("hostrun") === "failed" && { answerFailed: true }),
          attention: null,
          isDraft: false,
          files: search.get("hostrun") === "question" ? 0 : 2,
          added: search.get("hostrun") === "question" ? 0 : 14,
          removed: search.get("hostrun") === "question" ? 0 : 3,
          model: search.has("backend") ? null : "claude-sonnet-5-5",
          failureCode: null,
          publishHoldup: moving || search.has("hostrun") || search.has("reviews") ? null : "signed_out",
          pullRequestUrl: null,
          pullRequestNumber: null,
        },
        ...(search.has("reviews") ? [{
          task: HOST_TASK_REVIEW, teamProject: PROJ_API, run: "99999999-9999-4999-8999-000000000034",
          request: "99999999-9999-4999-8999-000000000012", share: SHARE_ACME, work: HOST_WORK_REVIEW, project: PROJ_API,
          projectName: "acme-api", title: "Rate limit the CSV export", askerName: "Mira Patel", mode: "auto", agent: null,
          agentName: null, state: "readyForReview", status: "needsReview", attention: null, isDraft: false, files: 1, added: 14,
          removed: 2, model: "claude-sonnet-5-5", failureCode: null, publishHoldup: null, pullRequestUrl: null, pullRequestNumber: null,
        }] : []),
      ]
    : [];
  const hostLiveState = () => ({
    online: hostSharingEnabled && !hostTakeover && !hostNoFolder,
    teams: hostSharingEnabled && !hostNoFolder
      ? [
          {
            share: SHARE_ACME,
            live: !hostTakeover,
            accepts: !hostTakeover,
            acceptsOwn: !hostTakeover,
            runningAgents: hostTasks.length,
            maxAgents: 3,
            planAgents: true,
            awakeWithLidClosed: false,
            asleep: false,
            projects: [PROJ_WEB, PROJ_API],
            problem: null,
            problemMessage: null,
          },
        ]
      : [],
    incoming: hostIncoming,
    tasks: hostTasks,
    questions: [],
    publishHoldups: Object.fromEntries(
      hostTasks
        .filter((t) => typeof t.publishHoldup === "string")
        .map((t) => [String(t.task), String(t.publishHoldup)]),
    ),
    holdsWork: hostTasks.length > 0,
    isAnswering: false,
  });
  const emitHostState = () => void emit("engine://notification", { method: "host.state", params: hostLiveState() });
  // Settings › Projects › Folders agents get, as set in this window.
  const agentFolders = new Map<string, string[]>([["p-web", ["apps/web", "packages/ui"]]]);
  mockWindows("main");
  const newProjects = previewNewProject(search.get("new"), emit, () => { blocked = null; });
  mockIPC(
    (command, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      if (search.get("loading") === "1" && NEVER_READ.has(command)) return new Promise(() => {});
      if (command === "git_panel" || command === "file_panel") return previewFiles(command, a);
      if (command === "thread_line_authors") return previewLineAuthors(a, reviewFiles.get(String(a.thread))?.diff);
      const comfortReply = handleComfortIpc(command, a);
      if (comfortReply.handled) return comfortReply.value;
      const refused = windows && (withheld[command] ??
        (command === "host_set_sharing" && a.enabled === true ? "Hosting isn't available on Windows yet." : undefined));
      if (refused) throw { reason: "notOnWindows", message: refused };
      const workspace = previewWorkspaces(command, a, scenario);
      if (workspace !== undefined) return workspace;
      const voice = previewVoice(command, a);
      if (voice !== undefined) return voice;
      const everyday = previewEveryday(command, a);
      if (everyday !== undefined) return everyday;
      const learn = previewLearn(command, args);
      if (learn !== undefined) return learn;
      const page = previewPageCommand(command, a);
      if (page !== undefined) return page;
      const goals = previewGoals(command);
      if (goals !== undefined) return goals;
      const scheduled = previewScheduled(command);
      if (scheduled !== undefined) return scheduled;
      const profile = previewProfile(command, a);
      if (profile !== undefined) return profile;
      const night = previewNight(command);
      if (night !== undefined) return night;
      const variables = previewVariables(command, a);
      if (variables !== undefined) return variables;
      const place = previewPlaces(command, a);
      if (place !== undefined) return place;
      const live = previewTeamLive(command, a);
      if (live !== undefined) return live;
      if (command === "memory_feature_read") return previewMemoryFeature();
      const elementPicture = previewWindowPicture(command, a);
      if (elementPicture !== undefined) return elementPicture;
      const attachment = previewAttachments(command, args);
      if (attachment !== undefined) return attachment;
      const sessionSearch = previewSessions(command, a);
      if (sessionSearch !== undefined) return sessionSearch;
      const chatPower = previewChatPower(command, a);
      if (chatPower !== undefined) return chatPower;
      const runtime = previewAgentsRuntime(command, a);
      if (runtime !== undefined) return runtime;
      if (command.startsWith("remote_")) return previewRemote(command, a);
      const terminal = previewTerminal(command, a);
      if (terminal !== undefined) return terminal;
      const reverts = reviewing ? previewRevert(command, a, task("needsReview", { task: a.thread, state: "readyForReview" })) : undefined;
      if (reverts !== undefined) return reverts;
      if (command === "thread_revert") {
        if (search.get("tools") === "stale") throw { reason: "changedSince", message: "This file changed since you opened it. Refresh, then try again." };
        return 1;
      }
      if ((tools || search.has("walk")) && command === "thread_turns") {
        const change = reviewFiles.get(String(a.thread));
        if (change) return { thread: a.thread, current: 1, turns: [{
          number: 1, base: 0, state: "current", atMs: Date.now(), files: [change.file], filesChanged: 1,
          added: change.file.added, removed: change.file.removed, truncated: false,
        }] };
      }
      if (tools && command === "thread_turn_file_diff") {
        const change = reviewFiles.get(String(a.thread));
        if (change) return { ...change.file, diff: change.diff };
      }
      const turns = previewTurns(command, a);
      if (turns !== undefined) return turns;
      const control = previewLaneControls(command, a);
      if (control !== undefined) return control;
      const reviewed = reviewFiles.get(String(a.thread))?.file.path ?? lanes.get(String(a.thread))?.path;
      const aiReview = previewAiReview(command, a, reviewed ? [reviewed] : files.map((file) => file.path));
      if (aiReview !== undefined) return aiReview;
      const proof = previewProof(command, a, search.get("proof"));
      if (proof !== undefined) return proof;
      const cloudShell = previewCloudTerminal(command, a);
      if (cloudShell !== undefined) return cloudShell;
      const browserTab = previewBrowserTabCommand(command, a);
      if (browserTab !== undefined) return browserTab;
      const laneBrowser = previewBrowserCommand(command, a);
      if (laneBrowser !== undefined) return laneBrowser;
      // Extra windows are the browser's own popups here (windowPage.tsx); `&windows=off` is a computer without them.
      if (command === "window_support") return search.get("windows") !== "off";
      if (command.startsWith("window_")) return null;
      const previewWindow = previewWindowCommand(command, a);
      if (previewWindow !== undefined) return previewWindow;
      const made = newProjects(command, a);
      if (made !== undefined) return made;
      const issue = previewIssues(command);
      if (issue !== undefined) return issue;
      const localBot = previewLocalBots(command, a);
      if (localBot !== undefined) return localBot;
      const grouping = previewProjectGroups(command, a, scenario);
      if (grouping !== undefined) return grouping;
      if (command === "requests_restore") {
        const list = previewPauseList();
        if (list !== undefined) return list;
      }
      if (scenario === "demo") {
        const answer = previewDemo(command, a);
        if (answer !== undefined) return answer;
      }
      if (scenario === "realdata") {
        const answer = previewRealData(command, a);
        if (answer !== undefined || command === "requests_save") return answer;
      }
      if (scenario === "across" && ACROSS_COMMANDS.includes(command)) return previewAcross(command, a);
      if (scenario === "race" && RACE_COMMANDS.includes(command)) return previewRace(command, a);
      if (scenario === "coordinator" && COORDINATOR_COMMANDS.includes(command)) return previewCoordinator(command, a);
      if (scenario === "restored" && ["requests_restore", "requests_save", "requests_history", "thread_resume", "thread_archive", "thread_diff", "thread_file_diff"].includes(command)) {
        return previewRestored(command, a);
      }
      if (scenario === "usage" && (command === "requests_restore" || command === "requests_save")) return previewUsage(command);
      if ((scenario === "tasks" || scenario === "automations") && (command === "requests_restore" || command === "requests_save")) return previewPages(command);
      if (scenario === "usage" && command === "thread_usage") return previewUsageCalls(String(a.thread));
      if (command === "project_pulls") return previewProjectPulls();
      if (command.startsWith("merge_request_")) return previewMergeCommand(command, a);
      if (command === "thread_merge_base" || command.startsWith("pull_request_") && command !== "pull_request_status") return previewPullCommand(command, a);
      if (command.startsWith("folder_")) return previewFolderTry(command, a, reviewChanges.map(({ file }) => file.path));
      if (BASE_COMMANDS.includes(command)) return previewBase(command, a.threads as string[], reviewChanges.map(({ file }) => file.path));
      if (LANE_CONFLICT_COMMANDS.includes(command)) return previewLaneConflicts(command, a, reviewChanges.map(({ file }) => file.path));
      if (command === "requests_search") return previewDiskSearch(String(a.query ?? ""));
      const planned = scenario === "laneplan" ? lanePlanCommand(command, a, play, task) : null;
      if (planned) return planned;
      switch (command) {
        case "attention_report":
          if (search.get("hostrun") === "quit") {
            document.documentElement.dataset.localAgents = String((a.report as { localAgents: number }).localAgents);
          }
          return null;
        case "attention_capabilities":
          return { tray: false, notifications: true };
        case "login_item_state":
        case "login_item_set": {
          // &login=on|off|approval|unavailable|fails: Settings › General's Launch at login.
          const login = search.get("login") ?? "off";
          if (command === "login_item_set") {
            if (login === "fails") throw { reason: "loginItemFailed", message: "Vix Code couldn't add itself to your login items. Try again, or add it in System Settings › General › Login Items." };
            previewLogin = a.on === true ? (login === "approval" ? "approval" : "on") : "off";
          }
          return { state: previewLogin ?? (login === "fails" ? "off" : login) };
        }
        case "login_item_open_settings":
          return null;
        case "power_state":
        case "power_set": {
          const awake = search.get("awake") ?? "off";
          if (command === "power_set") {
            if (awake === "fails") throw { reason: "awakeHelperFailed", message: "Vix Code couldn't add its sleep helper. Try again, or allow Vix Code in System Settings › General › Login Items." };
            if (awake === "unavailable") throw { reason: "awakeUnavailable", message: "Keeping this Mac awake with the lid closed works in the installed, signed Vix Code app." };
            previewAwake = a.on === true ? (awake === "off" ? "approval" : awake) : "off";
          }
          return { state: previewAwake ?? (awake === "fails" ? "off" : awake) };
        }
        case "power_open_login_items":
          return null;
        case "agent_updates_status":
        case "agent_updates_check":
        case "agent_updates_update":
        case "agent_updates_set":
          return previewAgentUpdates(search.get("agentupdates"), command, a, (status) => void emit("agent-updates://status", status));
        case "updater_status":
        case "updater_check":
        case "updater_restart": {
          const update = search.get("update");
          if (update === "unset") return { installed: "0.1.0", phase: "notConfigured", available: null, restartWhenIdle: false, waitingFor: null };
          if (update === "failed") return { installed: "0.1.0", phase: "failed", available: null, restartWhenIdle: false, waitingFor: null };
          if (update === "ready") {
            return { installed: "0.1.0", phase: "ready", available: "0.2.0", restartWhenIdle: command === "updater_restart" || search.has("waits"), waitingFor: search.get("waits") };
          }
          return { installed: "0.1.0", phase: "upToDate", available: null, restartWhenIdle: false, waitingFor: null };
        }
        case "open_feedback":
          return null;
        case "diagnostics_preview":
          return [
            "Vix Code diagnostics",
            "Generated: 2026-12-21T20:00:00Z",
            "Includes versions, system info, engine state, agent names and versions, and recent error codes with times.",
            "Never includes project names, paths, prompts, messages, code, emails, tokens or addresses.",
            "",
            "Versions",
            "App: 0.1.0",
            "Engine: 0.2.0",
            "macOS: 15.2 (aarch64)",
            "",
            "Engine",
            "State: ready",
            "Reaper: running",
            "Restart: none",
            "Capabilities: hosting, publish, move, sideChat, fork, pause, usage, bots, connectors, attachments, attachmentSecrets, publishFollowUp, baseRef, publishBaseRef, updateBranch, syncBase, laneConflicts, projectRuns, startProgress, restorePatch, agentLimits, rawOutput, aiReview, coordinate, browser, proof",
            "",
            "Agents",
            "Claude Code (claudeCode): installed, supported, version 2.1.0, runs",
            "Codex (codex): installed, supported, version 0.20.0, runs",
            "Gemini CLI (gemini): not installed, runs",
            "OpenCode (opencode): installed, supported, version 0.4.2, runs",
            "",
            "Recent error codes",
            "2026-12-21T19:58:20Z  ghSignedOut",
          ].join("\n") + "\n";
        case "diagnostics_export":
          return true;
        case "github_recover":
          return "ready";
        case "account_state":
          if (search.get("startup") === "slow") return new Promise(() => {});
          if (search.get("startup") === "failed") throw new Error("The core did not answer.");
          return { signedIn, userId: signedIn ? ada : null, email: signedIn ? "ada@example.test" : null };
        case "account_sign_in_with_password":
          if (signInFailure && signInFailures[signInFailure]) throw { reason: signInFailure, message: signInFailures[signInFailure] };
          signedIn = true;
          return { signedIn: true, userId: "u1", email: String(a.email ?? "ada@example.test") };
        case "account_create":
          if (createMode === "exists") throw { reason: "accountExists", message: "There's already an account with this email. Sign in instead." };
          if (createMode === "signedin") {
            signedIn = true;
            return { outcome: "signedIn", account: { signedIn: true, userId: "u2", email: String(a.email ?? "grace@example.test") } };
          }
          return { outcome: "confirmEmail" };
        case "account_open_password_reset":
        case "open_plans":
        case "connectors_open_stripe_keys":
          return null;
        case "account_sign_out":
          signedIn = false;
          return null;
        case "account_sign_in_options":
          return { google: googleMode !== null };
        case "account_sign_in_with_google":
          if (googleMode === "failed") {
            throw { reason: "googleDenied", message: "Google sign-in was cancelled or wasn't allowed. Try again, or sign in with your email." };
          }
          if (googleMode === "waiting") {
            return new Promise((_, reject) => {
              cancelGoogle = () => reject({ reason: "cancelled", message: "Sign-in with Google was cancelled." });
            });
          }
          signedIn = true;
          return { signedIn: true, userId: ada, email: "ada@example.test" };
        case "account_cancel_sign_in":
          cancelGoogle?.();
          cancelGoogle = null;
          return null;
        case "engine_status":
          return engineStatus;
        case "engine_restart":
          // `&restart=failed`: the engine doesn't come back, so the confirmation shows its refusal.
          if (search.get("restart") === "failed") throw { reason: "engineUnavailable", message: "The engine didn't start again." };
          void emit("engine://status", { state: "restarting", message: "The engine is restarting. Its agents stopped; their changes so far are kept.", reaper: "none", restart: null, features });
          setTimeout(() => {
            engineStatus = { state: "ready", message: null, reaper: windows ? "none" : "running", restart: null, features };
            void emit("engine://status", engineStatus);
          }, 900);
          return null;
        case "projects_list":
          return firstRunProjects;
        case "work_presence": {
          const input = a.input as Record<string, unknown> | null;
          if (input && (scenario === "team" || scenario === "demo")) void emit("work-presence", {
            share: input.share, work: input.work, people: [
              { user: ada, lane: input.lane, tab: input.tab },
              { user: jun, lane: "88888888-8888-4888-8888-000000000002", tab: "grid" },
              { user: maya, lane: "88888888-8888-4888-8888-000000000001", tab: "diff", typing: true },
            ],
          });
          return null;
        }
        case "backend_call": {
          const body = (a.body ?? {}) as Record<string, unknown>;
          return previewSlack(a.function, body) ?? previewCloudEnv(a.function, body) ?? previewInvitations(String(a.function), body) ?? previewTeamPeople(a.function, body) ?? previewLiveBackend(a.function, body) ?? localBotsSharing(body) ?? botsPreview(body) ?? cloudSharing(body);
        }
        case "plan_request": {
          if (scenario === "refused" || scenario === "conversation") throw { reason: "pro_required", message: "The planner needs Vixentio Pro, Max or a team seat." };
          const proposal = scenario === "demo" ? demoPlan(String(a.instruction)) ?? refunds : reviewing ? {
            ...refunds,
            summary: "Support can refund part of an EU order by line item or amount. The customer gets a credit note and full refunds still work as before.",
            // `&app=failed|left`: the one that waits for the API too.
            agents: ["failed", "left"].includes(search.get("app") ?? "") ? refunds.agents : refunds.agents.slice(0, reviewChanges.length),
          } : scenario === "plan" || scenario === "needsyou" || scenario === "lanes" || scenario === "agents" || scenario === "laneplan" || environment ? search.get("briefs") === "long" ? longBriefs(refunds) : refunds :
            { status: "one_agent", summary: "One agent can handle this request.", agents: [] };
          return { interactionId: "preview-plan", proposal, model: null, promptVersion: null, redactedSecrets: 0 };
        }
        // `?preview=refused`: without Vixentio's planner, Claude Code on this Mac splits the request.
        case "here_plan_make":
          if (scenario === "conversation") return talkPlan(String(a.plan), !!a.atWork, (params) => void emit("engine://notification", { method: "plan.hereActivity", params: { plan: a.plan, at: Date.now(), ...params } }));
          return scenario === "refused" ? thinkAloud(String(a.plan), search.has("one") ? null : refunds, search.get("hold")) : { succeeded: false, reason: "failed" };
        case "here_plan_stop":
          return {};
        case "environment_inspect":
          return { file: environment ? projectFile : undefined, trusted };
        case "environment_trust":
          trusted = a.sha256 === projectFile.sha256;
          return null;
        case "environment_open":
          return null;
        case "environment_archive":
          clearTimeout(starting.get(String(a.thread)));
          environments.delete(String(a.thread));
          return null;
        case "request_run_app": {
          const app = String(a.app);
          environments.set(app, { copy: "/preview/finished", port: 41_090, preview: "http://127.0.0.1:41090" });
          if (!browserLanes.has(app)) browserLanes.set(app, { ...browserLane(app), tabs: [], active: null });
          return scenario === "conversation" ? talkApp(app, play) : finishRun(search.get("app"), app, play);
        }
        case "environment_stop":
        case "environment_start": {
          const thread = String(a.thread);
          const lane = environments.get(thread);
          if (!lane) return null;
          clearTimeout(starting.get(thread));
          if (command === "environment_stop") {
            play(thread, [[0, "environment.state", { ...lane, state: "stopped" }]]);
          } else {
            play(thread, [[0, "environment.state", { ...lane, state: "starting" }]]);
            starting.set(thread, window.setTimeout(() => {
              play(thread, [[0, "environment.state", { ...lane, state: "running" }]]);
            }, 300));
          }
          return null;
        }
        case "agents_limits":
          return previewLimits(search.get("limits"), Date.now());
        case "agents_models":
          return previewModels(String(a.agent));
        case "thread_raw_output":
          return previewRawOutput(search.get("raw"), String(a.thread), Number(a.after ?? 0), Date.now());
        case "agents_list": {
          // `&codex=missing`: Codex not installed (the agents scenario's default), e.g. for settings&section=agents.
          const answer = firstRun ? firstRunAgents(search.get("agents"))
            : previewAgents(scenario === "agents" && search.get("stage") !== "lanes" || search.get("codex") === "missing");
          const extra = [...(search.get("unknown") === "1" ? [unknownAgent] : []), ...(search.get("listed") === "1" || (scenario === "lanes" || scenario === "plan") && search.get("agents") !== "claude" ? listedAgents : [])];
          return { agents: search.get("fleet") === "1" ? [...fleet(answer.agents), ...extra] : [...answer.agents, ...extra] };
        }
        case "agents_add":
          return addPreviewAgent(String(a.name), a.argv as string[]);
        case "agents_remove":
          return removePreviewAgent(String(a.agent));
        case "thread_confirm_mode":
          return !(confirmsNo && a.mode === "bypassPermissions");
        case "run_without_asking_state":
          return runWithoutAsking;
        case "run_without_asking_set":
          if (a.on && !runWithoutAsking.on && confirmsNo) throw { reason: "declined", message: "Nothing was changed." };
          runWithoutAsking = { ...runWithoutAsking, on: !!a.on };
          return runWithoutAsking;
        case "run_without_asking_override": {
          const key = a.project ? "projects" : "agents";
          const id = String(a.project ?? a.agent);
          const next = { ...runWithoutAsking[key] };
          if (a.value === "follow") delete next[id]; else next[id] = String(a.value);
          runWithoutAsking = { ...runWithoutAsking, [key]: next };
          return runWithoutAsking;
        }
        // In ?preview=firstrun&projects=1 choose a branch or enter PR 42. Use &lanes=old for the earlier engine.
        case "project_folders": return Object.fromEntries(agentFolders);
        case "project_folders_set": agentFolders.set(String(a.project), a.folders as string[]); return a.folders;
        case "project_branches": return ["refs/heads/main", "refs/heads/fix/refund-policy", "refs/heads/release",
          "refs/remotes/origin/main", "refs/remotes/origin/fix/refund-policy", "refs/remotes/origin/checkout"];
        case "cloud_change_take": {
          if (search.get("kept") === "failed") throw { reason: "baseMissing", message: "Couldn’t get the commit this result starts from. Fetch in this project’s folder, then try again." };
          const counts = search.get("kept") === "secret" ? { files: 6, leftOut: 1, flagged: 2 } : { files: 6, leftOut: 0, flagged: 0 };
          return counts.leftOut && !a.agreed ? { held: counts } : { change: "dddd0000-dddd-4ddd-8ddd-000000000009", ...counts };
        }
        case "cloud_change_discard": return undefined;
        case "project_pull":
          // "Start the next request on this one" looks its pull request up again (`?preview=tasks&open=pull&press=next`).
          // "Continue on this Mac" names it by its address (`?preview=work&open=published&folder=1`; `&pull=other`: refused).
          if (new URLSearchParams(location.search).get("pull") === "other") throw { reason: "invalidInput", message: "Enter a GitHub pull request number or link for this project." };
          if (String(a.input) === "https://github.com/acme/web/pull/57") return { number: 57, title: "Capped backoff for webhook retries", oid: "57".repeat(20) };
          if (String(a.input).split("/").pop() === "128") return { number: 128, title: "Partial refunds for EU orders", oid: "4f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39" };
          if (String(a.input).split("/").pop() !== "42") throw { reason: "invalidInput", message: "No matching pull request in this project." };
          return { number: 42, title: "Keep partial refunds on the original payment method", oid: "a".repeat(40) };
        case "open_copy": return "Preview: no external app opened.";
        case "thread_start": {
          if (typeof a.agent === "string") agentOf.set(String(a.thread), a.agent);
          if (scenario === "conversation") {
            talkTurn(String(a.thread), String(a.instruction), play, task);
            return { thread: a.thread, task: a.thread };
          }
          if (scenario === "teamthread" && a.team) {
            const thread = String(a.thread);
            const refused = search.get("refused");
            play(thread, [
              [0, "thread.task", task("applying", { title: "Revenue chart uses the new tokens" })],
              [40, "thread.team", refused ? { kind: "refused", reason: refused === "files" ? "files" : "paused" } : { kind: "shared", work: (a.team as { work: string }).work, share: SHARE_ACME }],
              ...(refused ? [] : [[60, "thread.team", { kind: "context",
                given: { memory: 12, personal: 0, specs: 0, instructions: 2, skills: search.get("context") === "missing" ? 0 : 3 },
                ...(search.get("context") === "missing" ? { missing: ["skills"], text: "Started without the team’s skills: Vixentio didn’t answer in time." } : {}) }]] as Step[]),
              [80, "thread.activity", { kind: "narration", text: "I'll look at how the chart picks its colors, then switch it to the theme's chart tokens." }],
              [120, "thread.activity", { kind: "tool", id: "t1", text: "Read src/charts/RevenueChart.tsx" }],
              [140, "thread.activity", { kind: "toolFinished", id: "t1", succeeded: true }],
              [160, "thread.question", { question: "q-team", summary: "Claude Code wants to edit src/charts/RevenueChart.tsx", reason: "Always Ask asks before every edit." }],
              [180, "thread.task", task("applying", { title: "Revenue chart uses the new tokens", state: "awaitingPermission", attention: "permission" })],
              ...(refused ? [] : [
                [400, "thread.team", { kind: "answer", text: "Allowed from the web: Claude Code wants to edit src/charts/RevenueChart.tsx" }],
                [410, "thread.questionResolved", { question: "q-team" }],
                [420, "thread.task", task("applying", { title: "Revenue chart uses the new tokens", files: 1, added: 7, removed: 4 })],
                [460, "thread.team", { kind: "steer", text: "Keep the hover colours as they are." }],
                [500, "thread.activity", { kind: "narration", text: "Keeping the hover colours. Switching the series colours to the chart tokens." }],
              ] as Step[]),
              ...(search.has("pass") ? [
                [520, "thread.task", task("needsReview", { title: "Revenue chart uses the new tokens", files: 1, added: 7, removed: 4 })],
                [540, "thread.team", { kind: "memoryPass", state: "started" }],
                ...(search.get("pass") === "done" ? [[560, "thread.team", { kind: "memoryPass", state: "ended", costUSD: 0.0312, durationMs: 14_200 }]] : []),
              ] as Step[] : []),
            ]);
            return { thread: a.thread, task: a.thread };
          }
          const index = refunds.agents.findIndex((agent) => String(a.instruction).includes("Your part: " + agent.name + "."));
          if (environment) {
            const thread = String(a.thread);
            const lane = {
              copy: "/Users/ada/Library/Application Support/ai.vixentio.code/Engine/Agents/thread-" + thread,
              port: nextPort,
              preview: "http://" + thread + ".localhost:" + (search.has("fallback") ? 7778 : 7777),
            };
            nextPort += 10;
            environments.set(thread, lane);
            const state = index === 1 ? devState ?? "stopped" : "stopped";
            const lines = state === "failed" ? [
              "> acme-web dev", "> vite", "Failed to resolve import ./tax-rates from src/orders/RefundDialog.tsx",
            ] : undefined;
            play(thread, [[0, "environment.state", { ...lane, state, lines }]]);
          }
          if (conflict && Array.isArray(a.after) && a.after.length) {
            throw { reason: "baseConflict", message: "Earlier changes conflict.", files: [runs[0]!.path] };
          }
          if (reviewing && reviewChanges[index]) {
            reviewFiles.set(String(a.thread), reviewChanges[index]);
            return { thread: a.thread, task: a.thread };
          }
          if (scenario === "refused" && index === 0) {
            play(String(a.thread), search.has("renew") ? [[0, "thread.task", task("applying")],
              [20, "thread.activity", { kind: "narration", text: "I’ll start with how a full refund works today, so partial ones can share it." }],
              [40, "thread.task", task("failed", { state: "failed", failure: { code: "signInNotSaved", message: "Claude Code couldn't renew its sign-in on this Mac, and trying again for it didn't help. The work so far is kept. Try again in a minute; if it keeps happening, run `claude auth login` in your own Terminal first." } })],
            ] : plainSteps(task));
            return { thread: a.thread, task: a.thread };
          }
          if (reviewing && String(a.instruction).includes("Your part: Final pass")) {
            finalPassPlays(search.get("app"), String(a.thread), task, play);
            return { thread: a.thread, task: a.thread };
          }
          const run = runs[index];
          if (run) {
            lanes.set(String(a.thread), run);
            if (conflict && index === 2) {
              play(String(a.thread), [[0, "thread.task", task("applying")], [10, "thread.activity", { kind: "narration", text: run.intro }]]);
            } else {
              playLane(String(a.thread), run);
            }
            if (conflict && index === 0) {
              play(String(a.thread), [[100, "thread.task", task("needsReview", { state: "readyForReview", files: 1, added: 1 })]]);
            }
          } else if (scenario !== "threads" || String(a.instruction).includes("Plan: ")) {
            play(String(a.thread), [[0, "thread.task", task("applying")],
              [10, "thread.activity", { kind: "narration", text: "I’ll check the project before making changes." }]]);
          }
          // &branch=main gives a single request's copy a branch too (its panel's Changes and the tree show it).
          return { thread: a.thread, task: "k", branch: run ? "feature/partial-refunds" : search.get("branch") ?? undefined, copy: "/Users/ada/Library/Application Support/ai.vixentio.code/Engine/copy" };
        }
        case "thread_steer":
          if (scenario === "conversation") talkTurn(String(a.thread), String(a.text), play, task);
          return {};
        case "thread_stop":
          play(String(a.thread), [[0, "thread.task", task("stopped")]]);
          return {};
        case "thread_answer":
          play(String(a.question), [[0, "thread.questionResolved", { question: a.question }], [5, "thread.task", task("applying")]]);
          return {};
        case "thread_publish_preflight": {
          if (blocked === "bitbucket") throw { reason: "unsupportedHost", message: "This project is on Bitbucket. Vix Code publishes to GitHub, so Publish and the pull request page don’t work here. Everything else does, and you can push these changes yourself." };
          const joins = reviewing ? previewJoins(a.threads as string[], reviewChanges.map(({ file }) => file.path)) : undefined;
          return {
            branch, remoteHost: PREVIEW_HOST, usesSSH: false, requiredChecks: ["Type check", "Unit tests"],
            ...(site && { codeHost: site.codeHost, remoteHost: site.remoteHost, requiredChecks: [] }),
            ...(search.get("code") === "gitlab" && { codeHost: "gitlab", remoteHost: "gitlab.com", requiredChecks: [] }),
            ...(reviewing && { files: reviewChanges.map(({ file }) => file), truncated: false }),
            ...(pullRequestBases && !blocked && { pullRequestBases }),
            ...(joins && { joins }),
            ...(!followUpPreview && previewBaseMerge() && { merge: previewBaseMerge() }),
            ...(followUpPreview && previewMerge() && { merge: previewMerge() }),
            ...(followUpPreview && { branch: "vixentio/partial-refunds-0001", files: [reviewChanges[0]!.file], truncated: false,
              pullRequest: { number: 128, url: PREVIEW_PULL } }),
            ...(blocked === "remote" && { remoteHost: null }),
            gitHubStatus: blocked === "install" ? "notInstalled" : blocked === "remote" ? "ready" : blocked ? "notSignedIn" : "ready",
            blocker: blocked === "install" ? "github_cli_missing" : blocked === "remote" ? "no_remote" : blocked ? "signed_out" : null,
          };
        }
        case "thread_github_recovery":
          blocked = null;
          return null;
        case "thread_publish":
          return followUpPreview
            ? { branch: "vixentio/partial-refunds-0001", number: 128, url: PREVIEW_PULL, head: "8c1d2e3f", commits: 2 }
            : site ? { branch, commits: 1, newPullRequest: { url: site.url, base: "main" } }
            : search.get("code") === "gitlab" ? { branch, number: 52, url: "https://gitlab.com/acme/shop/web/-/merge_requests/52" }
            : { branch, number: 218, url: "https://github.com/acme/acme-web/pull/218" };
        case "github_ready": {
          const params = new URLSearchParams(location.search);
          if (params.get("pr") === "signedout" || params.get("gh") === "signedout") {
            throw { reason: "ghSignedOut", message: "Sign in to GitHub with gh to see live status" };
          }
          if (params.get("gh") === "missing") {
            throw { reason: "ghUnavailable", message: "Couldn’t read GitHub status." };
          }
          return null;
        }
        case "pull_request_status":
          return previewPullStatus(String(a.url));
        case "thread_resume":
        case "open_pull_request": case "open_new_pull_request":
        case "open_work_on_web": case "slack_open_connections": case "slack_open_thread":
          return null;
        case "thread_base_branch":
        case "thread_base_diff": {
          const base = search.get("base") || "main";
          if (base === "none") throw { reason: "noBase", message: "No main branch to compare with" };
          if (command === "thread_base_branch") return base;
          // `&live=1`: the working agent's edits are in its copy, and the engine records them when the turn ends.
          if (search.get("live") === "1") {
            if (!a.path) return { base, files: files.slice(0, 2), truncated: false };
            const file = files.find(({ path }) => path === a.path);
            return { path: a.path, added: file?.added, removed: file?.removed, diff: a.path === files[0]?.path ? chartDiff : `--- a/${a.path}\n+++ b/${a.path}\n@@ -0,0 +1,3 @@\n+export const chart = {\n+  primary: "var(--chart-primary)",\n+}\n` };
          }
          const lane = reviewFiles.get(String(a.thread)) ?? reviewChanges[0]!;
          const notes = { path: "docs/refunds.md", change: "created", added: 2, removed: 0 };
          const icon = { path: "assets/refund.png", change: "created", added: null, removed: null };
          if (!a.path) return { base, files: [lane.file, notes, icon], truncated: false };
          if (a.path === icon.path) return { ...icon, reason: "binary" };
          if (a.path === notes.path) return { ...notes, diff: "@@ -0,0 +1,2 @@\n+# Partial refunds\n+Choose items or enter an amount.\n" };
          return { ...lane.file, diff: lane.diff };
        }
        case "thread_diff": {
          if (search.has("live")) return { thread: a.thread, files: [], truncated: false };
          const review = reviewFiles.get(String(a.thread));
          if (review) return { thread: a.thread, files: [review.file], truncated: false };
          const run = lanes.get(String(a.thread));
          if (run) return { thread: a.thread, files: [{ path: run.path, change: "modified", added: 1, removed: 0 }], truncated: false };
          return { thread: a.thread, files, truncated: false };
        }
        case "thread_request_diff":
        case "thread_file_diff": {
          const review = reviewing && reviewChanges.find(({ file }) => file.path === a.path);
          if (review) return { ...review.file, diff: walkedDiff(review.diff) };
          const run = lanes.get(String(a.thread));
          if (run) return { path: run.path, diff: `--- a/${run.path}\n+++ b/${run.path}\n@@ -1,1 +1,2 @@\n // Partial refunds\n+${run.line}\n`, added: 1, removed: 0 };
          return a.path === files[0]?.path ? { path: a.path, diff: chartDiff, added: 7, removed: 4 } : { path: a.path, diff: `--- a/${a.path}\n+++ b/${a.path}\n@@ -0,0 +1,3 @@\n+export const chart = {\n+  primary: "var(--chart-primary)",\n+}\n`, added: 3, removed: 0 };
        }
        case "host_move":
          if (search.has("refused")) throw { reason: "moveSecrets" };
          hostTasks = hostTasks.filter(task => task.task !== a.task);
          emitHostState();
          return cloudSharing({ action: "previewMove", capMilli: a.capMilli });
        case "host_state":
          return {
            supported: !windows,
            moveSupported: moving && !windows,
            shareReviewSupported: !windows && !search.has("older"),
            continueWithGuidanceSupported: !windows && !search.has("older"),
            device: HOST_DEVICE,
            isSharing: hostSharingEnabled,
            awakeWithLidClosed: false,
            policies: hostPolicies,
            takeover: hostTakeover,
            memoryPassSupported: !search.has("older"),
            memoryPass,
            state: hostLiveState(),
          };
        case "host_set_sharing":
          nativeConfirmation(a.enabled === true && !hostSharingEnabled);
          hostSharingEnabled = a.enabled === true;
          if (!hostSharingEnabled) hostTakeover = false;
          emitHostState();
          return null;
        case "host_takeover_bridge":
          nativeConfirmation(!hostSharingEnabled);
          hostTakeover = false;
          hostSharingEnabled = true;
          emitHostState();
          return null;
        case "memory_pass_set":
          memoryPass = a.on === true;
          return null;
        case "host_set_policy": {
          const before = hostPolicies[String(a.team)] ?? {};
          const next = (a.policy ?? {}) as Record<string, unknown>;
          const bypass = (policy: Record<string, unknown>) => Array.isArray(policy.modes) && policy.modes.includes("bypassPermissions");
          nativeConfirmation((next.acceptance !== "ask" && next.acceptance !== before.acceptance) || (bypass(next) && !bypass(before)));
          hostPolicies[String(a.team)] = next;
          return null;
        }
        case "host_set_access": {
          const now = cloudSharing({ action: "hostSharingRead", share: a.share }) as { hostSharing: { limited: boolean; people: { user: string }[] } };
          const people = Array.isArray(a.people) ? a.people.map(String) : [];
          const had = now.hostSharing.people.map((person) => person.user);
          nativeConfirmation(now.hostSharing.limited && (a.limited !== true || people.some((user) => !had.includes(user))));
          return cloudSharing({ action: "hostSharingSet", share: a.share, limited: a.limited, people });
        }
        case "team_project_repository":
          return a.project === PROJ_WEB ? "acme/web" : null;
        case "team_project_moved":
          return null;
        case "team_changes_share":
          return previewTeamChangesShare();
        case "thread_publish_review":
        case "thread_share_review":
        case "thread_publish_without_review":
          return previewLocalReview(command);
        case "work_waiting":
          return previewWaiting(cloudSharing({ action: "previewPlanAgents", work: a.work }) as string[]);
        case "host_decide_request": {
          const reqId = String(a.request ?? "").toLowerCase();
          const item = hostIncoming.find((r) => String(r.id).toLowerCase() === reqId);
          hostIncoming = hostIncoming.filter((r) => String(r.id).toLowerCase() !== reqId);
          if (item && a.decision !== "decline") {
            hostTasks = [
              ...hostTasks,
              {
                task: "99999999-9999-4999-8999-000000000021",
                request: item.id,
                share: item.share,
                work: item.work,
                project: item.project,
                projectName: item.projectName,
                title: item.workTitle,
                askerName: item.askerName,
                mode: item.mode,
                agent: null,
                agentName: null,
                state: "executing",
                status: "applying",
                attention: null,
                isDraft: false,
                files: 0,
                added: 0,
                removed: 0,
                model: "claude-sonnet-5-5",
                failureCode: null,
                publishHoldup: null,
                pullRequestUrl: null,
                pullRequestNumber: null,
              },
            ];
          }
          emitHostState();
          return null;
        }
        case "host_task_action": {
          const taskId = String(a.task ?? "").toLowerCase();
          if (a.action === "stop") {
            hostTasks = hostTasks.map((t) =>
              String(t.task).toLowerCase() === taskId ? { ...t, state: "stopped", status: "stopped" } : t,
            );
            emitHostState();
          }
          return null;
        }
        case "host_github_recovery":
          publishReady = true;
          return { remoteHost: "github.com", gitHubStatus: "notSignedIn", usesSSH: false, blocker: "signed_out" };
        case "host_share_review":
          if (search.get("hostrun") === "refused") throw { reason: "review_needs_capture" };
          return { board: "abc23045-0f31-4242-8f57-9e76b6233c22", version: "b80e221a-a755-4c31-bb6c-18913e8b82fd" };
        case "host_continue_with_guidance": {
          const run = "ab9e451f-f116-46d2-b8c8-149768b7029b";
          hostTasks = hostTasks.map(t => t.task === a.task ? { ...t, run, state: "executing", status: "applying", files: 0 } : t);
          emitHostState();
          return { run, attempt: 2 };
        }
        case "host_final_message":
          return search.get("hostrun") === "question" ? { text: [
            "There’s no `src/` folder in this project, so I stopped before writing the map.",
            "", "Should `docs/file-map.md` map these instead?", "", "- `app/`: the web app", "- `packages/`: the shared code",
          ].join("\n") } : { text: [
            "Capped webhook retries at **5** and added full jitter to the delay.", "",
            "- `src/billing/webhooks.ts`: the backoff starts at 2 seconds and doubles up to 60",
            "- `tests/billing/webhooks.test.ts`: covers the cap and the idempotency key", "",
            "I didn’t run the integration suite: it needs the sandbox fixture server.",
          ].join("\n") };
        case "host_publish_preflight":
          return publishReady
            ? { remoteHost: "github.com", gitHubStatus: "ready", usesSSH: false, blocker: null }
            : { remoteHost: "github.com", gitHubStatus: "notSignedIn", usesSSH: false, blocker: "signed_out" };
        default:
          return { ok: true };
      }
    },
    { shouldMockEvents: true },
  );
  return scenario;
}

/** Seeds the threads the preview shows. */
export async function seedPreview(store: Store, scenario: string) {
  if (new URLSearchParams(location.search).get("setup") === "1") store.openSetup();
  await seedScenario(store, scenario);
  void seedLive(store);
  // &pages=one|several|split|menu|projects|closing|find|quote|beside|none: a project's own terminals, as tabs of the strip.
  void playProjectTerminals(store);
  // &web=empty|page|linked|menu|refused: a browser tab of the strip.
  void playBrowserTabs(store);
  // &machines=: another machine over SSH, its sheet and its terminals.
  void playMachines(store);
  // &remote=: agents on another Mac over SSH, the machine's page and a request there.
  void playRemote(store);
  // The sidebar, on any of them: `&page=tasks|automations|needsyou` opens that page, `&more=1` opens More's menu, `&sidebar=hidden` hides the sidebar as ⌃⌘S does.
  const place = new URLSearchParams(location.search);
  if (place.get("checklist") === "restored") store.setChecklistShown(true);
  const page = place.get("page");
  if (page === "tasks" || page === "automations") store.show({ kind: page });
  if (page === "needsyou") store.show({ kind: "asks" });
  // `&page=new` opens New request. `&history=back` puts a page (Usage) just behind the place shown, so Back goes there;
  // `&history=both` puts another (Needs you) ahead of it too, so Forward goes somewhere as well.
  if (page === "new") store.show({ kind: "new" });
  const history = place.get("history");
  if (history === "back" || history === "both") {
    const here = store.get().view;
    store.show(here.kind === "usage" ? { kind: "tasks" } : { kind: "usage" });
    store.show(here);
    if (history === "both") {
      store.show(here.kind === "asks" ? { kind: "tasks" } : { kind: "asks" });
      store.goBack();
    }
  }
  const press = (selector: string) => {
    const target = document.querySelector<HTMLElement>(selector);
    if (target) target.click();
    else requestAnimationFrame(() => press(selector));
  };
  // `&tr=page&press=change` opens the request's change for review; `&press=handover` starts handing its next step to
  // the first teammate listed (teamReview.ts).
  if (place.get("tr") === "page" && place.get("press") === "change") press('li[aria-label="Changes for review"] button[aria-expanded]');
  if (place.get("tr") === "page" && place.get("press") === "handover") {
    press('summary[aria-label="Hand over the next step"]');
    press('details:has(> summary[aria-label="Hand over the next step"]) [role="menuitem"]');
  }
  if (place.get("more") === "1") press('nav[aria-label="Sidebar"] summary[aria-label="More"]');
  if (place.get("sidebar") === "hidden") press('button[aria-label="Toggle sidebar"]');
  if (place.get("fold") === "open") {
    const { folders, cloudFolders } = requestTree(store.get());
    for (const folder of [...folders, ...cloudFolders]) store.setMoreOpen(folder.id, true);
  }
  void seedSteer(store);
  void seedChatPower(store);
  void seedEveryday(store);
  void seedGoals(store);
  void scenePages(store);
  void seedNight(store);
  void seedPlaces(store);
  void seedLearn(store);
  void seedAgentsRuntime(store);
  openIssuePreview();
  openReplyPreview();
  void seedAttachments(store);
  void seedVoice();
  void seedPanel(store);
  seedComfort(store);
  void seedFiles(store);
  void seedLaneControls(store);
  void seedAiReview(store);
  void seedWalkthrough(store);
  // `&restart=ask` opens Restart engine's confirmation, as Restart now… does while agents work; `&restart=failed` restarts and fails.
  const restart = new URLSearchParams(location.search).get("restart");
  if (restart === "ask" || restart === "failed") store.askRestartEngine();
  if (restart === "failed") void store.restartEngine();
}

async function seedScenario(store: Store, scenario: string) {
  openComputers();
  if (scenario === "firstrun") {
    if (new URLSearchParams(location.search).get("account") !== "1") store.useLocally();
    // `&section=account`: Settings › Account, signed out.
    if (new URLSearchParams(location.search).get("section") === "account") store.show({ kind: "settings", section: "account" });
    // `&open=needsyou`: Needs you with nothing waiting.
    if (new URLSearchParams(location.search).get("open") === "needsyou") store.show({ kind: "asks" });
    unfoldOtherAgents();
    // `&measure=1`: from Needs you back to New request, timed to its first paint on <html data-paint-ms>, as
    // preview/pages.ts times Tasks and Automations.
    if (new URLSearchParams(location.search).get("measure") === "1") {
      store.show({ kind: "asks" });
      setTimeout(() => {
        const start = performance.now();
        store.show({ kind: "new" });
        requestAnimationFrame(() => setTimeout(() => {
          document.documentElement.dataset.paintMs = (performance.now() - start).toFixed(1);
        }, 0));
      }, 1500);
    }
    return;
  }
  if (scenario === "restored") {
    seedRestored(store);
    return;
  }
  seedNotes(store);
  if (scenario === "across") {
    seedAcross(store);
    return;
  }
  if (scenario === "race") {
    seedRace(store);
    return;
  }
  if (scenario === "coordinator") {
    seedCoordinator(store);
    return;
  }
  if (scenario === "workspaces") {
    await seedWorkspaces(store);
    return;
  }
  if (scenario === "realdata") {
    await seedRealData(store);
    return;
  }
  if (scenario === "demo") {
    await seedDemo(store, { play, task, refunds: REFUNDS_ASK, chart: { ask: CHART_ASK, steps: revenueChart() }, states: seedStates });
    return;
  }
  if (scenario === "hosting" || scenario === "move") {
    await store.loadTeams();
    const view = new URLSearchParams(location.search).get("view");
    if (view === "settings") store.show({ kind: "hosting" });
    else if (view === "run" || (scenario === "move" && !new URLSearchParams(location.search).has("asked"))) store.show({ kind: "hosted", id: HOST_TASK_ID });
    else store.show({ kind: "asks" });
    const result = new URLSearchParams(location.search).get("hostrun");
    const run = store.get().host.live.tasks.find(task => task.id === HOST_TASK_ID);
    if (run && (result === "shared" || result === "refused")) await store.hostGuidance.act(run, "share");
    return;
  }
  if (scenario === "work") {
    store.show({ kind: "work" });
    const title = openedTeamRequest();
    if (title) {
      await store.loadWork();
      const item = store.get().work.items.find((candidate) => candidate.title === title);
      if (item) store.openWork(item);
      if (item) await openSlackResult(store.slack, item.id);
    }
    return;
  }
  if (scenario === "computers") {
    await seedComputers(store);
    return;
  }
  if (scenario === "bots") {
    await store.loadTeams();
    if (triggersPreviewMode()) {
      await applyCloudEnvPreview(store);
      return;
    }
    store.show({ kind: "bots" });
    await seedBots(store);
    return;
  }
  if (scenario === "cloudenv-new") {
    await store.loadTeams();
    store.show({ kind: "new" });
    setTimeout(() => {
      const hostBtn = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("This Mac") || b.textContent?.includes("This computer"));
      hostBtn?.click();
      setTimeout(() => {
        const cloudItem = [...document.querySelectorAll<HTMLElement>("[role='menuitem'], [role='option'], button")].find((el) => el.textContent?.includes("Cloud"));
        cloudItem?.click();
      }, 120);
    }, 220);
    return;
  }
  if (scenario === "localbots") {
    await seedLocalBots(store);
    return;
  }
  if (scenario === "usage") {
    await seedUsage(store);
    // `&settings=accounts`: Settings › AI accounts over the same reported usage.
    if (new URLSearchParams(location.search).get("settings") === "accounts") store.show({ kind: "settings", section: "accounts" });
    return;
  }
  if (scenario === "tasks" || scenario === "automations") {
    await seedPages(store, scenario);
    return;
  }
  if (scenario === "memory") {
    await store.loadTeams();
    store.show({ kind: "memory", share: "11111111-1111-4111-8111-111111111111", project: PROJ_WEB });
    return;
  }
  if (scenario === "teamsetup") {
    await store.loadTeams();
    store.show({ kind: "settings", section: "team" });
    return;
  }
  if (scenario === "teamthread") {
    await store.loadTeams();
    if (new URLSearchParams(location.search).has("compose")) return;
    await store.startThread(projects[0]!, "Make the revenue chart use the new chart tokens instead of hard-coded colors", "alwaysAsk");
    return;
  }
  if (scenario === "settings") {
    const section = new URLSearchParams(location.search).get("section");
    if (section === "connectors" && !store.get().account?.signedIn) store.useLocally();
    // Old names open their pages too: `teams` is the account's page.
    store.show({ kind: "settings", section: section === "teams" ? "account" : section === "shortcuts" || section === "agents" || section === "accounts" || section === "projects" || section === "hosting" ||
      section === "connectors" || section === "slack" || section === "account" || section === "profile" || section === "about" || section === "licences" || section === "team" ? section : "general" });
    if (section === "connectors") openPreviewCard();
    // `&q=…`: the settings search, typed.
    const typed = new URLSearchParams(location.search).get("q");
    if (typed) setTimeout(() => {
      const field = document.querySelector<HTMLInputElement>("input[aria-label='Search settings']");
      if (!field) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, typed);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, 300);
    if (section === "agents") unfoldOtherAgents();
    if (section === "about" && new URLSearchParams(location.search).get("diag") === "1") {
      setTimeout(() => {
        const readButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Read");
        readButton?.click();
      }, 200);
    }
    if (teamPeoplePreview()) void showTeamPeopleState(store);
    if (section === "team" && new URLSearchParams(location.search).has("cloudenv")) {
      setTimeout(() => {
        const heading = [...document.querySelectorAll<HTMLElement>("h2")].find((h) => h.textContent?.includes("Cloud environment"));
        heading?.scrollIntoView({ block: "start" });
      }, 250);
    }
    return;
  }
  if (scenario === "cloudplan" || scenario === "team") {
    await store.loadTeams();
    const webTeam = store.get().teamProjects[0];
    if (!webTeam) return;
    await store.startCloud(
      webTeam,
      "Switch billing webhook retries to capped exponential backoff and add idempotency tests.",
      { model: "", cap: "200", plan: true },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    const requestId = store.get().order[0];
    if (!requestId) return;
    const params = new URLSearchParams(location.search);
    if (params.get("stage") === "approve") return;
    await store.approveCloudPlan(requestId, webTeam, {
      agents: {
        "webhook-api": { backend: "claude-code", model: "claude-sonnet-5-5", cap: "250" },
        "retry-tests": { backend: "claude-code", model: "claude-haiku-5-5", cap: "200" },
      },
    });
    return;
  }
  if (scenario === "cloud" || scenario === "cloudreview") {
    await store.loadTeams();
    const webTeam = store.get().teamProjects[0];
    if (webTeam) {
      await store.startCloud(
        webTeam,
        "Switch billing webhook retries to capped exponential backoff and add idempotency tests.",
        { model: "claude-sonnet-5-5", cap: "200", plan: false },
      );
      const id = store.get().order[0];
      if (scenario === "cloudreview" && id) await store.review(id);
      if (new URLSearchParams(location.search).get("open") === "pull" && id) await seedCloudPull(store, id);
      playCloudTerminal(store);
    }
    return;
  }
  const web = projects[0]!;
  if (scenario === "laneplan") return seedLanePlan(store, web, REFUNDS_ASK, play, task);
  if (scenario === "agents") {
    const params = new URLSearchParams(location.search);
    const stage = params.get("stage");
    await store.refreshAgents(true);
    if (stage !== "plan" && stage !== "lanes") {
      // The picker, open, as the person sees it after choosing it.
      setTimeout(() => {
        document.querySelector<HTMLDetailsElement>("details:has(> summary[aria-label^='Agent'])")?.setAttribute("open", "");
        if (params.get("others") === "1") document.querySelector<HTMLButtonElement>("button[aria-expanded='false']")?.click();
      }, 300);
      return;
    }
    const id = await store.startRequest(web, "Let support refund part of an EU order. Pick items or an amount, recompute VAT and email a credit note. Keep full refunds working as they do today.", "alwaysAsk");
    const proposal = store.get().requests[id]?.proposal;
    const slugs = proposal?.status === "planned" ? proposal.agents.map((agent) => agent.slug) : [];
    if (stage === "plan") {
      if (slugs[1]) store.chooseLaneAgent(id, slugs[1], { agent: "gemini", model: null });
      return;
    }
    // Gemini CLI on the dialog (it reads and edits), Codex on the tests (they run a command).
    if (slugs[1]) store.chooseLaneAgent(id, slugs[1], { agent: "gemini", model: null });
    if (slugs[2]) store.chooseLaneAgent(id, slugs[2], { agent: "codex", model: null });
    await store.approveRequest(id);
    return;
  }
  if (scenario === "conversation") return playConversation(store, web);
  if (["plan", "lanes", "refused", "review", "environment"].includes(scenario)) {
    const search0 = new URLSearchParams(location.search);
    const notify = scenario === "lanes" && new URLSearchParams(location.search).get("notify") === "1";
    if (notify) previewNotices(store);
    // `?preview=review&start=pull|branch`: the lanes start from a pull request or a branch (StartPoint, startPoint.ts).
    const startWord = scenario === "review" ? search0.get("start") : null;
    const start: StartPoint | undefined = startWord === "pull" ? { kind: "pull", number: 412, oid: "4f2a9c1e".repeat(5) }
      : startWord === "branch" ? { kind: "branch", reference: "refs/remotes/origin/release/2026-12" } : undefined;
    const starting = store.startRequest(web, LONG_ASKS[search0.get("ask") ?? ""] ?? REFUNDS_ASK, search0.get("mode") === "auto" ? "auto" : "alwaysAsk",
      true, undefined, undefined, start);
    // Shown while it plans, too.
    if (scenario === "refused") return;
    const id = await starting;
    // The plan and its lanes are mixed by default, as the planner would choose: Gemini CLI on the dialog (it reads and
    // edits), Codex on the VAT tests (they run a command), Claude Code on the rest. The engine also lists agents it
    // doesn't run (OpenCode, Aider), which never become a lane. `&agents=claude` keeps all four on Claude Code.
    if ((scenario === "plan" || scenario === "lanes") && search0.get("agents") !== "claude") {
      await store.refreshAgents(true);
      const proposal = store.get().requests[id]?.proposal;
      const slugs = proposal?.status === "planned" ? proposal.agents.map((agent) => agent.slug) : [];
      if (slugs[1]) store.chooseLaneAgent(id, slugs[1], { agent: "gemini", model: null });
      if (slugs[2]) store.chooseLaneAgent(id, slugs[2], { agent: "codex", model: null });
    }
    if (scenario === "review") {
      await store.approveRequest(id);
      if (await oneFailed(store, id, search0.get("app"), task)) return;
      const lanes = store.get().requests[id]!.lanes;
      const threads = lanes.map((lane) => lane.threadId);
      if (revertScene()) seedReverts(threads, toolChanges);
      lanes.forEach(({ threadId: thread }, index) => {
        const { result, file } = (search0.has("tools") || revertScene() ? toolChanges : standardChanges)[index]!;
        if (search0.has("tools")) store.notification("thread.filesWritten", { thread, paths: [file.path] });
        store.notification("thread.activity", { thread, kind: "narration", text: result });
        if (revertScene() && index === 1) seedSecondTurn(store, thread);
        store.notification("thread.task", {
          thread, ...task("needsReview", { task: thread, state: "readyForReview", files: 1, added: file.added, removed: file.removed }),
        });
      });
      store.follow(id, lanes[1]!.threadId);
      if (search0.has("app")) {
        const words = [
          "Support can pick items or type an amount, and the refund goes to the card the order was paid with.",
          "The refund dialog now has two choices:\n\n- **Items**, with a quantity for each\n- **Amount**, up to what is left to refund",
          "VAT is worked out again for the refunded part only, for every EU rate we charge.",
          "The customer gets a credit note by email with the refunded items and the new total.",
        ];
        lanes.forEach(({ threadId: thread }, index) => store.notification("thread.activity", { thread, kind: "narration", text: words[index % words.length] }));
        const port = 41_010, thread = lanes[1]!.threadId;
        store.environment.known(thread);
        store.notification("environment.state", { thread, state: "running", port, preview: `http://127.0.0.1:${port}` });
        const settling = store.apps.settled(id);
        if (search0.get("app") === "stopped") void store.apps.stop(id);
        await settling;
        return;
      }
      if (search0.get("comments") === "1") seedComments(store, lanes[1]!.threadId);
      if (search0.get("diff") === "base") store.checkpoints.setScope(lanes[1]!.threadId, "base");
      if (revertScene()) await Promise.all(threads.map((thread) => store.checkpoints.load(thread)));
      await store.review(id);
      if (revertScene() === "all") await revertAll(store, threads, task("needsReview", { state: "readyForReview" }));
      // `&panel=git`: the finished request's Git panel instead of its Review.
      if (search0.get("panel") === "git") {
        if (search0.get("newest") === "published") await store.publish(id);
        store.closeReview();
      }
      if (search0.get("get") === "1") setTimeout(() => void store.bases.get(id), 600);
    }
    if (scenario === "lanes" || scenario === "environment") {
      await store.approveRequest(id);
      const dialog = store.get().requests[id]?.lanes[1];
      if (scenario === "environment" && dialog?.started) store.follow(id, dialog.threadId);
      if (scenario === "environment") void seedPreviewWindow(store, id);
      if (scenario === "environment") void seedBrowser(store, id);
      const params = new URLSearchParams(location.search);
      if (params.get("newest") === "waiting") setTimeout(() => void store.bases.get(id), 600);
      if (params.get("newest") === "menu") setTimeout(() => document.querySelector<HTMLElement>("summary[aria-label='Request actions']")?.click(), 900);
      // &open=lane opens the followed agent on the right; &tab=raw its raw view, &tab=terminal a scripted terminal.
      const followed = store.get().requests[id]?.followed;
      if (followed && params.get("open") === "lane") rightPanel.open(followed);
      if (followed && params.get("tab") === "raw") laneView.setTab(followed, "Raw");
      if (followed && params.get("tab") === "terminal") {
        laneView.takeTheWheel(followed);
        void playTerminalScenario(followed);
      }
      const first = store.get().requests[id]?.lanes[0]?.threadId;
      if (first && params.get("turns") === "1") {
        store.follow(id, first);
        await playTurns(store, first, params.get("rewind"), params.get("diff"));
      }
      if (notify) {
        const review = await store.startThread(web, "Add tests for the filters on the reports page", "auto");
        play(review, [
          [300, "thread.task", task("applying", { title: "Filter tests for the reports page" })],
          [900, "thread.task", task("needsReview", { title: "Filter tests for the reports page", state: "readyForReview", files: 1, added: 24 })],
        ]);
        const failing = await store.startThread(web, "Make the revenue chart use the new chart tokens", "auto");
        play(failing, [
          [300, "thread.task", task("applying", { title: "Revenue chart uses the new tokens" })],
          [1300, "thread.task", task("failed", { title: "Revenue chart uses the new tokens", failure: { code: "agentExited", message: "The agent stopped." } })],
        ]);
        store.show({ kind: "thread", id });
      }
    }
    return;
  }
  if (scenario === "needsyou") {
    // One of each kind that waits on the person: a question, a plan, a review and a request for this Mac.
    await store.loadTeams();
    const done = await store.startThread(web, "Add tests for the filters on the reports page", "auto");
    play(done, [
      [10, "thread.task", task("needsReview", { title: "Filter tests for the reports page", state: "readyForReview", files: 1, added: 24, removed: 0 })],
    ]);
    const asking = await store.startThread(web, "Install vitest and move the chart tests to it", "alwaysAsk");
    play(asking, [
      [30, "thread.task", task("applying", { title: "Move chart tests to vitest" })],
      [60, "thread.question", { question: "q1", summary: "Claude Code wants to run `pnpm add -D vitest`", reason: "Always Ask asks before every command that changes the project.", offersAlwaysAllow: true }],
      [70, "thread.task", task("applying", { title: "Move chart tests to vitest", state: "awaitingPermission", attention: "permission" })],
    ]);
    await store.startRequest(web, "Let support refund part of an EU order. Pick items or an amount, recompute VAT and email a credit note. Keep full refunds working as they do today.", "alwaysAsk");
    store.show({ kind: "asks" });
    return;
  }
  if (scenario === "markdown") return seedMarkdown(store, web);
  if (scenario === "longstream") return seedLongStream(store, web);
  if (scenario !== "threads") return;
  if (new URLSearchParams(location.search).has("finished")) {
    const id = await store.startThread(web, "Check which filters the reports page supports", "auto");
    store.notification("thread.activity", { thread: id, kind: "narration", text: "The reports page supports date and status filters." });
    store.notification("thread.task", { thread: id, ...task("needsReview", { state: "readyForReview", files: 0 }) });
    return;
  }
  // `&states=1`: three more requests that failed, stopped and finished, so the tree shows every state's shape.
  if (new URLSearchParams(location.search).has("states")) await seedStates(store, web);
  const done = await store.startThread(web, "Add tests for the filters on the reports page", "auto");
  play(done, [
    [10, "thread.activity", { kind: "narration", text: "Added tests for the date and status filters." }],
    [20, "thread.task", task("needsReview", { title: "Filter tests for the reports page", state: "readyForReview", files: 1, added: 24, removed: 0 })],
  ]);
  const asking = await store.startThread(web, "Install vitest and move the chart tests to it", "alwaysAsk");
  play(asking, [
    [30, "thread.task", task("applying", { title: "Move chart tests to vitest" })],
    [60, "thread.activity", { kind: "narration", text: "I'll add vitest as a dev dependency first." }],
    [90, "thread.question", { question: "q1", summary: "Claude Code wants to run `pnpm add -D vitest`", reason: "Always Ask asks before every command that changes the project.", offersAlwaysAllow: true }],
    [100, "thread.task", task("applying", { title: "Move chart tests to vitest", state: "awaitingPermission", attention: "permission" })],
  ]);
  const running = await store.startThread(web, CHART_ASK, "auto");
  play(running, revenueChart());
  // &tab=terminal: the single agent's terminal, beside its conversation and composer (&terminals=…: preview/terminal.ts).
  if (new URLSearchParams(location.search).get("tab") === "terminal") {
    laneView.takeTheWheel(running);
    void playTerminalScenario(running);
  }
}

/** The threads scenario's failed, stopped and finished requests (`&states=1`; the demo starts them too). */
async function seedStates(store: Store, web: Parameters<Store["startThread"]>[0]) {
  const failed = await store.startThread(web, "Bump the date library and fix what breaks", "auto");
  play(failed, [[10, "thread.task", task("failed", { title: "Bump the date library", state: "failed" })]]);
  const stopped = await store.startThread(web, "Rename the reports route to insights", "auto");
  play(stopped, [[10, "thread.task", task("stopped", { title: "Rename the reports route", state: "cancelled" })]]);
  const finished = await store.startThread(web, "Check which filters the reports page supports", "auto");
  play(finished, [
    [10, "thread.activity", { kind: "narration", text: "The reports page supports date and status filters." }],
    [20, "thread.task", task("needsReview", { state: "readyForReview", files: 0 })],
  ]);
}

const REFUNDS_ASK = "Let support refund part of an EU order. Pick items or an amount, recompute VAT and email a credit note. Keep full refunds working as they do today.";
const CHART_ASK = "Make the revenue chart use the new chart tokens instead of hard-coded colors";

const CHART_TOKENS = `--- a/src/theme/tokens.ts
+++ b/src/theme/tokens.ts
@@ -18,4 +18,8 @@
   danger: "var(--vx-danger)",
   success: "var(--vx-success)",
+  chart: {
+    revenue: "var(--vx-chart-1)",
+    refunds: "var(--vx-chart-2)",
+  },
 } as const
 
`;
const CHART_COLOURS = `--- a/src/charts/RevenueChart.tsx
+++ b/src/charts/RevenueChart.tsx
@@ -31,6 +31,6 @@
       <XAxis dataKey="month" />
-      <Bar dataKey="revenue" fill="#1F5FD6" />
-      <Bar dataKey="refunds" fill="#D6451F" />
+      <Bar dataKey="revenue" fill={tokens.chart.revenue} />
+      <Bar dataKey="refunds" fill={tokens.chart.refunds} />
     </BarChart>
   )
 }
`;
const CHART_TYPES = `> acme-web@4.2.0 typecheck
> tsc --noEmit

src/charts/RevenueChart.test.tsx:14:38 - error TS2339: Property 'blue' does not exist on type 'Tokens'.

14   expect(bar).toHaveAttribute("fill", tokens.blue)
                                                ~~~~

Found 1 error in src/charts/RevenueChart.test.tsx:14
 ELIFECYCLE  Command failed with exit code 2.`;

/** The threads scenario's working request: the agent reads, edits, is refused a git write and runs the tests. */
function revenueChart(): Step[] {
  return [
    [40, "thread.task", task("applying", { title: "Revenue chart uses the new tokens" })],
    [80, "thread.activity", { kind: "narration", text: "I'll look at how the chart picks its colors, then switch it to the theme's chart tokens." }],
    [120, "thread.activity", { kind: "tool", id: "t1", text: "Read src/charts/RevenueChart.tsx" }],
    [130, "thread.activity", { kind: "toolDecided", id: "t1", allowed: true, text: "" }],
    [140, "thread.activity", { kind: "toolFinished", id: "t1", succeeded: true }],
    [160, "thread.activity", { kind: "tool", id: "t2", text: "Search src" }],
    [165, "thread.activity", { kind: "detail", id: "t2", search: { pattern: "#1F5FD6" } }],
    [170, "thread.activity", { kind: "toolFinished", id: "t2", succeeded: true }],
    [200, "thread.activity", { kind: "narration", text: "The colors are hard-coded in two places. src/theme/tokens.ts has no chart tokens yet, so I'll add them there and use them in the chart." }],
    [240, "thread.activity", { kind: "tool", id: "t3", text: "Edit src/theme/tokens.ts" }],
    [250, "thread.activity", { kind: "toolFinished", id: "t3", succeeded: true }],
    [255, "thread.activity", { kind: "detail", id: "t3", files: [{ path: "src/theme/tokens.ts", change: "modified", added: 4, removed: 0, diff: CHART_TOKENS }] }],
    [270, "thread.activity", { kind: "tool", id: "t4", text: "Edit src/charts/RevenueChart.tsx" }],
    [280, "thread.activity", { kind: "toolFinished", id: "t4", succeeded: true }],
    [285, "thread.activity", { kind: "detail", id: "t4", files: [{ path: "src/charts/RevenueChart.tsx", change: "modified", added: 2, removed: 2, diff: CHART_COLOURS }] }],
    [287, "thread.activity", { kind: "tool", id: "t4b", text: "Run pnpm typecheck" }],
    [288, "thread.activity", { kind: "toolFinished", id: "t4b", succeeded: false, durationMs: 3900 }],
    [289, "thread.activity", { kind: "detail", id: "t4b", output: { exitCode: 2, text: CHART_TYPES } }],
    [300, "thread.activity", { kind: "tool", id: "t5", text: "Run git stash" }],
    [310, "thread.activity", { kind: "toolDecided", id: "t5", allowed: false, text: "Agents never write git outside Publish." }],
    [330, "thread.filesWritten", { paths: ["src/theme/tokens.ts", "src/charts/RevenueChart.tsx", "src/charts/RevenueChart.test.tsx"] }],
    [360, "thread.activity", { kind: "tool", id: "t6", text: "Run pnpm test charts" }],
    [370, "thread.task", task("applying", { title: "Revenue chart uses the new tokens", files: 3, added: 40, removed: 4 })],
  ];
}

/** Settings › Teams' states that need a press (teamPeople.ts): a row's question open, or an invitation just sent. */
async function showTeamPeopleState(store: Store) {
  const search = new URLSearchParams(location.search);
  const asking = search.get("asking");
  const until = async (find: () => Element | null) => {
    for (let tries = 0; tries < 50; tries++) {
      const found = find();
      if (found) return found as HTMLElement;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    return null;
  };
  const pick = async (picker: string, choice: string) => {
    (await until(() => document.querySelector(`button[aria-label='${picker}']`)))?.click();
    (await until(() => [...document.querySelectorAll("[role='option']")].find((each) => each.textContent?.trim() === choice) ?? null))?.click();
  };
  const form = await until(() => document.querySelector("form[aria-label^='Invite to']"));
  if (search.get("sent") === "1") await store.teamPeople.invite("11111111-1111-4111-8111-111111111111", "noor@example.test", "viewer");
  // &fill=editor: an address typed, a role picked and Invite pressed, as a person would.
  const fill = search.get("fill");
  if (form && (fill === "editor" || fill === "commenter" || fill === "viewer")) {
    const field = form.querySelector<HTMLInputElement>("input[aria-label='Email address']")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "noor@example.test");
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await pick("Role", fill[0]!.toUpperCase() + fill.slice(1));
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    (form as HTMLFormElement).requestSubmit();
  }
  if (asking === "remove") (await until(() => document.querySelector("button[aria-label='Remove Jun Ortiz']")))?.click();
  if (asking === "role") await pick("Jun Ortiz’s role", "Commenter");
  // &scroll=invite|pending|members: that group in view.
  const scroll = search.get("scroll");
  const heading = scroll === "invite" ? "Invite" : scroll === "pending" ? "Pending invites" : scroll === "members" ? "Members" : null;
  if (heading) {
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    [...document.querySelectorAll("h2")].find((each) => each.firstChild?.textContent === heading)?.scrollIntoView({ block: "start" });
  }
}
