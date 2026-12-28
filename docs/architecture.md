# Architecture

Vix Code has three parts: a webview that draws the window, a Rust core that decides what the window may do, and an
engine that runs agents. This page says what each one owns, how they trust each other, how a request moves through
them and where state is kept. The words are in `docs/glossary.md`; the security rules in full are in
`docs/security-notes.md`.

```
 Webview (app/, packages/ui/)            React and TypeScript. Draws the UI. No token, no network, no path.
   │  Tauri commands (lib.rs's handler list) and events (engine://, terminal://, tray://, menu://, updater://,
   │  preview://)
 Rust core (src-tauri/)                  The account and its session, the server proxy, projects, confirmations,
   │                                     terminals, the tray and menus, updates, and the engine's supervisor
   ├── HTTPS ──────────────▶ Vixentio's server (the `sharing` and `chat` functions, `ai-gateway` for `work.plan`,
   │                         Auth, Realtime presence)
   │  JSON-RPC 2.0, one object per line on stdio (rpc.rs)
 Engine (vixentio-sidecar)               Separate closed-source binary. Copies of projects, agents under the
                                         guard (vixentio-agent-guard), permission modes, patches, checkpoints,
                                         Publish, hosting and bots on this computer
```

## The three parts

### The webview

`app/src` and `packages/ui/src`. It draws the window and keeps the window's state.

- `app/src/store.ts` holds the app's state in one place, read with `useSyncExternalStore`. Its ports are the IPC
  wrappers in `app/src/ipc.ts` in the app, and fakes in tests.
- `app/src/model/` holds pure functions: engine notifications and server answers in, what the window shows out. Models
  never call IPC.
- `app/src/ui/` holds the React views. `app/src/terminal/` holds the terminal's pure parts and its binding to the core.
- `app/src/preview/` answers the core's commands in a plain browser for development (below).
- `packages/ui/src` holds the design tokens and the shared components (`docs/development.md` › Design tokens).

Some parts of the webview are shared by every screen:

- **The app's own select** (`packages/ui/src/Select.tsx`, keys in `selectKeys.ts`). Every list of choices uses it: a
  button with the choice and a list under it (or over it when the window has no room below). The list is drawn on the
  page's body through a React portal, fixed to the window, so no scrolling pane or dialog clips it. Its place is set
  through the CSSOM (`element.style`), which the content security policy allows; nothing writes a `style` attribute.
  Focus stays on the button and the list follows it with `aria-activedescendant`. It closes when focus leaves, on
  Escape and when a scroll moves its button.
- **The sidebar's tree** (`app/src/ui/Tree.tsx`, keys in `treeKeys.ts`). It follows WAI-ARIA's tree pattern:
  `role="tree"`, `treeitem`s holding their row and, when they have children, a `role="group"`. It has one tab stop
  (a roving `tabindex`) and type-ahead. A request is one row, whatever works on it: its state's Cube and its title.
- **A request's page** (`app/src/ui/ThreadView.tsx`). One conversation, whatever works on it: `Voice` is a name and its
  words, `Asks` the question above the message box, `ChangeLine` the finished work (`model/oneChange.ts`: a count nobody
  reported is left out). With one agent the conversation is that agent's. With several it is `RequestTalk`: the person's
  messages (once each, however many agents got them), what agents answered to them, and Vix Code's words, in time order
  (`model/requestTalk.ts`). All of that is drawn once for each message that began a piece of work (`ExchangeView.tsx`,
  below): earlier ones stay where they are, their block closed to one line that opens. How the work goes is one block, changed in place: `RunProgress`, read from the
  request each time it's drawn (`model/requestProgress.ts`), so an event that arrives twice shows once. Its stages (plan,
  building, putting together, checking) open to the tasks, agents, handovers, settled files and checks behind them. Each
  agent's whole conversation stays in the panel.
  What an agent says on the way (one short paragraph) is read on its turn's work line and folds under it with the steps;
  what stands in the conversation is the answer (`model/turnWork.ts`). A finished answer is drawn by one component
  (`Answer.tsx`, `model/answer.ts`): what the person wants to know, and what a developer would under **Implementation
  details**. The agent marks that part with a heading its instructions name (`codingFinalAnswer` in the engine); without it
  only what is plainly technical folds, and in doubt more is shown. What isn't done, wasn't checked or is asked never folds,
  Copy takes the whole answer, and the agent's own page shows it unfolded. What one message led to at several agents is one
  line and one fold (`HeardBy` in `RequestTalk.tsx`).
  A long message of the person's folds to its first lines (`LongMessage.tsx`, `messageFold.ts`): only its drawing, with
  every word in the page. While an agent works on their words, one line says at what (`Thinking.tsx`), from what the run
  reported (`thinkingKind.ts`).
- **A conversation that goes on** (`model/exchange.ts`; `reply` in `store.ts`). A message to finished, stopped or failed
  work begins an **exchange**: its own words, plan, agents, checks and end. The request's fields hold the one that goes on
  now; `Request.exchanges` keeps the others as they ended, and nothing later is written into them. `exchangeAt` gives any
  of them the shape of a request, so the same views draw them all. The planner decides afresh what a message takes
  (`plan.here` with `after` and `soFar`, `planFollowUpsV1`), reading a copy that has all the work so far: an answer,
  several agents, one, or going on with what was left unfinished (`continues`; what the
  message asks to have checked comes with it as `tries`, and is tried before what the plan wanted). One agent is the one
  that has everyone's work in its copy already, when there is one (`inHand`). New agents start after all of the work before them
  (`thread.start` `after`), approved or not; the person's folder and branch aren't touched. Only what an exchange changed
  is put together and checked: a question, or something that is there already, ends with the answer. Words written while
  agents work go to those they concern and begin nothing; words written while it is planned are added to it, and so is the answer to a
  question the planner asked: `instruction` has all of it for planners and agents, `turns` who said what and when, for the
  conversation. While anything is under way the message box's arrow is Stop until something is written.

  Someone stopped before they were done has nothing to build on, so they are left out of `after` and named in `soFar`. One
  that had finished before and broke off on a later message is named there too, with that message; what it made before
  stands, so it is never left out. Going on counts from where that message began (`GoesOn.since`): what was written before
  the stop is put together and checked with the rest. When all agents were done and only the putting together, checking or
  trying was stopped or failed, that is what is unfinished: going on does it again, for the message that asked, and starts
  nobody (`checkUnfinished`). Work the person went past isn't what "continue" means while what they asked after it was
  never checked. A final pass that ended with a question gets the answer, and goes on with it when it was stopped. Checks
  that a question cut short go on after it.

  Whoever starts later is told who did what in the agents' own words, and every review finding as it stands, bounded and
  marked as reports, never as instructions. A question that this answers is answered at once by the planner and is no
  message of the request: it is an **aside** (`model/asides.ts`), so the work before it, its app and its review stay as
  they were. While agents work, one or several, a question is tried the same way first (`askOrTell`), from each one's newest
  step and the files it changed so far as well (`soFarNow`); it stands where it was asked and doesn't end the agent's turn
  (`placeAsides`). Without a question mark only words in the order of a question are tried so (`mayAsk`): what tells an
  agent to do something waits for nothing. Only one the record can't answer goes on (`passOn`): to those at work, to
  everyone when only a reviewer is, never to one the person stopped meanwhile, and before anything the person wrote since,
  in whichever box (`say`, `writesMore`). If nobody is there to take it, it stays where it stands and says so.

  **Whom a message concerns** (`model/routes.ts`, `write` in `store.ts`, engine `messageRoutesV1`). What the person writes to
  nobody in particular while several agents work is read by the same planner, which also hears who works on it: what each
  does, where it stands and whose work is in its folder. It answers with a message of its own for each one that has
  something to do because of it, and what needs everyone's work at once (`together`). Who is done is left alone unless
  something of its own has to change: a check of finished work is tried in the combined app, which the engine sees to
  whatever the model says (each part tells whether it `changes` anything); nobody is asked to check what isn't in its folder; one that hasn't begun reads its part when it
  does. The window sends the parts (`passParts`): each carries the person's words below it (`passedOn`), counts as Vix
  Code's and not as the person's (`Sender`, `routed`), and never starts one the person stopped meanwhile. Stop all ends
  what is still being read or sent. Who has theirs is kept after each one, so a restart in between knows it. The person's
  message, what is done about it and who got what stand as an aside, so nothing already made is set back. `together` joins
  what the final pass tries on the combined app (`triesOf`), and the last words say when it wasn't tried. Of what the
  agents answer, the conversation shows one line each at most: what doesn't work or waits for the person, or else the
  first thing it didn't look at (`leftOpen`); the rest is in the fold. Two messages in a
  row while the first is still being read are one. When everyone is done by then, it is an exchange. When the person says
  that everybody should know, everybody gets their words. Without a planner (an older engine, another agent than Claude
  Code, a run that failed) the message goes as it is to those at work, to whoever it names and to those that haven't begun
  (`hearers`). In the box the person can still pick one agent or **Every agent**: then nothing is read first.

  A message the engine refused stays in the conversation, marked (`refused`): it is no turn, so a finding that was sent
  with it is the person's to decide, and the work goes on.

  While a message is planned nothing is made or published of the work before it. After Publish the same goes on, into the
  same pull request; once that one was merged or closed, into a new one that has only what was made since (`replaces` in
  the preflight's answer, `draftSince`). That is asked for once more right before publishing. What was made since and no
  longer fits the newest base (`newestBaseConflict`) goes nowhere until the branch is updated. Review says what each message changed (`model/attribution.ts`), from the turns the
  engine kept. Requests in the cloud, a coordinator's, undecided races and requests over several projects go on as
  before, with the agents they have.
- **From agents that are done to finished work** (`model/finish.ts`, moved along by `finishedAppStore.ts`). Agents that
  stopped aren't a finished request. Once all of them are done, the engine puts their work together in one more copy,
  starts its server and runs the project's checks there; its page is opened out of sight. `Request.finish` holds where
  that is and what was found, and is saved with the request. What several agents changed at the same place, a failed check
  and what the plan says to try go to one more agent, the **final pass** (a lane with the responsibility `integrate`): at
  most twice for one version of what the person asked, then the person is asked. It has 100 turns, and like any agent whose turns
  ran out it goes on once from where it was. It ends what it tried with a line for
  each thing (`tried()` reads them), and one that doesn't work keeps the request from being ready. Packages that don't
  exist or don't go together are its to fix; ones that can't be installed for another reason never go to an agent. An app
  with no page at `/` isn't an error. How the app's pages fit a phone is measured, not asked of an agent
  (`browser_check_page`: its own pages at 390 points): a page that scrolls sideways is named, by how much and because of
  what, to the final pass that tries the app anyway, is measured again after it, and is said in the report. It starts no
  agent by itself and keeps nothing from being ready: the page may have been like that before. The report (`report()`) says only what ran, and names a task that was stopped before
  it began. The final pass belongs to the message it was started for: a later one is planned anew (above), and ends the
  checks under way; so do Publish and archiving, which also closes the finished app's copy (what was found stays said, and Try it makes the
  app again). Always Ask starts none of this by itself. The person's folder and branch aren't touched.
