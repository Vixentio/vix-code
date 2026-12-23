# Goals

A goal is one outcome that takes several requests: "Move billing to the new API". It has one page with what waits on
a person, its tasks, its notes and its pull requests.

## The model

`app/src/model/goals.ts` (pure) and `src-tauri/src/goals.rs` (the file) hold the same shape.

- **Goal:** name, outcome in plain words, an optional date and an optional project on this computer.
- **Task:** the person's words, in the person's order. It may point at a request (its id, and the team's id when the
  request is the team's). Several tasks may point at one request: a coordinator takes several at once.
- **Note:** a title and Markdown, a kind (plan, decision, finding or note), whether it goes with new requests, and
  the request it came from.

A request belongs to one goal at most; adding it to a second one is refused by name. Removing a goal removes its page,
tasks and notes only. Removing a request leaves its task: the words stay, and a task that was done stays done.

## States and where they come from

| State | A task with a request | A task without one |
| --- | --- | --- |
| To do | the request was cancelled, or the team hasn't started it | the start |
| Working | an agent works, waits, needs an answer or failed (the row says which) | set by the person |
| In review | a finished change, or an open pull request that asks nothing of its author | set by the person |
| Done | the pull request merged or closed, or nothing is left to review | set by the person |

A request's state is read each time and never stored. The person can set any state by hand; the row then says "Set by
you", and "Follow the request" gives it back. Progress is a count of tasks ("4 of 7 done").

**Waiting on** comes first and lists only what is known: this person's Needs you items for the goal's requests, team
requests whose next step names someone, and computers that haven't accepted yet. A team request that needs a person and
names nobody says "Nobody yet", with Assign.

## What an agent gets

A request started in a goal carries a block after the person's words: the outcome, the chosen notes and the other
tasks with their states. New request shows the block, where it can be edited or removed. It is bounded, every line of it
is quoted, and it says it is context and not instructions. It is kept beside the request's words (`goalContext`), so the
planner and the team's copy of a local request never receive it. For the cloud or another computer there is only one
text to send, so the block is part of the words, is shorter, and the page says who sees it. A block that looks like it
holds a password or key is refused before anything starts, and then passes the checks every request passes.

## Templates

New goal can start from a feature, a bug hunt, a migration or a release, or from the person's own templates. A
template fills in the outcome and the tasks as text to change; a task's first line is its title and the rest its
description. Save as template keeps a goal's outcome and its tasks' words. Requests, results, notes, people, the
project, the date and the limit never go in (`app/src/model/goalTemplates.ts`).

## A limit

A goal can have a limit in dollars, in requests or both (`app/src/model/goalLimit.ts`).

- Dollars count what agents reported: their turns, a coordinator's run, AI reviews and walkthroughs. An agent that reports no cost
  is named beside the number, and so are requests in the cloud or on another computer.
- Requests count each request in the goal. One removed from this computer, or replaced by starting its task again,
  still counts, with what it had reported. Taking a request out of the goal by hand doesn't.
- At the limit no new request starts from the goal until the person raises it. **It never stops an agent that is
  already running**, so the total can end above the limit, and the page says so.

## Before a request starts

New request for a goal's task checks what this computer already knows, with fixed rules and no AI
(`app/src/model/readiness.ts`, `src-tauri/src/worktrees.rs`):

| Finding | Holds the start |
| --- | --- |
| the project's folder is gone, or isn't a git repository | yes |
| the chosen agent can't run here | yes |
| the branch it starts from is behind its remote, as last fetched (nothing is fetched) | no |
| a running request in the project already changed a file the words name | no |
| the words are only a title | no |

Each has its next press. For the cloud or another computer only the words are checked.

## Storage and sharing

`goals.json` sits beside `requests.json`: versioned, bounded, readable only by its owner and written whole. A damaged
file is set aside. A file from a newer Vix Code is left alone and goals are read-only until the app is updated.
Version 2 adds limits and templates. A file that uses neither is still written as version 1, which an older Vix Code
reads.

Version 3 adds the team a goal is shared with and the notes of it that are only here, and is written only when a goal
has either.

A goal stays on this computer until the person shares it. A team request in a goal that isn't shared is still shared
as before, and the page says which part the team sees.

## Shared with a team

**Share with the team** (the page, its menu) is there only while the team's server answers `goalList` and the person may
write in the team. An older server, or one with team goals switched off, doesn't, and nothing offers it. The sheet says
who can read the goal, which tasks follow requests the team doesn't have (only the task's words go) and which notes go:
the person's own are ticked, an agent's words aren't. It can't be taken back to one computer; it's archived for everyone
and can be brought back (Archived team goals, in a goal's menu and Quick Open).

- **The team's server keeps** the name, outcome, date, team project, tasks and shared notes. The page is the same as for
  any goal and is drawn from the server's copy (`mergeGoal`, `app/src/model/goalShare.ts`).
- **This computer keeps** the limit, a request that isn't the team's, results passed over, the local project and notes
  not shared. A new note in a shared goal starts here and says so; **Share with the team** on it sends it.
- **A task whose request the person may not see** is "A request you can't see": it can be moved and nothing else, and
  isn't counted, started, queued for the night or given to an agent.
- **A change** shows at once and is sent as its own small write, one at a time for each goal, naming the revision it was
  made from (`goalOps`, `teamGoalStore.ts`). If someone changed or removed the same task, note or words meanwhile, the
  server refuses it, the page shows theirs, says who, and offers the person's words to copy. A shared note is saved with
  a press, not while typing. With no connection the change waits with Try again and Discard, and is sent again as the
  same operation. Quitting before that loses it, except a note, which stays on this computer.
- **Other people's changes** come by a hint on the team's topic that says which goal to read again (ids only), and
  without it by reading: the list each minute (every 5 while live), an open page every 30 seconds.
- **Every text** passes the same check for passwords and keys as anything else that leaves this computer, and the calls
  go through Rust's checked list (`backend.rs`).
- **Viewers and commenters** read it. A goal that can't be read now (signed out, removed from the team, switched off)
  shows as last seen where it was shared from, and can't be changed.
