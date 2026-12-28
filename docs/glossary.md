# Glossary

The words Vix Code uses, as the UI and the code use them. State words (Needs you, Needs review, Published and the
rest) come from `app/src/model/words.ts`, which keeps them the same as Vixentio's web app.

**Request.** What the person asks for in a project, in their own words. Its title is the first sentence of the words
as typed. A request has one lane, or several when the planner proposes a plan (`app/src/model/request.ts`).

**Scheduled task.** Words, a project, an agent and a time. When it's due, it starts a request of its own; unlike a bot, it
changes code and has no conversation (`app/src/model/scheduled.ts`).

**Thread.** The engine's record of one agent's work, named by a thread id. Each lane has one, and the engine's
notifications (`thread.task`, `thread.activity`, `thread.question` and others) update it (`app/src/model/thread.ts`).

**Lane.** One agent's part of a request, working in its own copy of the project. A lane can wait on other lanes, and
its state reads as waiting, running, needs you, review, done, failed, stopped or blocked.

**Final pass.** One more agent of a request, started with everyone's work in its copy once the others are done: it
settles what several of them changed at the same place, fixes what the checks on all of it found and tries what the plan
says to try. It isn't one of the request's tasks, and what the person writes later doesn't go to it
(`app/src/model/finish.ts`).

**Exchange.** One message of the person that began a piece of work, with everything that came of it: its plan, agents,
checks and end. A request is one or more of them; each stands on the work of those before it
(`app/src/model/exchange.ts`).

**Finding.** One thing a reviewer reported about other agents' work, with where it is, what it breaks and every step since:
who has it, what they said and whether somebody else looked (`app/src/model/findings.ts`).

**Aside.** What the person says beside the work, which is no message of its own: a question that is answered from what is
known, or words that went to the agents they concern, each its own part (`app/src/model/asides.ts`,
`app/src/model/routes.ts`).

**Turn.** One stretch of an agent's work, from a message to where the agent stopped. The engine records a checkpoint
where each turn ends, and the lane shows a divider there ("Turn 2 · 14:10 · 3 files").

**Plan.** The planner's proposal for a request: one agent, several agents with their tasks and order, or a question
when the request is unclear. Vixentio's planner makes it, or Claude Code on this computer when that one isn't there
(`planHereV1`). It is checked again in the app (`app/src/model/plan.ts`). In Always Ask nothing starts until the person
approves it; Auto and Never ask start it. A plan across projects always waits. A local agent can also ask to approve its own plan before it edits ("Approve the plan").

**Conversation.** A request's page: the person's words, Vix Code's, and, when several agents work on it, a line when they
start, finish, fail or stop (`app/src/ui/RequestTalk.tsx`). There is one per request and no other view of it.

**Tasks and agents.** What stands beside the conversation when several agents work on a request
(`app/src/ui/RequestPanel.tsx`): their tasks (Needs you, Working, Next, Stopped, Done), the agents, and the files each
changed. It can be hidden, and comes back from the same corner.

**The agent on the right.** One agent's own page (`app/src/ui/AgentPane.tsx`), in the place of the tasks it was opened
from: what it says, its changes, files, git, activity, terminal, browser and raw output. Esc or Back returns to the tasks.
When a request has one agent, Work opens its views and Close puts them away.

**Needs you.** Everything that waits on the person, as one list: an agent's question, a plan to approve, a question
about an unclear request, a teammate's ask to this computer, a blocker for Rewind or Publish, finished changes to
review, stopped agents and bots that wrote. The page has the list on the left and one of them at a reading size on the
right, answered there. The sidebar's yellow count is what waits for an answer: finished work and bots' news aren't in it.

**Review.** Where a finished request's change is looked at before it leaves the copies: the diff of every lane that
wrote, and the pull request's draft. A cloud lane's result is reviewed in the same place.