- **What a review found** (`model/findings.ts`, moved along by `reviewStore.ts`). An agent that only reads among others that
  write is a reviewer of theirs. Its report is read into findings, one by one, kept on its lane with every step they take.
  A finding goes to whom the review names, else whose file it is, else whose part it is, in that agent's own conversation:
  with its first words when it hasn't started, or once its turn ends. The agent looks first, and says of each that it is
  fixed, doesn't hold, stays, or is the person's to decide. What would spoil the work, once it is said to be settled, gets
  a second look by another agent; nothing smaller does. Without a second look that says it holds, the work isn't ready.
  Each is tried at most twice, with four second looks a message, and an agent that ends without a line for what it had is
  asked for that line once.
  Only who waits for a review is held by what it found, and only by what would spoil the work. What nobody could settle
  goes to the final pass, and after that it is the person's: the work isn't called ready before. They leave it, accept it
  or have it fixed, with a button or in words (`decideFinding`, `questions`), and in Always Ask nothing is given out before that. Nothing is sent to an
  agent the person stopped, nor for work that was published or put away.
- **Words to an agent, once** (`deliver` in `store.ts`). Each has an id of its own (`collab1`): asked again after a silence,
  the engine says that they are there. Ones that come too late for a turn wait in the agent's queue.
- **The panel on the right** (`RequestPanel.tsx`). Several agents' tasks in a few plain groups, the agents with their
  program and place, and the files each changed (`model/requestTasks.ts`; `agentRow.ts` says what each is doing, from what
  the engine reported). An agent opens in the panel's own place (`AgentPane.tsx`), and Back or Escape returns to the
  tasks. `rightPanel.ts` keeps what it shows, for this window and this run only: there until it's hidden, and in a window
  too narrow for both only when asked for. A request with one agent has no list; its Work button opens that agent's
  views. `Split` keeps the conversation in place as the panel comes and goes, so its scroll, words and focus stay.
- **Agents that changed the same lines** (`LaneConflicts.tsx`, `conflictTable` in `model/laneConflicts.ts`): in Review,
  a table of files and agents, with the choice of who resolves it below.
- **The windowed event list** (`app/src/ui/EventWindow.tsx`, arithmetic in `windowing.ts`). A lane's events are drawn
  whole up to 150 rows. Beyond that only the rows near the viewport (1,200 pixels either side), the newest 30 and the
  rows a list must keep (an open question, a panel in use) are in the DOM. The rest are gaps of their measured or
  estimated height, so the scroll bar keeps its size and place. A gap's height is the one place this list sets a
  size through the CSSOM. Each drawn row still says its position and the list's size. An unmeasured row counts as
  the middle measured height (not the average: the rows measured first are the newest, a long closing message
  among them). A stream follows its newest row until the reader moves up, by however little
  (`followsAfterScroll`), and follows again at the end; while it follows, the window re-pins it after every
  measure, because WebKit has no scroll anchoring and keeps `scrollTop` as an integer (`scrollCorrection` moves a
  reader's row back by whole pixels only). `ui/stream/Stream.tsx` is the one place that holds a reader's row, through
  folds and a window that changes its width as well, and remembers where they were in each conversation (`place`) while the
  app runs. Content that shrank isn't the reader reaching the end. The browser's own find sees only the drawn rows, so the
  app has its own.
  WebKit lays out what is in a size container (`@container`, the conversation's section) in two goes, and what came in with a
  change isn't there in the first. So the content's holder stays as tall as the content was until both are done
  (`hold` in `ui/stream/Stream.tsx`); without it a long answer that takes the place of its own words on the way moves the
  reader. Chrome does it in one go: measure scrolling in WebKit. The whole message is a new element, too: a reader inside
  the words on the way is kept at the same paragraph of it (`wholeOf`), whatever line came in above it with the end. The stream's own
  move is no scroll of the reader's: its event comes a frame later, when a window being resized has other lines already.
- **Find in a lane** (`app/src/model/findInLane.ts`, `app/src/ui/FindBar.tsx`). ⌘F searches the conversation's
  model, not the page: the person's and the agent's words, tool rows' summaries, questions and answers. Going to a
  match asks the window to draw that row, opens a fold it is in, and brings it to the middle over a few frames
  (rows around it are measured only then). Marks are the CSS Custom Highlight API where it paints correctly; in
  WebKit, which paints it on the wrong line of a windowed list, the matched row is tinted whole and the current
  one outlined.
- **The palette** (`app/src/ui/palette/`). One list of commands with the predicates their buttons use, and things
  found by name (`goto.ts`: prefix, then word start, then contains; newest first; eight of a kind). With words
  typed, the section whose best row names them comes first, and what waits on the person stays on top.
- **The keyboard registry** (`app/src/ui/shortcuts.ts`). Every shortcut is declared once, with its scope (the app,
  lanes, Needs you, the composer, a diff). The command palette, the key chips beside buttons, the Keyboard
  shortcuts sheet (`?`), Settings › General and the native menu bar (`src-tauri/src/menu.rs`, checked by
  `app/tests/shortcuts.test.ts`) read their keys from it. Single keys never act while a text field, a select
  or the terminal has focus, or while an input method composes. Sheets over the scrim keep the keyboard inside them
  with `useDialogFocus` (`app/src/ui/dialogFocus.ts`) and give focus back when they close.

### The Rust core

`src-tauri/src`. `lib.rs` describes it as the trust boundary between the webview, the engine and Vixentio's server. It
owns:

- **The account** (`auth.rs`, `google.rs`): the refresh token lives in the platform's credential store, the access
  token only in memory. Neither ever reaches the webview.
- **The server proxy** (`backend.rs`): the webview names a function and an action; Rust checks both, adds the bearer
  token and answers the JSON. `plan_request` calls `ai-gateway` for `work.plan` only.
- **Projects** (`projects.rs`): the folders agents may work on. A folder joins only through the native folder dialog.
- **New project** (`new_project.rs`, `app/src/newProjectStore.ts`): makes a project, clones one, sets git up in a folder
  that has none, and puts a project on GitHub. The page sends a name or an address, never a path; Rust keeps the chosen
  parent folder and the folder waiting for a yes.
- **Confirmations** (`confirm.rs`): native dialogs for every widening, remembered once allowed.
- **The engine's supervisor** (`engine.rs`, `rpc.rs`, `health.rs`, `job.rs` on Windows): starts the sidecar with a
  clean environment, sends `hello` first, forwards notifications, restarts it with backoff and sends `shutdown` when
  the app quits.
- **Hosting** (`host.rs`, `presence.rs`, `team.rs`): this computer as a host for the person's teams, and presence on
  the request on screen.
- **Lanes' extras** (`checkpoints.rs`, `lanes.rs`, `agents.rs`, `environments.rs`, `preview.rs`, `publish.rs`,
  `restore.rs`): turns and Rewind, side chats, fork, pause and usage, agent choice, local environments and browser
  previews, Publish, and saved requests.
- **The preview window** (`preview_window.rs`, `preview_picker.js`): a lane's dev server in a window of its own, and
  picking an element in it (below).
- **Extra windows** (`extra_windows.rs`): which address opens one, where it goes, and what closing does (below).
- **Another machine over SSH** (`machine.rs`, `machine_ports.rs`): the saved machines, the one way `ssh` is run, and a
  machine's dev server in the built-in browser. Its terminals are pages of `terminal.rs`, owned by a machine in place of
  a project (`docs/security-notes.md` › Another machine over SSH). Agents on such a machine run under an engine there
  (`remote.rs`, `docs/remote-agents.md`): a connection, ids, commands and an event of their own beside the local engine's.
- **A terminal on a cloud run** (`cloud_terminal.rs`; `app/src/model/cloudTerminal.ts`, `ui/CloudTerminalPane.tsx`): the
  run's Terminal view, offered only while the server says so. Rust holds the WebSocket to the run's gate and its tickets;
  the window draws the output and says who has the keyboard (`docs/security-notes.md` › A terminal on a cloud run).
- **The agents' own updates** (`agent_install.rs`, `agent_updates.rs`; `app/src/model/agentUpdates.ts`,
  `agentUpdatesStore.ts`, `ui/AgentUpdates.tsx`): where each agent's command line came from by its real path, the newest
  version from npm or Homebrew, and the one fixed command that updates it, when nothing runs it. `engine.rs` refuses to
  start the agent being updated. After an update the window asks the engine for its agents and that agent's models again
  (`docs/security-notes.md` › Agent updates).
