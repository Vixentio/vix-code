# Contributing to Vix Code

Thank you for helping. This page says how to set up, what a change must pass, the rules every change keeps, and where
the common kinds of change go. `docs/architecture.md` explains how the parts fit together, `docs/development.md` covers
the day-to-day loop, and `docs/glossary.md` lists the product's words.

## Set up

You need Rust (stable, 1.85+), Node 24 or newer (`package.json` › `engines`), and—if you want to run live coding
agents—an installed agent CLI and the engine binaries.

```sh
npm install
npm test                 # the app's unit tests (node --test)
npm run typecheck
node scripts/check-licences.mjs
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run notices:check    # compare bundled notices with installed packages and cached crates
sh scripts/placeholder-engine.sh
(cd src-tauri && cargo test)
```

### About the engine (closed-source binary)

The task engine (`vixentio-sidecar` and `vixentio-agent-guard`) is a **separate, closed-source binary** built outside
this repository. It is not open source under AGPL-3.0, and outside contributors cannot build it from source here. You
have three ways to work on Vix Code depending on what you are changing:

1. **UI, models and screens (browser preview, no engine or Rust build needed):** run Vite in `app/` and open the
   scripted preview states (`docs/development.md` › The preview). Every screen, theme and error state is reachable
   there with mocked IPC.
2. **Rust core, IPC and Tauri window (with the stand-in):** run `sh scripts/placeholder-engine.sh` to create empty
   sidecar stand-ins in `src-tauri/binaries/`. That lets `cargo clippy`, `cargo test` and `npm run dev` compile and
   run; the window opens normally and reports that no engine is bundled so live agent runs are disabled.
3. **Running live agents locally:** install a public macOS release of Vix Code and link its bundled binaries into your
   checkout with `scripts/link-engine.sh "/Applications/Vix Code.app/Contents/MacOS"` (or, for Vixentio maintainers,
   build the engine from the private app repository and pass its output folder to `scripts/link-engine.sh`), then run
   `npm run dev`.

Remove any placeholder or linked binaries in `src-tauri/binaries/` before committing (they are git-ignored).

## The checks a change must pass

CI (`.github/workflows/ci.yml`) runs on every pull request and on pushes to `main` and `claude/windows-*`.

The `web` job, on Ubuntu with Node 24:

1. `npm ci`
2. `node scripts/check-licences.mjs`
3. `cargo fetch --locked --manifest-path src-tauri/Cargo.toml`
4. `node --test scripts/tests/*.test.mjs`
5. `npm run notices:check`
6. `npm run typecheck`
7. `npm test`
8. `npm run web:build`

The `rust` job, on `macos-15`, `ubuntu-24.04` and `windows-2022`, in `src-tauri`, after `scripts/placeholder-engine.sh`
and an empty `app/dist/index.html`:

1. `cargo fmt --check`
2. `cargo clippy --all-targets -- -D warnings`
3. `cargo test`

Run the same commands locally before you open a pull request. `docs/development.md` › The checks says what each one
checks and where the Windows and Linux runners differ from macOS.

## The rules a change keeps

### The webview is untrusted

The webview draws the UI. It holds no token, makes no network call of its own and names no path. Treat everything
page script could do as something an attacker could do (`docs/security-notes.md`).

- **Rust is the list of what the webview may ask.** Every command it can call is in the `generate_handler!` list in
  `src-tauri/src/lib.rs`, and `src-tauri/tests/capabilities.rs` pins that list. A new command means a deliberate
  change to both.
- **Check inputs in Rust.** Ids are UUIDs, words come from fixed lists, text is bounded, and a project's folder comes
  from the registry (`src-tauri/src/projects.rs`), never from the webview (`src-tauri/src/commands.rs`).
- **No new Tauri permission or plugin.** `src-tauri/capabilities/main.json` allows listening for the core's events and
  dragging and zooming the window, nothing else, and `capabilities.rs` pins it. A lane's preview window gets no
  capability at all. There is no shell, file system or HTTP plugin.
- **A widening is confirmed natively.** Turning hosting on, a policy that accepts or allows more, letting more people
  ask this computer, Bypass Permissions for a project and trusting a project file are confirmed in a dialog Rust
  shows (`src-tauri/src/confirm.rs`). Page script can't answer it. Narrowing never asks.
