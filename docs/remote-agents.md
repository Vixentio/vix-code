# Agents on another Mac over SSH

A request can run on a Mac the person already reaches with `ssh`, with Vix Code's own engine beside the agent: the same
permission modes, permission cards, Review and checkpoints as here. No port is opened there, and no server takes part.

Code: `src-tauri/src/remote.rs` (the core, with the scripts that run there), `app/src/remote/` and
`app/src/ui/RemotePages.tsx` (the window), and in the engine `RemoteEngine.swift` (`--remote`, capability
`remoteEngineV1`). An engine without that capability is refused, so the app must ship one that has it.

## How it works

1. **The engine is the one of this app.** Vix Code starts `vixentio-sidecar --remote` there over `/usr/bin/ssh`, run the one
   way `machine.rs` runs it, and speaks JSON-RPC on that connection's own stdin and stdout.
2. **Set up is a press.** A sheet says what is copied (the engine and its guard, with their size), where
   (`~/.vix-code/engine/<checksum>/`), and that nothing else of this computer goes along. Each file is sent on ssh's stdin
   to a temporary name, checked there against its SHA-256, and gets its name only when it matches. Both are checked again
   each time before the engine runs. A new version of Vix Code has another checksum, so it asks again; nothing is updated
   by itself. **Remove** deletes `~/.vix-code/engine`.
3. **A request** takes a folder on that machine, a mode, an agent and the words. The engine makes its copy there, under
   `~/.vix-code/data/<machine id>/`, and the agent signs in with what is on that machine.
4. **Its pages are its own.** A machine has a page (its state, a new request, its requests), and a request a page with the
   conversation, the questions, and its changes. They're opened from the machines sheet (Agents), New request's Run on
   (the words go along; attachments and the other choices don't), and the sidebar, under the machine's name.

## What works

Start, live conversation, permission cards (Allow once, Always allow, Deny), plan approval, steer, stop, follow up after a
stop, the changed files with their diffs, the turns with what each changed, going back to a turn, and removing a request
with its copy.

## What isn't offered, and why

| Not there | Why |
| --- | --- |
| Any machine but an Apple silicon Mac with macOS 14 or later | The engine in the app is built for those. The page says so in a sentence, and the terminal on that machine works as before. |
| Publish, pull requests | They run in the person's own folder with their own git and gh, here. The branch is on the other machine; the page says which, and where the copy is. |
| Terminal in the copy, browser, dev server, environment file | They act on this computer's files and ports. A terminal on the machine and its ports work as before, from the machine itself. |
| Files panel, open in editor, attachments, trying a change in the folder | They read or write paths of this computer. |
| Teams, hosting, cloud, bots, coordinators, sign-ins and gateways, personal variables, connectors | They need credentials or content of this computer. The engine there refuses their methods as well. |
| More than one agent on a request, forks, the queue, comments on lines, model and effort | Left out of this version. The agent uses its own default model there. |

## A folder there is never one here

A path such as `/Users/sam/acme` can exist on both. Nothing decides by comparing paths:

- A request there is `{ machine, thread }` in Rust and in the window (`RemoteRef`), and has its own commands
  (`remote_*`), its own event (`remote://event`), its own store and its own pages. It's never in the list of local
  requests, so nothing written for those can be asked about it.
- The core keeps the ids each machine's engine answered or was given. A `remote_*` command refuses any other id, and the
  local engine has never heard of these, so a local command with one fails.
- The pages import neither the local store's requests nor `ipc.ts`; `app/tests/remotes.test.ts` holds them to that.
- A project there gets an id made from the machine and the folder, never one of a local project.
- Paths from there are words on the page. No command takes one back but the folder of a new request, and that one goes
  only to that machine's engine.

## When the connection goes

- ssh notices within 45 seconds (`ServerAliveInterval`), and the page says that the machine can't be reached. What was
  known stays on the page, marked as from before; nothing reads as finished or failed because of it.
- **The agent there stops.** The engine stops its agents when its stdin closes. A connection that just goes silent may not
  close there for hours, so the engine also stops when it has heard nothing for five minutes; Vix Code says something
  every 20 seconds. The changes so far stay in the copy.
- **Reconnect** starts an engine there again. One that still runs from before is asked to stop first, then ended: two
  engines never work on one data folder. Its requests come back, and one that was working reads Stopped, with Resume.
- Quitting Vix Code, Disconnect and removing the machine end the connection the same way. The interface says that the
  agents there stop, and quitting while one works asks first.

What the page showed is kept on this computer (`remote/<machine id>.json`), so it can be read while the machine is away.

## The bell, notifications and the Dock's count

A question or a plan there, a change that finished and a failure reach the places a local request's do, under the same
settings and the same rule about what's on screen (`app/src/attention.ts`). The words name the machine: "acme on studio
needs you". A row or a notification opens the request's page; a question is answered there, not from the row.

- **One id made here stands for the request** (`RemoteRequest.notice`). The bell, the core's report, the menu-bar item and a
  notification hold that id and never a thread's from another machine; only `remoteStore.named` turns it back into the
  machine and the thread. `app/src/remote/attention.ts` makes the rows, and `remoteAttention.test.ts` holds them to it.
- **A connection that ended while an agent worked there is told once**, however many agents worked there and however often a
  Reconnect fails. A Reconnect that works says only what is new, such as a change that finished meanwhile. Kept requests
  that come back at start say nothing.
- **What finished leaves the bell when the person has looked at it**, also after a restart, since no Publish ends it there. A
  question counts only while the machine is connected.
- Text from there is one plain, bounded line, and the project's and the machine's names are cut so that both still fit.

## Security

`docs/security-notes.md` › Agents on another machine has the rules and where each is kept.

## Tests

`src-tauri/src/remote.rs` runs the scripts through a stand-in for ssh that runs the command here in a temporary home. With
`VIXCODE_REMOTE_E2E=<folder>` (debug builds of `vixentio-sidecar`, `vixentio-agent-guard` and the engine's `fake-claude`)
one test goes the whole way with the real engine: set up, a permission card, Review, the diff, a lost connection,
Reconnect, Resume and removal. **It must start the fake agent only.** `HOME` alone doesn't do that: the engine finds the
person's real home and their real, signed-in agent. The test therefore also sets `CFFIXED_USER_HOME`, names the fake
agent, and checks for the fake's own words. `?preview=threads&remote=<scene>` shows the pages (`app/src/preview/remote.ts`).

## Not tried

No real second Mac was used: tests run ssh's part with a script that runs the command here in a temporary home. Open
until someone tries it: an agent whose sign-in is in the other Mac's login keychain (it can be locked over ssh), folders
that macOS protects (Documents, Desktop) for programs started by ssh, a very slow connection, and the other Mac asleep.