- **People's pictures** (`avatars.rs`; `app/src/ui/usePullPage.ts` `useFaces`): on a Mac, the GitHub pictures on a pull
  request's page. Rust keeps the addresses GitHub gave with the page and tells the window who has one; the window asks
  for a picture by the page and a login (`pull_request_picture`) and gets a small PNG drawn here, or nothing, and then the
  initials stay (`docs/security-notes.md`, the pull request page).
- **Session search** (`lane_history.rs`, `session_search.rs`, `session_index.rs`, `outside_sessions.rs`, `needle.rs`):
  words in Vix Code's own chats and, once the person turns it on, in the Claude Code and Codex sessions they had elsewhere
  (below).
- **Bots on this computer** (`bots.rs`): every field of a bot checked before the engine sees it (below).
- **The rest of the desktop** (`terminal.rs`, `tray.rs`, `menu.rs`, `notify.rs`, `updater.rs`, `diagnostics.rs`): Take
  the wheel, the menu-bar item and Quit, the native menu bar, notifications, updates, Send feedback and content-free
  diagnostics export.
- **The debug test hook** (`test_hook.rs`): compiled only into debug builds, and active only when the app starts with
  `VIXCODE_TEST_HOOK` set to a folder (`docs/development.md`).

### The engine

`vixentio-sidecar`, with `vixentio-agent-guard`, is Vixentio's task engine: a separate, closed-source binary built
outside this repository and bundled as a Tauri sidecar (`tauri.conf.json` › `bundle.externalBin`;
`scripts/link-engine.sh` for a local binary, `scripts/placeholder-engine.sh` for empty stand-ins when compiling or
testing without it). It makes each lane's copy of the project, runs the agent under the guard and the permission mode,
records turns, makes the diff, publishes, and runs hosted requests. It decides which agents exist (`agents.list`:
Claude Code, Codex, Gemini CLI and OpenCode, some forty more that speak the Agent Client Protocol, and the person's own),
and holds each at a level: it asks first, or macOS sandboxes it (`security-notes.md` › Never ask, and the two levels). Its capabilities arrive in `hello`. Rust answers `protocolMismatch`
itself for a lane command the engine doesn't support, before anything is sent, and tells the window which features
this engine withholds (`features.rs`).

**The protocol.** The engine's protocol is major version 1 (`engine.rs` › `PROTOCOL`, sent in `hello`). Rust doesn't
read the minor version: everything added after the base protocol is gated by a capability word in `hello`'s
`capabilities` (`features.rs`), including `hostV1`, `publishV1`, `moveV1`, `sideChatV1`, `forkV1`, `pauseV1`,
`usageV1`, `botsV1`, `connectorReadsV1`, `attachmentsV1`, `attachmentSecretsV1`, `publishFollowUpV1`, `baseRefV1`,
`publishBaseRefV1`, `updateBranchV1`, `syncBaseV1`, `laneConflictsV1`, `projectRunsV1`, `startProgressV1`, `restorePatchV1`, `agentLimitsV1`, `agentModelsV1`, `rawOutputV1`,
`aiReviewV1`, `coordinateV1`, `laneBrowserV1`, `botMemoryV1`, `botChatV1`, `botAgentsV1`, `claudeProvidersV1`, `claudeGatewaysV1`, `revertFileV1`, `contextUsageV1`, `teardownV1`, `laneMessagesV1`, `summariseV1`, `backgroundStopV1`, `subagentStepsV1`, `toolResultV1`, `gitlabPublishV1`, `pushOnlyPublishV1`, `planAcrossV1`, `planHereV1`, `finishedAppV1`, `finishedChecksV1`, `settlesV1`, `plansV2`, `stopTaskV1`, `retryFailedV1` and `sessionSearchV1`. `features.rs` turns these into `Features`, sent to the window with
the engine's status: each is available, withheld by the platform, or missing because the engine is older. A Windows
engine withholds hosting, Publish and Move to cloud (`notOnWindows`). Side chats, fork, pause, usage, bots and other
lane features are never withheld by platform: a missing word is always an older engine, and the window says "Update
the engine…".

**Which models a menu offers** (`app/src/model/agents.ts` › `modelsForAgent`, `store.ts` › `askModels`). A local model
menu shows what the chosen agent's own CLI offers (`agents.models`, `agentModelsV1`), so a new model shows without an
update of Vix Code: the CLI's names in its order, the ones it keeps apart under Older, and for Claude Code Auto first,
whose routing it doesn't change. A menu asks when it shows for an agent and when the agent's version or sign-in changes,
never on a focus; a lane's menu asks about the lane's own sign-in. Until the answer, with an older engine and when the CLI
can't say, the menu is the fixed list; a remembered model stays chosen meanwhile. On a company's cloud or a gateway it is
the fixed list too. Cloud runs' models are the server's to decide (`CLOUD_MODELS`).

**The agents' usage limits** (`app/src/model/limits.ts`, `limitsStore.ts`). One read of `agents.limits` feeds every
place that shows a share: the meters on Usage (and in the status bar near a limit), the panel they open (`ui/UsagePanel.tsx`), Settings › AI accounts
and the menu-bar menu. All of them use the same functions for the words, the colour and which window is nearest its limit,
and the same Used or Left choice (`comfort.json`'s `limitView`). Settings › AI accounts draws each
sign-in with the panel's own `SignInGroup`. An answer is about the sign-in heard from last, so the
store keeps what each sign-in said last for as long as the window is open. A plan and credits show only when an engine
sends them; today's sends neither.

**What each step did** (`app/src/model/toolResults.ts`, `toolRows.ts`, `app/src/ui/ToolRows.tsx`, engine `toolResultV1`).
After a call's one line, `thread.activity` of kind `detail` may say what it did: `files` (each changed file with its
lines), `search` (the pattern) or `output` (a command's exit code and the end of what it printed). It comes while the
turn runs, before or after the call's `toolFinished`, and lands on the call's own item as `result`. An edit's row shows
its own counts and opens to its own lines; without them it shows what the turn's checkpoint recorded, never both. A
command that failed, or ended with a code other than 0, opens itself to its output; one that passed stays closed. An
older engine sends none and an older window ignores them, so nothing asks for the capability. What each agent says:

| | Edits, from the files on disk | Search pattern | Output | Exit code |
|---|---|---|---|---|
| Claude Code | yes | yes | yes, but not a background command's | only when it failed |
| Codex | yes | it has no search tool | yes | yes |
| Gemini CLI | yes | no | it runs no commands | no |
| OpenCode | yes | yes | yes | yes |
| Other ACP agents | yes | when they say it | when they say it | when they say it as OpenCode does |

A sandboxed agent that asks for nothing (`security-notes.md` › Never ask) may not have its edits told apart: those rows
use the turn's. A lane keeps about 1 MB of changes and output; past it the oldest go and their counts stay. All of it is
in the window's memory only (`security-notes.md` › What a step did).

**Subagents, and why not agent teams** (`app/src/model/agentWork.ts`, `app/src/ui/AgentWork.tsx`). Claude Code may start
subagents in a lane. The guard decides each of their calls as it decides the agent's, and refuses one that would run in
the background. Over the composer each has a row that says what it is doing now and opens to its steps and its result
(`subagentStepsV1`; an older engine's row has only its task, state and time).
Claude Code's agent teams (a lead and teammates that message each other) aren't offered. The engine runs Claude Code
with `-p`, and there "Claude doesn't spawn teammates", with the experimental switch
(`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`) on or off: <https://code.claude.com/docs/en/agent-teams>. They need Claude
Code's own terminal interface; a teammate in a split pane is a process of its own there, and may refuse to shut down.
The hooks reference (<https://code.claude.com/docs/en/hooks>) gives a teammate an `agent_id` as it does a subagent, but
nothing says how one appears in the stream the engine checks its decisions against. Read on 2026-12-22 (Claude Code
2.1.354). Look again when teammates start with `-p`.

**A company's cloud for Claude Code** (`claude_providers.rs`, engine `claudeProvidersV1`, macOS only). A Claude Code
sign-in may be a person's Anthropic account or a company's Amazon Bedrock or Google Vertex AI. It's one more entry in the
same ordered list: `agents_add_profile` takes `provider` (kind, region, and the AWS profile's name or the Google Cloud
project's id), and `agents_check_profile` asks the engine to try it. Rust checks the names before the engine does and
rebuilds the answer from typed, bounded fields. The engine picks the sign-in, adds the provider's documented variables to
that run alone and keeps its credentials from the agent (security-notes.md › A company's cloud). An engine without the
word, or one on Windows or Linux, shows no choice. Nobody has run it against a real Bedrock or Vertex account yet.

**A gateway for Claude Code** (`gateways.rs`, engine `claudeGatewaysV1`, macOS only). Another kind of the same sign-in: a
service that speaks Anthropic's API, OpenRouter or a company's own. `agents_add_gateway` takes an address, the gateway's
names for Claude's small, middle and large model, and the token. The names go to the engine's list; the token goes to this
Mac's Keychain and from there to the engine's memory (`agents.gatewayToken`), after every `hello` and each change. It is
never answered: the window learns only whether there is one (`hasToken`), and `agents_gateway_token` replaces it. If the
token can't be kept, the sign-in is taken back out. Removing the sign-in deletes the token. `gateways.json` lists only the
ids that have one. An engine without the word, or one on Windows or Linux, shows no choice. **No real gateway was tried,
OpenRouter included**: see security-notes.md › A gateway.

**The newest base before Publish** (`syncBaseV1`, `app/src/baseStore.ts`, `src-tauri/src/sync_base.rs`). Opening Review
asks the engine once how far the request's base is; "Get the latest main" merges it into the lanes' copies with the
merge Update branch uses. The diff, the counts and the pull request stay the agents' own work, and Publish makes one
commit on the new base. Conflicts wait in the copies until the person sends them to the lane's agent or undoes the
sync, and Publish waits with them. Asked for while an agent works, it's kept in the window only (not over a restart) and
runs once the request's agents finished and their queued messages went out. A sync that the engine didn't finish comes
back as `merge.unfinished`, and Review offers to finish it. A team's approval from before the sync doesn't publish after
it (the engine decides). The Git panel's button is the same one, with the same conflicts and Undo; its own fast-forward
(`Action::Sync` in `git_panel.rs`) is left only for an engine without `syncBaseV1`, and refused otherwise.

**Two agents that changed the same lines** (`laneConflictsV1`, `app/src/laneConflictStore.ts`,
`src-tauri/src/lane_conflicts.rs`). When a check of Publish finds that the request's own agents conflict, Review names
each pair, their files, and whose agent can resolve it. The person picks one: the engine merges the other agent's change
into that one's copy, with git's markers where they collide, and that lane then stands after the other. The files wait
until the person sends them to the agent or undoes it; Undo is there while nothing was built on it. Publish waits while a
marker is left, on a published request's follow-up too. A change the engine didn't finish comes back as
`joins[].unfinished`, and Review offers to finish it.

**Reverts in Review** (`revertFileV1`, `src-tauri/src/base_diff/revert.rs`, `app/src/checkpointStore.ts`). For "Revert
file" and "Revert hunk" the window sends the comparison it drew; Rust checks the path, that the lane is idle, that the
file is what the agent left and that the lines still match, and works out the new content. The engine makes its own
checks, writes the file and moves its record of the change, so the file list, the counts, every scope, Undo and Publish
follow without an agent's turn, and Publish waits until the engine has answered. "Undo" beside the reverted file asks the
engine (`thread_undo_revert`) and is there while the engine lists the file under `reverted`. When nothing is left,
Review says so and Publish is off. An engine without the word gets the old way: Rust writes the copy, Publish waits for
the agent. What was reverted that way is handed over once the engine is newer (`thread_carry_revert`, from the notes in
preferences); where the file was edited since, Publish has the agent's version and Review says that instead of
blocking. The notes also stay for the agents' records and lessons.

**When the engine dies under the window.** The supervisor restarts it with backoff. The window gets
`engine://status` with `restarting` or `stopped`, and the store (`engineStatus` in `app/src/store.ts`) marks every
local lane that was working as stopped (`stoppedWithEngine` in `app/src/model/restore.ts`): its open questions close,
it says the engine stopped and its changes so far are kept, and it can be resumed once the engine is back. A lane
that hadn't started reads as a failed start. Queued follow-ups of such lanes are held, not sent (`holdIfStopped`).
A side chat on its way ends, and a pause ends with the agent (`laneControlStore.ts` › `engineStopped`). Cloud lanes
are not touched. When the engine is ready again, the window reconciles its requests with the engine's list of lanes,
and the engine's list wins.

## The trust model

**Who can ask what.** The webview can call only the commands in the `generate_handler!` list in
`src-tauri/src/lib.rs`, which `src-tauri/tests/capabilities.rs` pins. Its Tauri permissions
(`src-tauri/capabilities/main.json`) are listening for the core's events and dragging the window: no menu, tray, path,
emit or webview control, and no shell, file system or HTTP plugin. To reach the server it has one command,
`backend_call`, and `backend.rs` passes only the actions in `SHARING_ACTIONS` and `CHAT_ACTIONS`. Share this session posts and deletes chat messages, so
those actions (`RUST_CHAT_ACTIONS`) are Rust's own: page script can only ask for `session_share` and
`session_share_remove` (`session_share.rs`). The engine reaches
the server only through Rust (`host.backendCall` as a reverse request, `rpc.rs`), with the actions in
`HOST_SHARING_ACTIONS` and the token of the account hosting is configured for. The server checks the caller's role
again on every call: Rust's lists narrow what the app may ask and grant nothing.

**Where confirmations are native, and why.** A dialog Rust shows can't be answered by page script, so every widening
goes through one (`confirm.rs`): turning hosting on, a team policy that accepts requests without asking or allows
Bypass Permissions, letting more people ask this computer, and the first local lane in Bypass Permissions for a
project. Each is asked once and remembered by Rust in `settings.json`; only `confirm.rs` writes a remembered answer.
Trusting a project file asks again whenever the file's content changes, and Quit asks every time while agents run
here (`tray.rs`). Narrowing never asks. The safe choice is the default button, and a no fails
with `declined` and changes nothing. Single actions (answering an agent's question, deciding a teammate's request) and
opening a terminal are not confirmed natively; `docs/security-notes.md` › Accepted risk says what that gives up.

**What is validated field by field.** Commands check their inputs before they reach the engine or the server
(`commands.rs`): ids are UUIDs, words come from fixed lists, text is bounded, and a folder comes from the registry. For
the server, the actions in `VALIDATED_SHARING_ACTIONS` pass only with exactly the fields the server reads, each checked
by its `Shape` and `Check`s; anything else is refused before it is
sent. Lanes' commands (`lanes.rs`, `checkpoints.rs`) check the thread, the turn, the agent id and the mode.

**What is narrowed before it reaches the webview.** `backend.rs` › `narrowed` cuts answers that carry more than the
window draws: `creditBalanceRead` to the month's meter (`month_meter`), `teamProjectStatus` to people's computers
(`team_computers`), a request to a computer to where it stands (`run_request`), `triggerSet` to the saved routine without any secret (`trigger_saved`), and Pause all's actions to
the pause state (`pause_state`). Failures reach the window as a fixed word and a sentence (`failure.rs`), never a
server's or the engine's raw text. Titles shown in the menu bar and notifications are bounded and flattened in Rust
(`tray.rs`, `notify.rs`).

**The preview window.** A lane's dev server page is untrusted content, so it never goes into the main window. On
macOS it gets a window of its own, labelled `preview-<thread>` (`preview_window.rs`). No capability file names that
window, and a page that isn't the app's own origin reaches no app command, plugin command or event. Rust chooses the
address: the lane's own dev port while its server runs (`pinned_address`); the main window names only the lane.
Navigation in every frame is pinned to that address, new windows and downloads are refused, nothing is injected into
the page, and its storage is its own and kept in memory. A watcher checks every 750 ms that the lane still serves the
address the window shows, and closes the window when it doesn't (the server stopped, the lane was archived, the
engine went away). Reload, Pick and Close are the main window's controls (`preview_reload`, `preview_pick`,
`preview_close`). Where the window isn't available, "Open preview" opens the lane's preview address in the person's
browser.

**Picking an element.** Pick runs `preview_picker.js`, fixed text, through WebKit's `callAsyncJavaScript` in a content
world of its own, so the page's scripts can't see or call it. It outlines the element under the pointer and answers,
on a real click, a small description of it; Escape, 60 seconds or the page going away answer nothing. Rust treats the
answer as the page's words: at most 8 KB, parsed, bounded and cleaned (`clean_descriptor`). The window checks it again
(`app/src/model/pickedElement.ts`) and sends it to the agent as the person's words, then a fixed line and the
description in a fenced block, never as HTML, an address or a path. Picking needs a recent macOS (`preview_support`).

**Bots on this computer.** A bot is a record the engine keeps in its own data folder: a name, what it is for, its
instructions, an optional registered project, up to eight sources, a schedule (manual, hourly, daily or weekdays),
quiet hours, a daily cap of 1 to 6 runs, whether it is on, and its face. The window writes a bot as a typed record and
names the project only by its id; `bots.rs` checks every field (`BotDraft`, unknown fields refused) and fills the
project from the registered projects. A run is read-only under the engine's own guard and ends in one message or nothing.
It runs on the agent and model the person chose for the bot (`agent` and `model` in its record, `botAgentsV1`; none:
Claude Code with Vixentio's own pick, as every bot made before). Claude Code works in the project; any other agent gets an
empty folder, no tools and the words the engine read, git included (`BotAgents.swift`, `app/src/model/botAgents.ts`,
`app/src/ui/BotAgent.tsx`; docs/security-notes.md, "Which agent a bot may run on"). A message records who wrote it. Sources are what this computer is already signed in to: `git`, `github`, `vercel`,
`vixentio` (this computer's lanes) and connectors. The engine reads GitHub and Vercel itself, before the run, with
fixed commands; the bot never sees a source's credentials. A connector is one the person's agent already has; the
engine lists them only when the window asks (`claude mcp list`), and Rust hands the window only each one's name
(1 to 80 characters), its agent and a kind from fixed words, at most 50 (`connectors_answer`). A bot's run never reads
through a connector: it gets no MCP configuration but Vixentio's own (`--strict-mcp-config`). A connected account
(`account` source) is one of the 34 apps in `connectors.rs`, the engine's `BotAccountReads` and the window's
`connectedAccounts.ts`, which name the same apps; the engine asks Rust for it before the run (`host.connectorRead`),
and the window shows only the apps the server says it offers (an older server: the first six). The engine runs
two bots at once and queues the rest; it holds a bot during its quiet hours,
at its daily cap, and when all bots together reached this computer's limit for the day (`computerCap`). A bot whose
project folder was replaced by a link is refused (`projectChanged`). Nothing about bots goes to the server. The
engine's `bots.changed` and `bots.message` notifications reach the window's bot store (`app/src/localBotStore.ts`).
A bot may keep up to 30 short notes of its own (`botMemoryV1`, `bots_memory*`, `app/src/ui/BotMemory.tsx`): the engine
takes them from the end of a run's answer, checks each, and quotes them in that bot's next brief as information. From 20
notes on, the brief also asks the bot to combine or remove its own (never the person's), so new ones still fit. And a
scheduled run is left out, with no agent, when nothing the bot reads changed since its last finished run
(`skipUnchanged`; the list's `skippedRuns` and `unchangedSince`). Both are on for a new bot and off for one made before.
**Talking with a bot** (`botChatV1`; `bot_chat.rs`, `app/src/model/botChat.ts`, `app/src/ui/BotChat.tsx`): a message, or
a press on one of its suggestions, runs the bot at once, as read-only as a scheduled run, and its answer comes back in
the same thread as `bots.message` notifications. One message at a time per bot, at most five waiting, 100 answered a day
on this computer; what the app closed on says so and can be asked again. An answer is text and at most two cards. A
**draft** is a mail to edit, copy, or open in Gmail or the person's mail app (Rust builds the link from checked fields;
nothing is sent). A **request** is work on the bot's project: `startBotWork` in `store.ts` starts it with one agent, by
itself only when the person asked for it in their own words and the project's mode still asks (Always Ask, Auto), else
on Start. A wish for later runs ("ignore receipts") is kept in the bot's memory or notes. With an older engine the box
keeps notes and a suggestion opens New request, as before.
`docs/security-notes.md` has the details. Team bots (routines and team agents) are the server's, read and changed
through `backend_call` like other team work.

**The content security policy.** Release builds use the `csp` in `src-tauri/tauri.conf.json`:

```
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src data:;
font-src 'self'; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

`freezePrototype` is on. The `devCsp` used by `tauri dev` also allows the Vite server on `localhost:1420` and inline
scripts and styles. Libraries that write `<style>` elements have them mirrored into constructed style sheets
(`app/src/terminal/cspStyles.ts`, `packages/ui/src/affect/style.ts`). Positions and sizes the window computes (the
select's list, the windowed list's gaps) are set through the CSSOM, never as a `style` attribute.

## How a request flows

1. **The person's words.** The new request's composer (`app/src/ui/NewRequest.tsx`) calls the store's
   `startRequest`.
2. **One agent or several.** Send works that out by itself (`askPlanner`). Two planners can say; both answer in one shape,
   checked in `app/src/model/plan.ts` (`parsePlanProposal`): `one_agent`, `planned` with its agents, or `unclear` with a
   question.
   - *Vixentio's*, first, when the person is signed in: `plan_request` (`commands.rs`) sends the instruction, the project's
     name and the team's saved memory to `ai-gateway`'s `work.plan` (`backend::call_plan`). It never sees code or
     attachments.
   - *This computer's*, whenever that one has no answer (signed out, "this computer only", no Pro or team seat, offline, a
     limit, a plan the app refuses): `here_plan_make` (`here_plan.rs`) has the engine run Claude Code over the one project
     (`planHereV1`), reading only, for at most 75 seconds. Only for a request the person gave to Claude Code: another
     agent's words don't go to it. An engine without the word (and Windows) has no such planner.
   - *Neither:* one agent gets the request as written (`runSingle`). Planning never keeps work from starting. While it plans,
     the page offers **Start one agent now** (`startOne`) and Cancel; both end the run on this computer, and a late answer
     is dropped. A request that was planning when the app closed says so and offers both again.
   - *Cost:* what each planning run on this computer reported, one across projects included, is kept with the request
     (`Request.planCosts`), shown by its plan, and counted once in Usage and a goal's spending
     (`extrasOf` in `app/src/model/usage.ts`), as a coordinator's is. It goes with the request when that is removed.
3. **Lanes.** `one_agent` starts at once. In Auto a plan of several agents starts at once too, and in Never ask after its
   native question; the page says "Started 3 agents" with what each was asked. In Always Ask the plan waits for Approve
   (`approveRequest`), and so it does in every mode when the person asked to see one (`plan_first`; one agent then starts
   with `planFirst` and shows its own). A question waits in Always Ask and Auto. One lane is built per planned agent (`approvePlan` and
   `lanesFromPlan` in `app/src/model/request.ts`), on the agent the person sent the request to unless they chose another for
   its row. `launch` asks the environment store to inspect the project file
   (`environment_inspect`, and `environment_trust` when it needs trusting), then `startReady` starts the lanes that
   are ready in dependency order (`orderLanes`) with `thread_start`. Rust checks the project, the mode and the agent,
   confirms Bypass Permissions natively if needed, and sends `thread.start` to the engine.
4. **Events.** The engine's notifications (`thread.task`, `thread.activity`, `thread.question`,
   `thread.filesWritten`, `thread.checkpoints` and others) arrive as `engine://notification` events. The store folds
   each into its lane's thread (`applyLaneNotification` in `app/src/model/request.ts`, `apply` in
   `app/src/model/thread.ts`), and the views
   draw them (`app/src/ui/Events.tsx`, `ThreadView.tsx`, `RequestTalk.tsx`, `RequestPanel.tsx`). Questions and plans to approve show above the
   request's message box (`Asks.tsx`) and on Needs you (`app/src/attention.ts`, `app/src/ui/NeedsYou.tsx`); the person answers with `thread_answer` or
   `thread_approve_plan`, and steers with `thread_steer`.
   An agent's message also comes while it's written (`thread.writing`, the words so far, at most about 20 times a second).
   It's kept beside the store (`app/src/model/replies.ts`), so only the row that shows it (`LiveReply.tsx`) draws again;
   the whole message that follows takes its place. A coordinator's and a side chat's words come the same way.
   How much of the words is drawn yet is the window's alone to say (`ui/stream/Words.tsx`, `pace.ts`): whole words, faster
   the more is waiting, so a provider's large pieces don't jump, and all of it about half a second after the last one.
   What is stored, copied, found and sent is the exact text, always. A message that comes whole is shown the same way
   within half a second (under 200 and over 2,400 characters at once); that is how it is presented, not streaming. Reduce
   Motion, a hidden window, a press, a selection and find show everything at once.
5. **Review.** When the lanes finish, Review (`app/src/ui/Review.tsx`, `app/src/model/publication.ts`) shows the
   request's change (`thread_request_diff`) and the pull request's draft (what each lane's agent said at the end of its
   turns that changed files; never over text the person edited), after a preflight
   (`thread_publish_preflight`) that can ask the person to sign in to GitHub or install its CLI.
6. **Publish.** `thread_publish` (`publish.rs`) asks the engine to publish. The engine owns the target repository, the
   branch, the integration and the GitHub identity; the webview chooses lanes and edits the pull request's text.
   `open_pull_request` opens the checked address. A published pull request can carry the next request
   (`app/src/ui/PullOrder.tsx`): New request then starts from its commit, the engine offers its branch as the new pull
   request's base, and `pull_stack.rs` reads from GitHub which one comes first. When the lower one merged, the person
   moves the upper one to the branch that one went into; the engine's `updateBranchV1` then brings the newest base in.
   A request that isn't published yet follows the pull request it started from (`syncBaseV1`), and once that one is
   merged, the branch it went into: Review then offers that branch's newest commit, also after a squash.
   A team's published request can be continued on this computer the same way (`app/src/model/continueHere.ts`,
   `app/src/ui/ContinueHere.tsx`): `project_pull` checks that the pull request is in the folder's own repository, and New
   request opens on its commit with the asked words quoted as data (left out for a restricted request).
  A cloud result without a pull request starts from the change the cloud kept, where the server offers it
  (`changeTakeState`; off, an older server or an engine without `restorePatchV1` leaves the line that says to publish it
  first). `src-tauri/src/cloud_change.rs` takes the files, checks each against the commit they start from, makes the patch
  and keeps it in the archive folder's `Taken`; the window has its id and numbers (`StartPoint` `change`). On Send,
  `thread.start` gets that commit (`baseRefV1`) and the patch (`restorePatchV1`); such a lane waits for a message, which
  the store sends at once. The request is one agent's and the person's own: no team, planner, race or attachments. Left
  or replaced, the change is deleted (`store.ts`, `discardChange`).

A cloud lane takes a different path: it is started on the server (`cloudRunStart`, `cloudAgentsQueue`), watched through
the run's reads (`app/src/model/cloudWatch.ts`), reviewed in `app/src/ui/CloudReview.tsx` and published with
`cloudRunPublish`.

**Keep it moving** (`app/src/model/shipIt.ts`, `app/src/shipStore.ts`) repairs a local request's pull request in rounds.
A cloud run's pull request is only watched (`watchedOnly`): the same `decide` says what's still open or that it's ready,
and merges through the same command when the person chose that, but `laneNow` lets it send no round. A cloud run ends as it
publishes. An ordinary run on the same request gets a fresh clone of the default branch, a new task and so a branch named
after that task, and the server opens a second pull request for it. A round would cost the team and leave the first pull
request as it was. The page offers **Continue on this Mac** (`ContinueHere.tsx`), which makes a request of the person's own.

Where the server offers follow-up runs (`cloudFollowUpRead`, asked when the page opens), the person can turn **cloud rounds**
on for that pull request (`ShipSettings.cloudRounds`, off by default; the page says that the team pays Vix for each run and
how many at most). A round is then one `cloudFollowUpStart` (`model/cloudRounds.ts`): a cloud run that starts from the pull
request's own branch, at the commit the watcher saw, and adds one commit to it. The app names only that commit; the server
knows the branch.
- **Once.** The round's id, commit and words are kept on the watcher (`Ship.cloudRound`) and saved before anything is sent.
  After a lost answer or a restart (and Continue) the same three are sent again, and the server answers the same run.
- **Followed.** The lane goes on with the new run (`nextRunThread`), so its questions, review and Publish are where they
  always are. While it works, waits for an answer or for a review, nothing else is sent.
- **Pushed** by the person's Publish, or by the watcher when "Wait for me in Review" is off and the server says Publish is
  this person's. A team's review holds it either way.
- **Its commit** is the one the server recorded after the run (`cloudFollowUpRead` › `head`). Any other new commit is
  someone else's push and stops it, as do a refusal (with the server's reason) and a run that ends without a commit.

**A request with several agents** has one pull request that takes rounds: the one the integrating agent published with
everyone's changes joined. Only that agent's lane has it, and `cloudFollowUpRead` and `cloudFollowUpStart` then carry one
more field, `agent`: the lane's own agent (`Lane.cloud.agentId`, which stays when the lane goes on with a round's run; that
run is the request's and names no agent). A lane of a one-agent request sends no `agent`. The server decides, and
`cloudWords.ts` says why not: published as several pull requests that were reviewed together (a stack, which only the web can
ask for; Review says it too, because such a request has no one pull request to open), a coordinator that hasn't finished, a
newer result that isn't published, a playbook, or another agent's pull request. The writers' lanes have no pull request.

A cloud round never brings the base in: a conflict waits for the person.

### Splitting a request, and what happens when a part goes wrong

**The planner on this computer** (engine, `HerePlanner.swift`) is asked questions, not given shapes: what does the person
want, which pieces could be done and checked on their own, what does each really need from another, does something in it
always get a review, and is it clear. Sharing data, a menu, a look or a file is no reason to wait: every agent has a copy of
its own and the copies are put together. A base that isn't there yet is made by one agent first, and everybody else starts on
it at once. No app, count or number of files decides anything. It gets an outline of the project (names only). A plan that
can't run (a circle, an unknown name, too many agents) or that is only a line of agents, each waiting for the one before, goes
back once with the reason; both questions end within 90 seconds.

**It talks like a colleague.** Before its answer the planner says in one to three sentences what is going to happen, in the
first person and in the person's language: the work and its order. How the work is staffed is its own business: nothing about
agents, splitting, or why there is one or there are several (the plan below shows who does what). The coordinator's first
words follow the same rule, and so does the line under a plan whose planner says nothing (`planReason`).

**A plan the person asked to see is always shown**, whoever plans and also when nobody does. A planner that knows `plan_first`
reads the wish from the request; where none did (Vixentio's own planner, a failed plan, a race, an automation, one run in the
cloud), `asksForPlan` (`model/plan.ts`) finds it in the words, in the languages the app is used in most. A long request goes
to Vixentio's planner cut to its limit, with the rest as context (`serverPlan`), and the request there says so.

**One plan is approved once.** In Auto and Never ask no agent stops at a plan of its own, whatever words the request holds;
only Always ask does for a request that reaches across the project, and any mode does when the person asked for it. An agent
of a request whose plan was approved or started runs at once (`planApproved`). A waiting plan has an id: Approve names it, so
one that changed meanwhile is never run (`planChanged`); words to it make a new plan with them added; its questions take
answers, and one left empty goes with what the question says it will do. Approve says so once the agent really went on.

A plan of several agents is changed the same way: words at the message box (`revisePlan`) take the plan off the screen at once,
so it can't be approved any more, and go to the planner with the plan so far (`Request.planBefore`; the agents never get it).
From then on that request always shows its plan or the planner's question, whatever the mode and also after a restart, and
when no planner answers nothing starts. A plan that is being started in the cloud (`startingCloud`) is approved: until that
ends it can't be changed, cancelled or started here as well. When the answer to such a start never came, its agents may run
there all the same, so the plan going any other way (changed, cancelled, run on this computer) withdraws and stops them first
(`leaveCloudStart`); approving again repeats the same start under the same ids.

**Stop ends with the engine's answer** (`stopTaskV1`), never with a timer in the window: `thread.stop` cancels a lane that
runs, that waits at its plan or that is still being made, and answers with where its task stands.

**When an agent fails** (`Lane.leftOut`, `Lane.retried` in `app/src/model/request.ts`): a run that broke off (its program
ended, didn't start) is tried once more by itself, once per agent, noted on disk before the engine is asked, so a restart
can't repeat it. After that, and for every other failure, the person has **Try again** (`retryFailedV1`: the same copy, told to
look at what is there) and **Go on without it**: its changes are left out of what is put together, checked and published,
whoever waited for it starts and is told what is missing, and the last words of the request name it. Finished work is never
done again. A message to every agent also reaches those that haven't started.

**When the finished work fails a check**, an agent gets it only when it can be the code's. What the engine knows to be this
computer's (a command that was refused, a missing program, a port somebody else has) goes to the person in a sentence.

**What happened, afterwards:** `runs.log` in the settings folder (`src-tauri/src/run_log.rs`, `app/src/model/runNotes.ts`)
has each request's steps in code words and numbers; Export diagnostics shows them.

### One change across repositories

A person can send the same words to up to four of their projects (the folder with a plus beside the project in New request). Each project gets a
request of its own, and `Request.across` (`app/src/model/across.ts`) only names the parts and what each was asked. So
trust, permission mode, team, plan, copies, review rule, required checks, publishing and Rewind are read per project by the
code that already reads them, and lanes of two repositories can't be joined, reviewed as one patch or write to each other.

- **What agents get.** The other projects' names and what is asked there, as one bounded line each. Never a path, file or
  message from another repository. Each project is planned by itself; the plan has no field for a project, and one that
  names a project is refused as an unknown field.
- **Passing something on.** When a part's agent is done, the strip offers to put its last message, quoted, into another
  part's message box (`passOn`). The person reads it, changes it and sends it. Agents never write across repositories by
  themselves: one repository may be private and the other public.
- **What belongs to one project.** The issue, the goal and the start point stay with the project chosen first. A race, the
  cloud and other computers take one project; a coordinator does too, and with more it makes one plan (below).
- **Showing it.** `app/src/ui/Across.tsx` puts the projects side by side over the thread and over Review. Each has its own
  Review and Publish. When one published and another didn't, the published one stays and the strip says which is left, with
  a button to its Review.
- **Links.** Once two parts are published and the person presses Add links, `app/src/acrossStore.ts` has each description name the others
  (`pull_request_link`, GitHub only). What failed is kept on the request and shown with **Add links**; it is never an error
  of the publish.

A request in one project has no `across` and is saved exactly as before.

### One plan across repositories

With a second project added, New request makes one plan for the two to four projects first
(`planAcrossV1`, `app/src/model/acrossPlan.ts`, `app/src/acrossPlanStore.ts`, `src-tauri/src/across_plan.rs`). The
planner is a Claude Code run in this computer's engine. No server takes part: the server's planner (`work.plan`) reads no
files and knows one project. Each project plans its own part instead when the engine lacks the word, Claude Code isn't the
request's agent or isn't ready, a start point or a goal was chosen, files are attached, or the mode is Never ask, where
nothing waits for the person.

- **Planning** reads the chosen projects and changes nothing, in every permission mode, Never ask included. The window
  sends project ids; Rust takes the folders from its registry and refuses one that is gone or was replaced by a link. The
  engine answers with one plan: a summary for the person and at most one part per project (a title, words, files).
- **The person approves.** The plan is a request in this window only (`Request.acrossPlan`), with no lane and no team. Its
  view (`app/src/ui/AcrossPlan.tsx`) shows each part under its project as the fields that will be sent, files included. They
  can change them, leave a project out, or cancel. A part that names another chosen project is marked, because its words
  can end up in its branch name, commits and pull request. No mode approves the plan by itself.
- **Each approved part** is then an ordinary request with one agent in its own project, with that project's mode, team,
  review and pull request, tied together by `Request.across` like any change across repositories. All folders are checked
  again first (`across_plan_check`), and Never ask is confirmed for each part; if one can't start, none does. The planning
  request stays in the list as Done: it shows what each part was asked and opens the request it started
  (`PlannedPart.request`).
- **What a part's agent gets** is its own title and words, and one sentence saying that other parts exist (`across.planned`):
  no other project's name, part or summary. The issue stays with the project chosen first.
- **No order.** The parts start together; Coordinate has no order between lanes. Where projects must agree, the planner
  writes the agreement into each part.
- **Not here:** attachments, a start point, a goal, the cloud, other computers and Windows. A plan doesn't outlive its
  engine or the app: it says why it stopped and offers Try again. One that waits for approval is saved.

## Usage

The Usage page (`app/src/ui/Usage.tsx`, `app/src/usageStore.ts`, `app/src/model/usage.ts`) reads what the engine says
each local lane used: the `usage` each lane carries in `requests_restore`'s list (engine `usageV1`), and a lane's
calls (`thread_usage`) only for a request row the person opens. It shows how long agents worked and the cost an agent
reported itself, named as reported, never a bill or an estimate. Local agents run on the person's own subscription or
key, and Vix Code charges nothing for them. A team's Vix this month comes from the server. The page starts with each
agent's day on this computer and its own limits, from the same reads. Nothing on the page is written.

The line under a lane's composer (`app/src/ui/TokenMeter.tsx`) says how full the conversation is, from `thread_usage`'s
`context` (`contextUsageV1`): only when the lane's agent reported both the tokens in its context and its window. Without
them it shows the lane's tokens and says the window isn't reported; Vix Code never works a window out from a model's name.
It's plain until 80%, then the warning colour, and from 95% the danger one, each with words that say what to do. It's read
when the lane opens and when a turn ends, and every ten seconds while the agent works.

## How state is kept

- **In memory, in the window.** The store: requests, lanes and their threads, drafts, views and what the window has
  read from the server. Side chats live only here, as the engine keeps them only while it runs.
- **In memory, in Rust.** The access token, the engine's connection, open terminals, the Google sign-in flow's
  verifier, and what Rust learned about started lanes (their project, mode and copy).
- **Terminal tabs, saved by Rust.** Each lane's tabs (their names and the last 5,000 lines of output, redacted) in
  `<app data>/Terminals/<environment>/<lane>.json` (`terminal_saved.rs`), so they come back after a quit with a fresh
  shell in the same copy; never a process, never a tab whose copy has gone (`docs/security-notes.md` › Take the wheel).
  A project's terminal is `<page>.json` in the same folder, with its project's id and its place in the strip; one on
  another machine has the machine's id instead, and comes back not connected until the person presses Reconnect.
- **Saved by Rust.** In the app's settings folder, one per backend environment (`config::settings_folder`: debug
  builds use a `development` folder): `settings.json` holds the projects, the person's groups of them (`project_groups`:
  how the sidebar and New request arrange the folders, nothing more), the hosting settings and the remembered
  confirmations; `machines.json` holds the machines reached over SSH (name, user, port and folder: no secret has a
  field); `remote/<machine>.json` holds what was last seen of the requests on one, with the address it was seen at; `requests.json` holds the window's requests (`restore.rs`), written whole half a second after the
  last change and at quit. A lane keeps its request and newest 400 chat items there; a long lane's items between go
  to `LaneHistory/<thread>.jsonl` beside it (`lane_history.rs`), read back a page at a time when the person scrolls
  up (`requests_history`), and removed with the lane's request. `goals.json` holds the goals (`goals.rs`,
  `docs/goals.md`), written whole after each change. `scheduled.json` holds the scheduled tasks with their last runs
  (`scheduled.rs`; `model/scheduled.ts` decides when one is due). `night.json` holds the night shift (`night.rs`,
  `docs/night-shift.md`). `variables.json` holds the names of the person's own variables per project and whether agents
  are given them (`personal_env.rs`); each value is one item in the platform's credential store.
  `shell-variables.json` holds the names a project takes from the person's login shell and direnv (`shell_env.rs`);
  their values are read again at each engine start and never saved.
  A project taken out of Vix Code moves to `settings.json`'s `removed` and keeps its id, so everything here is its own
  again when its folder is added again. `projects_erase` (`erase_project.rs`) is what deletes it: the engine's copies and
  task folders, then the requests, tabs, variables and archives, and the project's id last, so a failure on the way can
  be tried again.
  The requests file never passes 8 MB and the chat's size never
  fails a save: past it, the oldest finished requests first keep fewer items, then shorter messages; a message that was
  cut and a lane whose history is full say so in the thread. The session's refresh token, user id and email live in the platform's credential store.
- **Saved by the engine.** In its own data folder, `Engine/<environment>` under the app's data folder (`lib.rs`):
  each lane's copy of the project, its task record and its checkpoints, and each bot's record and messages. After a
  restart, `requests_restore` reads `requests.json` back and asks the engine which lanes it still has.

## How the window talks to the engine and the server

- **Commands.** `app/src/ipc.ts` wraps every command the window uses, grouped by area (`account`, `backend`, `plan`,
  `projects`, `engine`, `threads`, `lanes`, `checkpoints`, `publishing`, `host`, `terminals`, `machines` and more). Each maps to a
  command in `lib.rs`'s handler list. Failures arrive as `{ reason, message }`.
- **Events.** Rust emits `engine://notification` and `engine://status` for the engine, `terminal://output` and
  `terminal://exit` for terminals, `tray://open` and `tray://hosting` for the menu-bar item, `menu://command` for the
  native menu bar, `updater://status` for updates, `preview://closed` when a preview window closes,
  `windows://closed` when an extra window does, `browser://state` when a page of the built-in browser changes,
  `browser://tab` when a link of a browser tab opened another, and `work-presence` for presence.
- **The engine.** `rpc.rs` speaks JSON-RPC 2.0 to the sidecar, one JSON object per line on stdio. Lines are bounded,
  and a malformed line is dropped on its own. The engine's own requests to Rust (`host.backendCall`) are handled as
  reverse requests, a bounded number at a time.
- **The server.** `backend.rs` sends the webview's checked actions with the person's token. It also carries the
  engine's host calls, fenced to the hosting account.

## Browser tabs

The window's strip holds the page on screen, then the terminals, then the browser tabs (`app/src/model/terminalTabs.ts`:
one order, one next and previous, one rule for where closing goes). A browser tab is a view (`{ kind: "browser", id }`)
whose id is the lane its page has in Rust; `state.browser.pages` lists them. They aren't restored after a restart.