- **Failures are fixed words.** A command that fails answers a fixed word and a plain sentence
  (`src-tauri/src/failure.rs`). Never pass on a server's or the engine's raw text, a token, an absolute path or an
  email.
- **The content security policy stays strict.** `src-tauri/tauri.conf.json` has no `'unsafe-inline'` for scripts or
  styles in release builds, and `freezePrototype` is on. Don't loosen either.

### Styles and colours come from tokens

Colours, type and spacing come from the token files in `packages/ui/src` (`semantic.css`, `neutral.css`,
`agents.css`, `faces.css`, `base.css`) through Tailwind's token classes. Don't write a hex colour outside those files.
Don't add `<style>` elements, `style` attributes or JSX's `style` prop: the release content security policy has
`style-src 'self'`. Where a size or a place is known only at run time, set it on the element through the CSSOM
(`element.style.height = …`), as the app's `Select` places its list, `EventWindow` sizes a gap in a long list, and
the composers grow with their text. Where a library writes
its own `<style>` elements, the app mirrors them into constructed style sheets instead (`app/src/terminal/cspStyles.ts`
for the terminal, `packages/ui/src/affect/style.ts` for the affect components). `app/tests/tokens.test.ts` checks the
palette's contrast from the token files themselves.

### People's and agents' words go through the safe Markdown components

Agents' and the planner's words, and a teammate's request as its author wrote it, are content, never markup. Render
Markdown with `Markdown` or `InlineMarkdown` (`app/src/ui/Markdown.tsx`), which draw the tree
`app/src/model/markdown.ts` parses: no `dangerouslySetInnerHTML`, no inline styles, links that show their address
instead of navigating, and images that stay text. Everything else stays plain text: titles and names from the server,
the person's own words, tool rows, paths, diffs and terminal output. Nothing is ever rendered as HTML.

### Lists, sheets and the keyboard

- **Every list uses the app's `Select`** (`packages/ui/src/Select.tsx`), never a native `<select>`. It draws its list
  on the page's body (a portal), so a dialog, a scrolling pane or a transform never clips it, and its keys are
  `selectKeys.ts`'s. Give it a `label`: that is its accessible name.
- **Every sheet drawn over the scrim uses `useDialogFocus`** (`app/src/ui/dialogFocus.ts`): it is
  `role="dialog"` with `aria-modal="true"`, keeps Tab inside it and gives focus back to what opened it when it closes,
  as `ForkSheet`, `RemoveRequest`, `RestartEngine` and `NewBotSheet` do. A native `<dialog>` opened with
  `showModal()` (`Move`, the take-over sheet in `HostRequestCard`) keeps focus itself.
- **Single-key shortcuts never act inside a field or a modal sheet.** `isTypingTarget` in `app/src/ui/shortcuts.ts`
  counts anything inside `[aria-modal="true"]`, so a letter pressed on a sheet's button never reaches the lane behind
  it.

### Accessibility

- **Every control has a name.** A button with only an icon has an `aria-label`; a field has a `<label>` or an
  `aria-label`.
- **One name per switch.** A switch is one `<button role="switch">` with `aria-checked` and one name (its
  `aria-label`, or the label it sits in); `SwitchTrack` (`packages/ui/src/Switch.tsx`) is only its drawing and is
  hidden from assistive technology.
- **State is never colour alone.** A state is a dot and a word (`StatusDot`) or a glyph with its own shape
  (`StateGlyph`), never a colour by itself.
