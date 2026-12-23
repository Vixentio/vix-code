# Night shift

One queue of drafts and goal tasks that runs in order between two times, and one report of what came of it. It lives
under Tasks › Night shift; its report is also in Needs you.

## The model

`app/src/model/night.ts` (pure) decides, `app/src/nightStore.ts` acts, and `src-tauri/src/night.rs` keeps the file
and the time.

- **Queue:** up to 50 drafts or goal tasks, each with its agent and its mode. It holds ids and a short title, never
  the instruction: the words are read from the draft or the goal when a request starts. A goal without a project on
  this computer isn't offered.
- **Settings:** when it starts (now, or a time today), when it ends, how many run at once (1 to 4), the most requests
  it starts, an optional limit on reported cost, and an optional other agent for usage limits.
- **States:** being put together, on, paused, done. A queue can't be edited while it's on. One is kept at a time.

A request it starts is an ordinary request with one agent and no planner: the person's lessons and a goal's block go
with it in the same way. A goal block that looks like it holds a password or key isn't sent; that request says so.

## What stops it

Checked at every look, in this order:

1. **The end time.** What still runs is stopped where it is and can be continued. Nothing else starts.
2. **The spending limit.** The same, once the costs that agents reported reach it. Most agents report a cost when a
   turn ends, so it can be passed by what runs at that moment. An agent that reports none counts only as a request.
3. **An agent's usage limit.** The engine has already tried the agent's other sign-ins. The request waits when the
   reset comes before the end time, and stops otherwise. Later requests of that agent wait or stop with it. Another
   agent takes the requests that haven't started, and only if the person chose one.
4. **The number of requests.**

A task of a goal shared with a team never starts here, also when it was queued before the goal was shared: a teammate
could change what the agent is told while nobody is here to read it.

A goal's own limit (docs/goals.md) holds here too: at it, that goal's tasks aren't started and say so, and the queue
goes on with the rest.

A question that needs a person parks its request, and the queue goes on. Nothing is accepted, published or merged by
the queue.

## Modes

Each request runs in the mode chosen for it (Auto at first). Never ask goes through the app's existing native question
at Start, for each project and agent that would run in it, the other agent included. Saying no starts nothing.

An agent that works without asking can't run in Always Ask. The queue refuses the pair when it's chosen, for the other
agent too, and Start checks again.

## Sleep, restart and the engine

While it's on, the computer is kept awake by the same mechanism as hosting (`power.rs`). With the lid closed that needs
the setting in Settings › Hosting. Rust ticks every 15 seconds, because a hidden window's own timers can be held back.

After five minutes without a tick the computer slept. After that, after a restart, and after the engine stopped, the
queue is paused: it says what happened and offers Continue. It never goes on by itself. An agent that was running
before a sleep does go on when the computer wakes, so the end time and the spending limit still stop it.

## The file

`night.json`, beside `requests.json`: versioned, at most 256 KB, written whole and only readable by its owner. A
damaged file is set aside; a newer app's file is left alone and the page is locked. It never leaves this computer.