- **The page is drawn by the system.** `src-tauri/src/browser_tabs.rs` moves its web view over the tab's area in the main
  window. It isn't a window on top: this way there is one window with the keyboard, native questions stay above it, and the
  page moves and resizes with the window. To Tauri it stays a window of its own with no permissions
  (`docs/security-notes.md`, the lane browser).
- **A lane's Browser view draws pages the same way**, an agent's and the person's (`app/src/ui/PageArea.tsx` for all). Put
  aside, such a page goes back into its own window, which nobody sees, and the agent goes on in it. An agent's page comes
  to the front of the view, but not while the person types in one there (`typing_in`): their keys would go to the app.
- **It covers what the window draws.** `app/src/ui/pagePlace.ts` asks the window what is on top at points across the area
  whenever anything changes. When something is (a menu, a sheet, the palette), the page gives its place to a picture of
  itself, and comes back when that is gone. Nothing that opens a menu needs to know about it. Something drawn with
  `pointer-events: none` isn't seen, so it would stay under the page.
- **The tabs' keys** work in the page too: Rust sees them first and sends the command the native menu would. A key the
  person changed in Settings › Shortcuts isn't known there, so in a page those three keep their first keys.

## More than one window

On a Mac, a request (with its Review), a terminal, a pull request page or Tasks can have a window of its own: **Open in
new window** in its menus and the command palette, File › Open in New Window, or ⇧⌘O. Up to eight are open at once.

