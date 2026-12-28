# What Vix Code does today

Everything the app does now, grouped by where you meet it. The [README](../README.md) is the short version. Where
something hasn't been tried against the real service yet, this page says so.

- [Running agents](#running-agents)
- [Starting a request](#starting-a-request)
- [Projects and your files](#projects-and-your-files)
- [Review and publish](#review-and-publish)
- [Browser and terminal](#browser-and-terminal)
- [Bots and connected apps](#bots-and-connected-apps)
- [Teams, hosting and the cloud](#teams-hosting-and-the-cloud)
- [Permissions, usage and sign-ins](#permissions-usage-and-sign-ins)
- [Help and your data](#help-and-your-data)
- [With and without a Vixentio account](#with-and-without-a-vixentio-account)
- [What each agent can do](#what-each-agent-can-do)
- [Platform support](#platform-support)

## Running agents

- **Agents side by side.** Write what you want. Vix Code decides whether it is one agent's work or has parts that can be
  done side by side, and starts an agent for each part. In Always Ask you approve the split first, or say what to change in it.
- **Lanes.** Each agent works in a lane: its own copy of the project (a copy-on-write clone on macOS), so nothing is
  written directly in your folder.
- **One conversation.** A request is one conversation, however many agents work on it. Its agents are a short list in it,
  each one line: what it's called, what it's doing now and the lines it changed. Click one to open it on the right: its
  own conversation, changes, files, git, activity, terminal, browser and raw output. Esc closes it.
- **The answer first.** The conversation shows what came of your request in a few sentences. What the agents say and do on
  the way is one line that opens, and files, decisions and what was run stand under **Implementation details**.
- **Questions where you write.** What an agent asks shows above the message box, one at a time: what it wants to run or
  change, and why. Answer with A or D. When the agents finish, the conversation says what changed and offers **Review**, and
  **Try it** where the project has a dev server.
- **Reviews that lead to something.** What a reviewing agent finds goes to the agent whose work it is, in the same
  conversation. What would break the work is looked at again after it's fixed. Ask later what was found, what was fixed and
  what is still open.
- **Questions don't stop work.** Ask how it's going, or what was found, and Vix Code answers while the agents go on.
- **Say it once, to nobody in particular.** What you write while several agents work goes to those it concerns, each its own
  part. Finished work is left alone unless your words are about it, and what takes everyone's work is tried once it is one
  app. Pick one agent, or **Every agent**, in the message box to decide yourself.
- **Race.** Run two or more agents on the same request and compare their diffs before keeping one.
- **Goals.** A goal's tasks can go to a coordinator that starts, follows and steers their agents ([goals](goals.md)).
- **Steering a lane.**
  - Answers appear word by word as the agent writes them. ↩ sends, ⇧↩ starts a new line.
  - Send follow-ups while an agent works, and keep a **queue** of up to five. It is held automatically when the turn ends
    in a question, a failure or a stop.
  - Open **side chats** that ask about a lane's work read-only.
  - **Fork** from any turn checkpoint, switching agents if you like.
  - **Pause** and continue, Stop and Resume, or **Rewind** to an earlier turn while keeping later edits you made.
  - Switch models and effort, thinking or fast options mid-chat.
  - Send batched **line comments** on a diff.
- **Agents that sort out their own overlaps.** When two agents changed the same lines, Review names the files and you
  pick whose copy takes the other's change; that agent resolves it. Agents of one request can also write to each other,
  at most 20 messages, always marked as another agent's words and never a permission.
- **Long conversations, tidy copies.** Summarise a Claude Code or Codex conversation to make room, stop one background
  command while Claude Code goes on, and give a project a command that cleans up when an agent's copy is removed.
- **Night shift.** A queue of drafts and goal tasks that runs between two times, with limits on requests and reported
  cost, and one report afterwards (Tasks › Night shift, [night shift](night-shift.md)). It accepts, publishes and merges
  nothing.
- **More than one window (macOS).** Open a request, a terminal, a pull request or Tasks in a window of its own (⇧⌘O, or
  Open in new window in its menu), for a second screen or side by side. Closing it ends nothing: the page is back in the
  main window.

## Starting a request

- **From a branch, a pull request or an issue.**
  - Pick a base branch or remote, or start from an existing branch or pull request.
  - Start from an open GitHub issue (through your `gh`), a GitLab issue (through your `glab`) or a Linear issue (through
    Settings › Connectors).
  - Once the request has a result you can comment on its GitHub or GitLab issue, and close it when the change is merged.
    You see and edit the words first, and only your press posts them.
  - On a Linear issue you can comment once it's offered and you connect Linear for comments. You can always copy the text
    and open the issue.
- **Several repositories.** One request can cover up to four repositories, each with its own agents, permissions, review
  and pull request.
  - You can pass one agent's findings on to another repository's, and link the pull requests on GitHub.
  - One plan can cover them all: Claude Code reads them on this computer, and you edit and approve each repository's part
    before its agent starts.
- **Attachments.** Paste screenshots, drop files or press Attach (macOS's own file dialog): PNG, JPEG, GIF, WebP, PDF and
  text files, up to 10 per message (20 MB each, 50 MB in all). Text files are scanned for secrets before sending. Pictures
  can also be attached to guidance on team and cloud runs.
- **Voice input (macOS 26 or later).** Press the microphone in a message box (⇧⌘M), speak, and edit the words before you
  send them. macOS turns speech into words on your Mac; no sound is saved or sent.

## Projects and your files

- **New project** (the + beside Projects in the sidebar). Name one and Vix Code makes the folder with git set up, clone one by address or from your GitHub
  repositories, or open a folder.
  - A folder without git shows what its commit would hold before anything changes, with `.env` files, keys, packages and
    build output left out.
  - A project can go on GitHub with your own `gh` when you make it, or later from Publish.
- **Remove Project** (a right click on the project in the sidebar, or Settings › Projects). It leaves the list, its dev
  servers stop and its terminals close. Everything Vix Code keeps for it stays: its conversations with the changes you
  haven't published, its variables, drafts, automations and settings. Add the same folder again and it's all back; only
  the permissions you gave it are asked for again.
- **Permanently Remove Project Data** deletes what Vix Code keeps for a project, one you removed before too (Settings ›
  Projects › Removed projects). It says what goes first, and can't be undone. Neither touches the project's folder, its
  Git history or its remote repository, nor what a team has of it, and both wait until its agents have stopped.
- **Try in my folder.** Before you publish, put a request's changes into your own project folder and use your own dev
  server. They follow the request as its agents go on, and Take out puts your files back. Files you changed are never
  written over, and git isn't touched.
- **Only part of a big repository.** Choose the folders agents get in Settings › Projects, and their copies hold those
  and the files at the top. What isn't there is never treated as deleted.
- **Files.** The Files page beside a conversation opens the agent's copy as a tree with tabs. Click a file and type: it's
  an editor with undo, search and highlighting, and ⌘S saves. A file the agent changed meanwhile says so and is never
  written over without asking.
- **Your variables.** Names and values for one project on this computer (Settings › Projects), kept in the credential
  store and given to its setup and dev server.
  - Vix Code gives them to agents only when you switch that on, but an agent could still get at a value while setup or the
    dev server runs, so use test values, not production keys.
  - A value can also stay in 1Password (`op://…`) or AWS Secrets Manager (`aws-sm://…`). It's looked up with your own `op`
    or `aws` each time the dev server starts, and setup and agents never get it. *Not yet tried with a real account.*
- **Variables from your shell.** Choose which variables of your login shell or `direnv` a project gets. Nothing is taken
  unless you tick it.
- **A commit a check refused.** When a commit in the Git panel fails, you see what the check said and can ask an agent to
  fix it. Its copy starts with your changes to those files, nothing starts until you press Send, and your own files stay
  as they are. Bring the result back with Try in my folder, or publish it.

## Review and publish

- **Diff.** Inspect changes against the base branch in a unified or split view, collapse files, mark files viewed, and
  revert a file or a hunk. Your comments stay with their lines, over new rounds and restarts, until you resolve them.
- **More than text.** Pictures, PDFs and videos of a change show before and now, and an HTML file opens as a page in a
  window with no network (macOS).
- **Who wrote each line.** Turn it on in a diff or a file and each line shows the agent's turn or you. Where it can't be
  told, a line shows nothing.
- **AI review.** A read-only review on Claude Code lanes.
- **Publish.** Commits, pushes and opens a pull request through your own `git` and `gh`.
- **The pull request page.**
  - Status, reviews, comments, CI checks, failing job logs and preview deployments.
  - Comment, reply, ask for reviewers, and merge: squash, merge, rebase or auto-merge.
  - Bring a base branch that moved on into yours; the agent resolves the conflicts.
  - **Keep it moving** repairs failed checks, review comments and conflicts for as many rounds as you allow. A pull
    request from a cloud run is watched, and merged if you ask for that, but gets no rounds.
  - Tasks lists every open pull request of your repositories.
- **Pull requests that build on each other.** Start the next request on one that isn't merged yet: its pull request goes
  into that one's branch and shows only its own change. Both say which one comes first, and once the lower one merges you
  move the upper one to the main branch with one press.
- **Your company's GitHub, and merge queues.** GitHub Enterprise works once `gh` is signed in there. A branch with a merge
  queue gets Add to the merge queue in place of Merge.
- **GitLab.** Publish opens a merge request through your `glab`, and you can comment on it, reply on a line, ask for
  reviewers and merge it here.
- **Bitbucket and Azure DevOps.** Publish pushes the branch with your own git, then opens the site's page for a new pull
  request, and you create it there. Vix Code can't see that pull request, so its checks, comments and merge stay on the
  site.

## Browser and terminal

- **The lane browser (macOS).** Each lane has a built-in native browser, for you and for Claude Code and Codex lanes (through
  `vixentio_web_*` tools under the guard), with optional sign-in profiles per lane, and a separate preview window for the
  lane's dev server.
- **Browser tabs (macOS).** New browser tab, in the arrow beside the tab strip's + (or ⇧⌘B), opens a page as a tab beside
  your requests and terminals. An empty one lists the web servers running on
  your computer, your bookmarks (the star beside an address) and the pages you visited lately, which stay on this computer
  and leave out addresses that carry a key. A link that opens a
  new window opens another tab. The button at the end of the address row gives the page a window of its own. Tabs keep no
  sign-ins and don't come back after a restart. Agents can't use them, and Pick an element stays in a lane's browser,
  where there is a message to add to.
- **Pick an element (macOS).** Captures up to four elements, each with a cropped image, computed styles, its React
  component and source line (for dev builds inside the lane's copy) and your note.
- **Terminal.** Your own shell, two ways (⌃\`). In a lane it opens in that agent's copy of the project. The arrow beside
  the tab strip's + (or ⌃⇧\`) opens one in your own project folder, as a tab beside your requests, with no agent.
  - Tabs restore their scrollback across restarts. There is split, find, links that open when you click them, presets for
    agents' own terminal interfaces, and Big terminal mode in a lane.
  - Send terminal output to the chat.
  - Continue a lane's conversation in Claude Code's own interface from the + menu: a copy, which asks you itself.
  - Save the commands you type often and run them from the + menu or the palette.
  - Pictures that `imgcat`, `chafa -f iterm` or `timg` print show in place.
- **Another machine over SSH (macOS and Linux).** A terminal tab on a computer you already reach with `ssh name`: its
  shell, or an agent installed there, with Reconnect when the connection is lost. A dev server there opens in the
  built-in browser. Vix Code uses your own ssh, settings and keys. Its permission rules, sandbox and review don't apply in
  that terminal.
- **Requests on your other Mac.** On your own Apple silicon Mac you can also set up Vix Code's engine with one press and
  run requests there, with the same permission modes, Review and checkpoints. Agents there stop when the connection ends
  ([remote agents](remote-agents.md)).

## Bots and connected apps

- **Local bots.** A bot runs a coding agent read-only on a schedule, over git history, GitHub, Vercel, local lanes or
  connected accounts, and writes one digest message, or nothing when nothing is new. Claude Code runs it unless you choose
  another agent.
- **Scheduled tasks.** Automations › New scheduled task has an agent do a job in one project every hour, day, week or
  month, with no bot. It works in a copy of its own and what it changes waits in Needs you. It runs while Vix Code is open;
  a time it missed runs once when you're back.
- **Talk with one.** It answers in its thread, drafts the mail for you to send, and starts a coding request when you ask
  for a change.
- **Team routines and team agents.** With a Vixentio account, the Bots page manages these too.
- **Connectors.** Settings › Connectors connects accounts for local bots to read, and Linear issues to start from: Gmail,
  Google Calendar, Outlook, Slack, Notion and Linear.
  - Where the server offers them there are 28 more, such as GitHub, GitLab, Sentry, Stripe, Supabase, Google Drive,
    HubSpot, Intercom, Todoist and Google Analytics.
  - Each card says what is read. Bots only read: nothing is sent, changed or deleted.
- **How many.** The Free plan, and using the app signed out, holds three bots on this computer; Free holds three connected
  apps. Paid plans lift both limits, up to 20 bots on one computer. A limit stops you adding one more; it never pauses or
  removes one you have.

## Teams, hosting and the cloud

- **Notes to the team.** On a team request, a switch at the message box sends your words to the agent or, as a note, to
  the people who can see the request. No agent reads a note ([team notes](team-notes.md)).
- **Team memory and Team setup.** Teams share per-project **Team memory** (propose, approve, refuse, edit and retire
  entries), and standing instructions, saved `/` prompts and safe dev-server environment variables in Settings › Team
  setup.
- **Team pages.** Share an HTML file an agent made with your team. You see the exact text first, and a page with a
  possible password isn't shared. Teammates read it in Vix Code or on the web, without its scripts, and their comments can
  go to an agent ([team pages](team-pages.md)).
- **Goals a team shares.** Share a goal with its tasks and chosen notes, once your team's server has the feature.
- **Hosting.** Teammates send requests to your Mac under per-team access ("Who may ask") and local rules, with the agent and
  model you assign or, left open, the one they pick among those installed there (Claude Code, Codex, Gemini CLI), with native
  confirmation on every widening. You review hosted results in the app: Accept, Ask for changes, Share for review,
  Continue with guidance or Discard. An agent works on a project's files, so your Mac needs a clone of the team's
  repository: Settings › Hosting lists the team projects that have none here, with **Clone…** (your own GitHub sign-in,
  which has to be able to see the repository). When a repository moved on GitHub, the team's owner gives the team its new
  address there.
- **Team invitations.** One addressed to your account shows at the window's top right with Join, and in Settings › Teams.
  Once you've joined, the card offers to clone the team's project.
- **Cloud lanes.** Start one in the cloud, or **Move to cloud** a running local lane. Invite and manage team members in
  Settings › Teams.
- **Cloud work, continued here.** When a team request has a pull request, **Continue on this Mac** opens New request on
  that pull request's commit, with what was asked quoted in the draft. You choose the agent and press Send; the request in
  the cloud stays as it is. A result that isn't published yet can be continued the same way once your team's server has
  the feature: your copy starts with its change in it, and you're told first when files look like secrets.
- **A terminal on a cloud run.** A shell on the run's own machine, in the agent's copy. One person has the keyboard, the
  others watch, and anyone who may steer the run can take it over.
- **A result, sent to Slack.** On a finished team request, read the exact message and where it goes, then send it: to the
  thread it came from or the channel your team chose. Shown once your team's server has it.

## Permissions, usage and sign-ins

- **Permission modes.** Always Ask, Auto and Never ask, for a project or a request. The
  [README](../README.md#you-decide-what-runs) says what each does, and the [security notes](security-notes.md) say how it
  is enforced.
- **Usage and limits.** Active time and agent-reported cost per request and per day, and each agent's reported usage-limit
  windows and reset times, with automatic resume at the reset while the app is open.
- **Several sign-ins.** For Claude Code, Codex, Gemini CLI and OpenCode, with automatic switching at limits.
- **Your company's Claude (macOS).** A Claude Code sign-in may be your company's Amazon Bedrock or Google Vertex AI (*not
  yet tried with a real account of either*), or a gateway such as OpenRouter or your company's own, with its token in the
  Keychain (*not yet tried with a real gateway*).

## Help and your data

- **Your account.** Settings › Account changes your name, your picture and your password, and signs you out. Deleting the
  account is on vixentio.ai.
- **Setup.** The first open: pick among the coding agents already on this computer, set the agent, model and effort new
  requests start with, sign in or go on without an account, and open a project. Every step can be skipped. Settings ›
  General opens it again, and Settings › Agents has the same defaults.
- **Getting started.** Checks that a coding agent, a project folder and `gh` are ready, and offers Invite your team when
  you own a team.
- **Send feedback.** In Settings › About, the Help menu and the command palette. It opens a new GitHub issue on
  `Vixentio/vix-code` with the app, engine and macOS versions filled in.
- **Export diagnostics.** Read, then save, a plain-text report with versions, OS, agent names and versions, engine state,
  recent error codes and what happened with each request step by step, also from before a restart. It never holds project
  names, paths, prompts, messages, code, emails, tokens or addresses.
- **Updates.** The app checks for a new version soon after it opens and every few hours, and verifies its signature.
  **Restart to update** then stands above Settings in the sidebar; it's also installed when you quit. Vix Code never
  restarts by itself ([updates](security-notes.md#updates)).
- **Export your data.** Settings › General writes your requests with their whole conversations, your notes, goals, bots,
  saved commands and presets as Markdown and JSON in a new folder you choose.

## With and without a Vixentio account

Choose **Use without an account** and these work:

- Local coding agents on your own subscriptions or keys, in one repository or up to four at once
- Splitting a request between agents, worked out by Claude Code on this Mac when the request is Claude Code's
- One conversation for a request, coordinated goals, Race, steering, queues, side chats, fork, pause, Stop, Resume and Rewind
- Attachments, voice input, the lane browser, the preview window and Pick an element
- Unified and split diffs, reverting a file or hunk, batched comments, AI review, Publish, the pull request page and pull
  requests that build on each other, through your own `git` and `gh`
- Terminals, searching past chats, up to three local bots (git, GitHub, Vercel and local lanes), local usage and limit
  meters, Getting started, Send feedback and Export diagnostics

These need an account:

- Vixentio's own planner (Claude · plans and follows), which also needs Pro, Max or a team seat. It gets your words,
  the project's name and the team's saved memory, never your code or attachments
- Team work, shared reviews, presence (who is here, at which agent, and who is typing, never what), assignments and
  handovers
- Team memory, Team setup and team invitations
- Hosting teammates' requests on your Mac
- Cloud lanes and Move to cloud
- Team bots (routines and team agents) and connected apps (Settings › Connectors)

**What leaves your Mac without an account.** What your coding agents send to their providers, what your own `git`, `gh`
and `glab` send to your code host, the pages you or an agent open in the built-in browser, and update checks: the app's
own on GitHub, and your agents' command lines at npm or Homebrew.

## What each agent can do

Settings › Agents lists every agent the engine knows (`app/src/model/agents.ts`, `app/src/model/agentRegistry.ts`).

| Agent | What it can do in a lane | Models |
| --- | --- | --- |
| Claude Code | Edit, run shell commands under the guard, Publish, Vixentio's tools | Auto routes Claude models, or your choice |
| Codex | Edit, run shell commands under the guard, Publish, Vixentio's tools | Its own default, or your choice |
| Gemini CLI | Read and edit. No shell, no Publish through the agent, no Vixentio tools | Its own default, or your choice |
| OpenCode | Edit, run shell commands under the guard (ACP, every tool asks). Publish through Vix Code | Its own default, or your choice (`provider/model`) |
| Kilo Code | Edit, run shell commands under the guard (ACP, every tool asks). Publish through Vix Code | Its own default |
| Some forty others that speak ACP, and any you add | Edit and run commands without asking, inside a macOS sandbox: they change only their own copy. Not in Always Ask. They can use the internet ([what the sandbox doesn't hold](security-notes.md#never-ask-and-the-two-levels-an-agent-runs-at)) | Their own default |

Among the sandboxed ones: Hermes, Qwen Code, Kimi Code, Pi, Devin, Cursor CLI, Copilot CLI, Goose, Amp, Kiro CLI, Droid,
Cline, Grok Build and Mistral Vibe.

Aider, Crush and OpenClaw open in a terminal tab. DeepSeek is a family of models: choose them in OpenCode.

Settings › Agents shows each one's level, how to install it and how to sign in. Vix Code never installs an agent or signs
you in to one. Once you say yes to Keep agents up to date, it runs the agent's own documented update command when a newer
version is out ([agent updates](security-notes.md#agent-updates)). However an agent was updated, by Vix Code, by itself or
in a terminal, its new version and models show within a few seconds.

## Platform support

- **macOS on Apple silicon.** Public releases (`Vix-Code-macOS-arm64.dmg`) are for Apple silicon (arm64) Macs on macOS 14
  or newer. Release builds don't support Intel Macs.
- **On macOS only.** More than one window; the lane browser, browser tabs, the preview window and Pick an element; copy-on-write lane
  clones and `sandbox-exec`; Launch at login; the lid-closed keep-awake helper; Hosting, Publish and Move to cloud. Voice
  input needs macOS 26.
- **Linux.** There is no Linux release. In the code, the engine starts agents under `bwrap` there.
- **Windows.** There is no Windows release. CI makes unsigned x64 builds (`.github/workflows/release-windows.yml`) for
  testing inside the project. Hosting, Publish and Move to cloud are withheld by the Windows engine
  (`src-tauri/src/features.rs`), and Windows builds have no process sandbox below Vixentio's guard.