- **The sidebar is a tree** (`app/src/ui/Tree.tsx`, WAI-ARIA's tree pattern): `role="tree"`, `treeitem`s that hold
  their row and, when they have children, a `role="group"`, with `aria-level`, `aria-setsize`, `aria-posinset`,
  `aria-expanded` and `aria-current="page"` set from the items. It is one tab stop (a roving `tabindex`), and its keys
  are `app/src/ui/treeKeys.ts`'s. New rows in the sidebar go inside it as tree items.

### Dependencies

Vix Code is licensed under AGPL-3.0-only and may hold only code it can redistribute under that licence.

- A new npm dependency that ships in the window must be under a licence in `npmLicences`, and a new crate under one in
  `crateLicences` (both in `scripts/lib/shipped.mjs`). `node scripts/check-licences.mjs` fails otherwise.
- After adding one, run `npm run notices` and commit the regenerated `app/src/generated/licences.txt`.
  `npm run notices:check` compares it with the locked inputs (`THIRD_PARTY_NOTICES.md`).
- The coding agents' marks live in `app/src/ui/AgentMarks.tsx` and their colours in `packages/ui/src/agents.css`, and
  nowhere else. `scripts/check-licences.mjs` fails when an agent's mark appears in another file.

### Commits

Make small commits with a plain English subject that says what changed, and a short body that says why when it isn't
obvious. Look at `git log` for the style.

## How to add a screen

1. **A model** in `app/src/model`: pure functions and types that turn answers into what the screen shows. Models don't
   call IPC; the store (`app/src/store.ts`) calls the ports in `app/src/ipc.ts` and applies the results.
2. **A view** in `app/src/ui`: a React component that reads the store (`app/src/ui/useStore.ts`). A new top-level page
   is a new `View` kind in `store.ts` and a branch in `app/src/ui/App.tsx`. If it has commands or keys, add them to
   the palette (`app/src/ui/palette/items.ts`) and the shortcut registry (`app/src/ui/shortcuts.ts`).
3. **A preview state** in `app/src/preview` (below), so the screen can be looked at in a browser.
4. **Tests** in `app/tests`, named `<thing>.test.ts`, using `node:test`. Test the model directly; test the store with
   fake ports.

## How to add a preview state

A preview state is a `?preview=…` scenario, or a switch (`&name=value`) on one, that answers the screen's commands as
Rust and the engine would (`docs/development.md` › The preview).

1. For a small screen, add the scenario's branch to `installPreview` (its answers) and `seedScenario` (what the
   store shows) in `app/src/preview/preview.ts`. For a larger one, give it a file of its own beside it, as
   `localBots.ts`, `usage.ts` or `previewWindow.ts` do, with its switches in its header comment, and call it from
   `preview.ts`.
2. List the scenario and its switches in the header comment of `app/src/preview/preview.ts` (or the file's own
   header).
3. Answer only in the shapes Rust and the engine answer, with Rust's fixed refusal words. Nothing in a preview reaches
   a real engine, account or server.
4. Look at it in both themes (`&theme=light` and `&theme=dark`) and at a small window.

## How to add a shortcut

Shortcuts are declared once in `app/src/ui/shortcuts.ts` (`docs/development.md` › The keyboard shortcut registry).

1. Add its id to `ShortcutId`, its entry to `SHORTCUTS` (label, scope, key, modifiers, the chips people read, and a
   `where` when it acts only in one place) and its place in `SHORTCUT_ORDER`.
2. Handle it where its scope listens. `app/src/ui/palette/useCommands.ts` handles the `app` scope's keys and runs them
   as palette commands.
3. If the menu bar shows it, give it an `accelerator` and the same accelerator in `src-tauri/src/menu.rs`.
4. `app/tests/shortcuts.test.ts` fails when two shortcuts of one scope, or of the scopes that always listen, share
   keys, or when the menu and the registry disagree.

## How to add a capability word

The engine says what it can do in `hello`'s `capabilities` (for example `sideChatV1`, `forkV1`, `pauseV1`,
`usageV1`, `botsV1`). Rust decides from them, and the window reads only Rust's answer.

1. In `src-tauri/src/features.rs`, add a `Feature`, a field on `Features` (with its JSON name), its word in
   `Features::from_hello`, its case in `Features::get` and its fixed refusal in `refusal`. A word missing on Windows
   means the platform only for hosting, Publish and Move to cloud; for anything else a missing word is an older
   engine.
2. In the Rust command that calls the method, refuse first when it isn't available
   (`features::refusal(Feature::…, session.features.…)`, as `thread_fork` in `src-tauri/src/lanes.rs` does).
3. Add the feature's name to `EngineFeature` or `LaneFeature` in `app/src/ipc.ts`, and leave the control out (or say
   why) when the engine's status doesn't say `available`.
4. Add it to the preview's `features` in `installPreview` (and to `&lanes=old` when it is a lane control).
5. Test it in `features.rs`'s tests and in `app/tests/engineFeatures.test.ts`.