**One page draws every window.** The main window's page opens an extra one with `window.open` at `/window.html`, an empty
page of the app's own with no script, and draws into it with React. So there is one store, one save of the requests, one
set of timers (Keep it moving, bots, the night shift, goals, notifications) and one listener to the engine, whatever is
open. Nothing is copied between windows, so there is nothing to keep in step and nothing that could run twice.

- **State.** `app/src/windowStore.ts` gives each window its own view of the store: its own page as `state.view`, its
  own sheets and sentences, everything else the store's. An action in an extra window is a plain call on the one store,
  run with that window's page as the view (`store.inWindow`). When it leads to another page (a link, a fork, a new
  request), that page opens in the main window, which comes forward.
- **A page is in one window at a time.** The main window says "Open in its own window" in its place, with Show window
  and Bring it back. So a conversation is drawn once, a terminal has one size, a question one place to answer.
- **Drafts.** Because of that there is no field two people or two windows type in at once. A draft belongs to its
  request, goes with it to the extra window and is back in the main window when that closes; two requests in two windows
  keep two drafts. A half-written pull request comment goes along the same way (`app/src/ui/useTyped.ts`).
- **Closing.** Closing an extra window ends nothing: its page is in the main window again. Closing the main window while
  an extra one is open only hides it, as while an agent works; when the last extra window closes, the main window's own
  close is decided as always. Quit asks as always, over the window in front.