**Publish.** Sending the reviewed change as a pull request. On this computer the engine commits, pushes the branch and
opens the pull request ("Publish pull request"). A cloud lane's Publish asks the server, which waits for the team's
review when the team requires one.

**Pushed.** A request published on Bitbucket or Azure DevOps (`app/src/model/pushOnly.ts`): its branch is on the site, and
the person opens the pull request there ("Open the pull request page on Bitbucket"). Vix Code can't see whether one exists.

**Get the latest base.** Bringing the newest commits of the branch a request started from into its lanes before the
request is published ("Get the latest main" in Review). The change under review stays the agents' work. Undo takes it out
again while nothing was built on it. For a published request the same is **Update branch**.

**Hosting.** Letting this computer run requests that teammates ask of it in the team's projects (Settings › Hosting,
the switch "Host this Mac" on a Mac). Per team, the person chooses who may ask and whether their requests run
without asking. Turning hosting on, and each widening, is confirmed natively.

**Cloud lane.** A lane that runs in the cloud instead of on this computer ("Run on" Cloud in the composer). Vixentio's
server starts it and the app watches it, so it opens on its activity rather than a local diff. A running lane on this computer
can also be moved to the cloud ("Move to cloud").

**Team work.** The requests of the person's teams, as Vixentio's web app lists them: per team, what needs someone
first, then what runs, then the rest. A request in a team project on this computer is the team's request too.

**Follow and Mute.** This person's own choice for one team request, in its menu and in Team work's. A followed request
says when it's ready for review, fails or is done. A muted one keeps its news to itself; anything that waits for this
person's own answer still shows in Needs you and still notifies (`app/src/model/follow.ts`). The team's server keeps the
choice, so the web app follows it too.

**Secret.** A value a team project's cloud runs need and nobody reads back, set by the team's owner or an approver in
Settings, Team setup. Vix Code lists its name and who set it. A value members may read is a team variable, and one for
this person's computer alone is one of their own variables.

**Cost per merged pull request.** In Usage: a team's Vix for agent runs over 7, 30 or 90 days, over the pull requests its
cloud runs got merged in them, as the server counts both (`app/src/model/teamCosts.ts`). A merge from a member's computer
or a runner bills no Vix and reads "Not reported".

**Live preview.** The app a cloud run's host is running, opened in the built-in browser with Open preview on the run's page
or in its Review. The server decides who may open it; each opening lasts at most 15 minutes and ends with the run
(`src-tauri/src/cloud_preview.rs`).

**What agents did.** The team's record in Settings, Teams: each step done through Vixentio on someone's behalf, by which
agent, on which request, and whether it was allowed, asked about or refused. The server keeps it and decides whose steps
a member reads (`app/src/model/agentAudit.ts`).

**Bots.** The sidebar's section of bots, each with its face; Automations lists them all. It holds bots on this computer and, signed in, each team's bots:
routines and team agents, which run in the cloud.

**Bot.** On this computer: a named agent run on a schedule that reads what the person chose and writes them one message,
or nothing when there is nothing new ("Nothing new"). A run only reads: it can't change a file, send, post, merge or
deploy. It runs on the agent and model chosen for it (Claude Code unless the person picks another); each message says who
wrote it. "Run now" runs it at once; "New bot" makes one
(`app/src/model/localBots.ts`, `src-tauri/src/bots.rs`).

**Source.** Something a bot reads, chosen on its Sources tab: the project's git history, GitHub, Vercel, this
computer's lanes in Vixentio, or a connector. A source is what this computer is already signed in to; the engine reads
GitHub and Vercel itself, and the bot never sees their credentials. A bot's message says what each source gave for
that run.

**Connector.** An external account (such as Gmail, Google Calendar, Slack, GitHub, Stripe or Google Drive; 34 apps)
connected in Settings › Connectors through Vixentio's server (`src-tauri/src/connectors.rs`), which local bots can read
and which New request uses to list Linear issues. It only reads. A person's own comments on Linear issues use a second
connection, made for that alone (`src-tauri/src/linear_reply.rs`). For Figma a bot also names the files whose comments it
reads (`app/src/model/figmaFiles.ts`). Vix Code also lists MCP connectors Claude Code already has by name.