## How to add a Rust command

A command is something the webview may ask Rust. Every one is a deliberate widening of what page script can do.

1. Write it with `#[tauri::command]` in the module it belongs to. Take ids as `Uuid`s and words from fixed lists,
   bound every text, and never take a path, an address or a command line from the webview. Answer a `Failure`
   (`src-tauri/src/failure.rs`) with a fixed word and a plain sentence.
2. Add it to the `generate_handler!` list in `src-tauri/src/lib.rs`, and to the pinned list in
   `release_builds_contain_no_test_hook_and_the_command_list_is_pinned` (`src-tauri/tests/capabilities.rs`) at the
   same place. The test compares the two lists exactly.
3. If it widens what this computer allows, ask a native confirmation first (`src-tauri/src/confirm.rs`).
4. Add its typed call to `app/src/ipc.ts`, its answer to the preview's mock in `app/src/preview/preview.ts`, and its
   tests in the module's `#[cfg(test)]` block.
5. Describe it in `docs/security-notes.md` › What the webview may call.

## How to add an engine method

The engine (`vixentio-sidecar`) is in Vixentio's app repository (`Packages/VixentioHost`). A new method there is
reached from the window only through a Rust command (above) that calls it on the engine's session, never by passing a
method name from the webview.

1. Add the method and its tests to the engine, with a capability word in its `hello` when older engines lack it.
   Run the engine's targeted suites (`docs/development.md` › The engine's suites).
2. Add the capability word on this side (above), then the Rust command that checks its inputs, refuses with the
   feature's fixed refusal when the engine lacks it, and calls the method with a deadline (as `src-tauri/src/lanes.rs`
   calls `thread.fork`).
3. If the engine sends new notifications, fold them into the store's state in `notification()` (`app/src/store.ts`)
   through a pure model, with tests.

## How to add a server action the webview may ask

The webview reaches Vixentio's server through one command, `backend_call` (`ipc.ts` › `backend.call`), which
`src-tauri/src/backend.rs` checks before it adds the person's token.

1. Add the action's name to `SHARING_ACTIONS` (or `CHAT_ACTIONS` for the `chat` function). Anything not listed is
   refused with `notAllowed`.
2. If the action should pass only with exactly the fields the server reads, add it to `VALIDATED_SHARING_ACTIONS` with
   its `Shape` (built from `must`, `may` and `Check`). Anything else in the body is refused before it is sent.
3. If the answer carries more than the window needs, narrow it in `narrowed` (as `month_meter`, `team_computers`,
   `pause_state` and `trigger_saved` do).
4. If the action widens who may use this computer, it doesn't go on the webview's list. It goes in
   `CONFIRMED_SHARING_ACTIONS` and is sent by a Rust command after a native confirmation (`backend::call_confirmed`,
   as `host_set_access` does).
5. Add allowed and refused cases to the tests at the end of `backend.rs` (for example
   `only_listed_functions_and_actions_pass_and_sharing_gets_its_protocol` and
   `bots_reads_and_light_controls_pass_only_with_their_own_ids`).
6. Describe the action in `docs/security-notes.md` › What the webview may call.

The server checks the caller's role again on every call. The list narrows what the app may ask; it grants nothing.

## How to add an agent

On the app's side, an agent is one entry in `AGENT_REGISTRY` (`app/src/model/agentRegistry.ts`): its id, names, mark,
brand colour, install and update lines, who picks its model, and its capabilities for older engines. If its vendor's
mark is available, it goes in `app/src/ui/AgentMarks.tsx` with its colour in `packages/ui/src/agents.css`, and a row
in `THIRD_PARTY_NOTICES.md`. `app/tests/agentRegistry.test.ts` checks the table.

To let Vix Code keep it up to date, add a row to the table in `src-tauri/src/agent_install.rs` with its published package
and its maker's own documented way of updating, and say where that is documented. Without a row it's left alone.

The engine decides which agents exist and runs them (`agents.list`, `src-tauri/src/agents.rs`). That side lives in
Vixentio's app repository, not here. Rust passes an agent's id through as data, only when it is well formed.

## Reporting a security problem

Don't open a public issue. Follow `SECURITY.md`: report it privately through GitHub's private vulnerability reporting
on this repository.