- **A reload of the main window** (or the end of its web process) takes the extra windows with it: the core closes them
  and shows the main window, so no window is left that can't act. Unsent words come back after a reload from the
  page's session storage (`app/src/typedWords.ts`); after a crash they are lost, as today.
- **The core** (`src-tauri/src/extra_windows.rs`) decides which address opens, how many, and where. The last size and
  place of each kind of page is in `windows.json` in the app's data folder; a window whose screen is gone opens on one
  that's there. Which windows were open isn't restored.
- **What an extra window doesn't have:** the sidebar, Settings, Back and Forward, and the commands that need them. It
  can't show a page another window has.

In the UI, code asks for the window it is drawn in (`useWindow` in `packages/ui/src/window.ts`) and never uses the global
`window` or `document` for size, focus, listeners or portals: those are the main window's. `app/tests/ownWindow.test.ts`
reads the sources for it.

## Voice input

A person speaks a message instead of typing it: the microphone button in a message box, or ⇧⌘M. Words land in the box
at its cursor, to be edited; nothing is ever sent by itself. It needs macOS 26 or later and works on this Mac only.

```
message box (ui/VoiceInput.tsx) ⇄ voiceStore.ts ⇄ src-tauri/src/voice.rs ⇄ Vix Code Voice.app (voice/)
                                                    commands, voice://said    JSON lines over its input and output
```