**Plan limit.** What Free holds: three connected apps and three bots on this computer (`app/src/model/planLimits.ts`). It
stops adding one more and never touches what exists. Paid plans have none.

**Slack app.** `@Vixentio` in a team's Slack workspace, a pilot in one workspace. Settings › Slack shows each team's
connection and opens vixentio.ai to change it (`src-tauri/src/slack.rs`); a request it started says "From Slack". It isn't
the Slack account a bot reads, which is a Connector.

**Quiet hours.** The times a bot's scheduled runs wait ("Waiting for quiet hours to end"). "Run now" ignores them.

**Daily cap.** The most runs one bot makes in a day, 1 to 6 ("Reached today's cap"). All bots on this computer
together also have a limit for the day, "this computer's limit".

**Memory.** On a bot's Memory tab: up to 30 short notes the bot keeps for its own next runs, each with the run it came
from, and the person's own. Information, never instructions; on this computer only. It isn't the team's memory.

**Skipped run.** A scheduled run left out because nothing the bot reads changed since its last finished one ("Nothing new
since 09:00 · 3 runs skipped"). No agent ran, and it doesn't count toward the daily cap. "Run now" always runs.

**Suggestion.** An idea a bot's message offers as a possible request. It never becomes the person's words by itself:
"Start a request from this suggestion" puts it in New request, and nothing runs until the person starts it.

**Routine.** A bot that makes a request on a schedule or when its webhook is called. Each run is an ordinary request
with its own review. In the app, an editor can run a routine now, pause it, and make or change their own daily or
weekly schedule routines; webhook routines are made on the web.

**Team agent.** A named member of a team with its own key and grants, acting for its owner. The app lists team agents and
offers Pause all and Resume where the server allows; team agents are made and changed on the web.

**Vix.** Vixentio's credits, used by a team's cloud runs. Usage shows the team's month ("1,840 of 4,200
Vix"). Local agents run on the person's own subscription or key, and Vix Code charges nothing for them.

**Side chat.** A question about a lane's work that doesn't steer it ("Ask about this work…"). The lane's own agent
answers read-only, and "Send to the agent" puts the answer in the lane's composer as a draft. Side chats work with
Claude Code lanes, and are kept only in the window's memory.

**Fork.** A new request whose copy starts from one turn's checkpoint of another lane ("Fork from here…"). It can run on
another agent or model, and it starts with its first message. The source lane stays as it is. "Continue with another
agent" uses the same sheet.

**Pause.** "Pause lane" holds a local lane's agent at its next step; "Continue lane" lets it go on. `.` and ⇧. do
this where the engine can pause, and stop and resume where it can't. Pause all is a different thing:
a team's switch that holds its routines and team agents.

**Stop and Resume.** "Stop lane" ends the agent's current work; its changes so far are kept. "Resume lane", or a
follow-up, lets it go on. A lane whose agent stopped because the engine stopped reads as stopped too.

**Queue.** Follow-ups written while the agent works, sent in order when its turn ends ("Queue for when the agent's turn
ends", ⌥↩). A lane keeps up to five.

**Held.** A queued follow-up that waits for the person instead of going by itself, with the reason: "Held: the agent is
waiting for you", "Held: the turn failed", "Held: the agent was stopped", "Held after Vix Code restarted" and the
like. The person sends it or removes it. A bot is held too while quiet hours or a cap keep it from running.

**Line comment.** A comment on one line of a diff ("Comment on the line", C). It reaches the agent as the person's words
with the file and line named, like a follow-up.

**Preview window.** A lane's running dev server in a window of its own ("Open preview window"), on macOS. Its address
is the lane's, and it closes when the lane stops serving it. Elsewhere "Open preview" opens it in the browser.

**Preview page.** An HTML file of a lane's change shown as the page it is, in a window of its own, on macOS: the file as
it is now in the lane's copy, with the styles, pictures and fonts it names from the copy, and without the network. "Run
its scripts" is off for each file until the person turns it on. Links to other pages open nothing.

**Pick.** "Pick an element" in the preview window (design mode): the person clicks an element of the page, and its
description, computed styles, React component and source line and a picture of it go to the agent with their words and
a note per element, up to four at once ("Picked element"). The description is the page's own words, treated as
information.

**Find.** ⌘F in a lane or a single-agent request: searches the conversation (the person's and the agent's words, tool
rows, questions and answers), not diffs, and steps through matches ("3 of 17").

**Palette.** ⌘K: finds requests, lanes, bots, routines, projects and Settings pages by name, and runs commands. A
command that doesn't apply now is shown with the reason, or left out.

**Usage.** The page that shows what local agents did, how long they worked and what they reported it cost, and each
team's Vix this month, with each agent's day on this computer and its own limits.

**Reported.** A cost or figure an agent itself said ("$1.20 reported", "Not reported"). Vix Code shows it as the
agent's report, never as a bill or an estimate.

**Rewind.** "Rewind to here" puts the files the agent changed back to how they were at the end of a turn. Files
changed after the agent's last edit are kept as the person left them. Later turns stay listed for 30 days, and
"Undo rewind" goes forward again.

**Revert.** Taking one file, or one hunk of it, out of a finished lane's change in Review ("Revert file", "Revert hunk").
What is left is what gets published. "Undo" puts it back until the lane's next turn, and the agent's next turn is told
which files the person reverted.

**Terminal.** The person's own shell, in a lane's copy of the project (the lane's right panel; once called Take the
wheel, which the palette still finds) or in the project folder itself (a tab of the window's strip, with no lane and no
agent). The Rust core decides which folder it opens in; the app never types anything into it.

**Machine.** Another computer the person already reaches with `ssh`, saved by its name, user, port and folder. A terminal
on it is a tab of the window's strip, with its shell or an agent installed there; Vix Code's permission rules and sandbox
don't apply in it. On an Apple silicon Mac the person can also set up Vix Code's engine and run requests there, under those
rules (`docs/remote-agents.md`).

**Coordinate.** A goal's button that hands its open tasks to one Claude Code run (`coordinateV1`), which starts, follows
and steers worker lanes inside one request (up to eight lanes, stops when Vix Code quits). Any other request is split by
its planner without a choice to make.

**One plan for several projects** (`planAcrossV1`). Claude Code reads the projects of one request on this computer, and
each part the person approves becomes a request in its own project.

**Race.** From + in New request: running two or more coding agents on the same request side by side, then comparing their diffs to keep one
and archive the rest.

**Lane browser.** A built-in browser per lane on macOS (`laneBrowserV1`, `src-tauri/src/browser.rs`) that both the
person and a lane's Claude Code agent (under the guard) can navigate and inspect, with Pick an element and optional
per-lane sign-in profiles. A page the agent opened shows in the lane's Browser view; the person's own open in a window.

**Browser tab.** A page of the same browser as a tab of the window's strip, opened from the + and tied to no lane
(`app/src/ui/BrowserPage.tsx`, `src-tauri/src/browser_tabs.rs`). Only the person uses it. Try it opens a finished app in
one.

**Voice input.** Speaking a message instead of typing it, in any message box (`app/src/ui/VoiceInput.tsx`, macOS 26 or
later). The words go in at the cursor to be edited, and nothing is sent by itself. **Vix Code Voice** is the helper that
uses the microphone, and the name macOS shows for it.

**Your variables.** A person's own names and values for one project on one computer (`src-tauri/src/personal_env.rs`),
for the lane's setup and dev server. They win over the team's variable of the same name. With "Agents can read them"
off, Vix Code doesn't hand them to agents; an agent could still get at one while setup or the dev server runs.

**Shared goal.** A goal the team's server keeps, with its tasks and shared notes (`docs/goals.md`). The limit, notes not
shared and links to requests the team doesn't have stay on this computer.

**Night shift.** The queue of drafts and goal tasks that runs between two times (`app/src/model/night.ts`), and its
report.

**Sign-in (of an agent).** One account of a coding agent, in its own configuration folder. An agent may have several;
at a usage limit a lane goes on with the next one. Claude Code's may also be a company's Amazon Bedrock or Google Vertex
AI, kept as names only; a lane never goes on from a company's cloud to a person's own account, or back.

**Gateway.** A service between Claude Code and Claude that speaks Anthropic's API, such as OpenRouter or a company's own
(`src-tauri/src/gateways.rs`). A sign-in of Claude Code with an address, the gateway's names for the small, middle and large
model, and a **token** that only this Mac's Keychain keeps. A lane never goes on from a gateway to another kind of sign-in.

**Team memory.** Shared, per-project entries for a team (`MemoryPage.tsx`) that teammates propose, approve, refuse,
edit and retire.

**Pull request page.** In-app view of a published pull request (`PullRequestPage.tsx`, `src-tauri/src/pull_request.rs`):
its state and merging in the head; the description, **Before it merges** (checks, review, conflicts, auto-merge), its size
and its order at the left; its **People** and the **Conversation** at the right, a tab of their own in a narrow window.
Everything goes through the person's own `gh`. What a machine left in the words (hidden comments, a tool's signature) is
not shown, and not sent to an agent either (`app/src/model/pullWords.ts`). A person is their GitHub
picture (on a Mac, `src-tauri/src/avatars.rs`), or their initials; an agent is its own mark. A GitLab merge request has the
same page (`MergeRequestPage.tsx`), with initials. **Keep it moving**
repairs failed checks, review comments and conflicts from the same page, for up to five rounds, and says why it stops.
A cloud run's pull request is only watched, and merged when the person chose that.

**Pull request lists.** Tasks › Pull requests: From Vix Code (what requests here and the team's published), and GitHub's own
lists of one project: All, Mine and Waiting for my review (`src-tauri/src/project_pulls.rs`). A pull request no request
here published opens the same page, without the parts that need an agent.

**Page width.** How wide the lane's browser shows a page: Phone (390), Tablet (820), Full (1280) or a number from 360 to
2560. It sizes the page's window, as an agent's own page size does, and always says the width the page has. In the
Browser view a wider page is drawn smaller.

**Your comments on a diff.** What the person said on a line to the lane's agent. They're kept on this computer
(`app/src/model/diffNotes.ts`), go with their line when its text is still in the diff, say "The line changed" when it
isn't, and can be resolved and reopened. Resolving one tells nobody.

**Deployments.** On a pull request's page: what GitHub reports deployed from its newest commit, by any host
(`src-tauri/src/pull_deployments.rs`), with its state, its host name and Open in the built-in browser.

**Builds on.** A pull request that goes into another one's branch builds on that one (`app/src/model/pullStack.ts`,
`src-tauri/src/pull_stack.rs`): the lower one comes first, and the upper one shows only its own change. The order is read
from GitHub's base and head branches. Once the lower one ended, the upper one can be **moved** to the branch that one went
into, from its page.

**Also change.** One request sent to up to four of the person's projects (`app/src/model/across.ts`). Each project is a
**part**: a request of its own, with its own agents, copy, permissions, review and pull request. The pull requests link to
each other once two are published.

**Try in my folder.** A request's changes put into the project's own folder, for the person's own dev server
(`app/src/folderTryStore.ts`, `src-tauri/src/folder_try.rs`; the engine's `folderTryV1` keeps the record). It follows the
request after each turn and comes out with **Take out**. A file the person changed is never written over, and git isn't touched.