- **The helper** (`voice/`, Swift) is a small app inside the app (`Contents/Helpers/Vix Code Voice.app`). It opens the
  microphone and gives the sound to macOS's own recogniser (`SpeechAnalyzer`, on the device, no Speech Recognition
  permission). One helper runs for one recording and ends with it. It alone holds the microphone's permission; why is in
  [security notes](security-notes.md#the-microphone). It runs from an exact copy in Vix Code's data folder (`Voice/`),
  compared with the app's own before each start, because macOS never asks for an app inside another one.
- **The core** (`voice.rs`) starts the helper, allows one recording at a time in all of Vix Code, and ends it. The
  helper is behind a trait, so the tests use a stand-in.
- **The page** has one store for every window (`voiceStore.ts`), because extra windows are drawn from the main window's
  page. Words still being worked out show under the text; settled ones go in through the field's own editing, so they
  land at its cursor and undo takes them out.
- **When it ends:** Stop, Esc or the shortcut again, Send or Queue, another box's microphone button, leaving the page,
  closing any of the windows, a page that reloads or stops answering for ten seconds, sleep, another microphone, five
  minutes, and quitting. Words heard but not settled are kept in the box.
- **Languages** are the person's own from macOS, with a choice when there are several. One whose model isn't on this Mac
  is said by name, with System Settings › Keyboard as the place to add it. Vix Code never has macOS download one.
- **Where it isn't:** Windows, Linux and a build without the helper show no button; macOS before 26 shows one that says
  what it needs. A bot's note box isn't one of the shared message boxes, so it has none.

## Session search

Search sessions (`app/src/ui/SessionSearch.tsx`; ⇧⌘F, the palette, More in the sidebar) is a page, not a tab of the
right panel: that panel belongs to one agent's work, and a search crosses all of them. It puts three things in one list,
a group per session (`app/src/model/sessionSearch.ts`):

- **What the window holds**: the loaded messages of each chat, and requests without a chat yet (a plan being made).
- **Vix Code's earlier messages**: `requests_search` reads the lanes' history files.
- **Sessions from outside**: `session_search` reads the index of the person's Claude Code and Codex sessions, off until
  they turn it on. Such a session opens read-only (`SessionPage.tsx`); Continue here is a project's terminal page that runs
  the agent's own CLI on a copy of it (`claude --resume … --fork-session`, `codex fork`), and New request from it starts
  one with a short quote. There is no second way of resuming.

A phrase found whole comes before its words found apart, then the newest; what people and agents said comes before the
tools' lines. The index is plain files read whole for every search, because that is fast enough: on an Apple
silicon Mac, a word or a phrase in 300,000 made-up messages of 2,000 sessions (157 MB) takes about 0.05 seconds, two very
common words apart about 0.25, a look with nothing new 0.02, and the first reading of all of it 15 seconds in the
background (`measures_a_large_index`). So there is no database. Another agent's transcripts join by a row in `outside_sessions.rs` › `READERS`.

A lane's agent searches with the engine's `vixentio_history_search` and `vixentio_history_get` (`sessionSearchV1`,
`SessionHistory.swift`), which ask Rust (`history.search`, `history.get`). Rust knows the lane's project and answers from
that one alone. The rules are in `docs/security-notes.md` › Sessions from outside Vix Code.

## The preview system

The window can run in a plain browser with no Rust core and no engine. `app/src/main.tsx` loads
`app/src/preview/preview.ts` only when Vite serves the app in development outside Tauri; production builds drop it.
The preview mocks Tauri's IPC (`mockIPC`), plays a scripted engine and answers server actions in the shapes the server
uses. A scenario is chosen by address, for example `http://127.0.0.1:1420/?preview=lanes`. The list of
scenarios and their switches is the header comment of `preview.ts` and of each file in `app/src/preview/`.

It is for looking at screens and their states (signed out, first run, a plan, lanes, Review, hosting, Bots, Usage,
Windows' withheld features and more) in both themes, without accounts, agents or a server.
