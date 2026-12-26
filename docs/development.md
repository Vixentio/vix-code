# Development

The day-to-day loop: looking at screens in a browser, the checks, the scripts, the debug test hook and switches, the
tests, the keyboard shortcut registry and the design tokens. Setup and the rules a change keeps are in
`CONTRIBUTING.md`; how the parts fit together is in `docs/architecture.md`.

## The preview: the window in a browser

Most UI work needs neither the Rust core nor an engine. Start the app's Vite server:

```sh
npm run dev -w app
```

Then open a preview state, for example `http://127.0.0.1:1420/?preview=threads`. The server listens on `127.0.0.1`
port 1420 (`app/vite.config.ts`). `app/src/main.tsx` loads `app/src/preview/preview.ts` only in development and only
outside Tauri. It mocks Tauri's IPC, plays a scripted engine and answers server actions as the server would. Nothing
in it reaches a real engine, account or server.

The scenarios are listed in the header comment of `app/src/preview/preview.ts`, and each sibling file in
`app/src/preview/` lists its own switches in its header. The scenarios, by `?preview=`:

- `signin`, `firstrun`: signing in (`&google=1|waiting|failed`, `&fail=invalidCredentials|offline|rateLimited`) and the
  first minutes (`&account=1`, `&team=owner`, `&projects=1`, `&agents=none|old`, `&gh=missing|signedout`,
  `&checklist=open`, `&section=account`).
- `settings`: Settings pages (`&section=general|agents|accounts|hosting|connectors|slack|account|projects|workspaces|team|licences|about`, `&slack=…` for the Slack app's states (`slack.ts`), `&diag=1` opens the diagnostics preview on About).
- `threads` (the default): three requests. `&states=1` adds a failed, a stopped and a finished one without changes, so
  the tree shows every state's shape; `&finished=1` finishes without changes.
- `&pages=one|several|split|menu|projects|closing|find|quote|beside|none` on any of them: a project's own terminals, as
  tabs of the strip (`terminal.ts`). `scripts/check-terminal-fit-webkit.swift` measures the terminals in real WebKit.
- `&web=empty|page|linked|menu|refused` on any of them: a browser tab of the strip, with a drawing where the system would
  draw the page (`browserTabs.ts`). `xcrun swift scripts/check-browser-tab-webkit.swift` makes the moves the app makes with
  a page's view in real AppKit and WebKit, and `xcrun swift scripts/check-agent-page-webkit.swift` shows that a page nobody
  sees goes on drawing, which an agent's needs. `&browser=agent|waiting|failed|window` on `environment` shows a lane's
  Browser view (`browser.ts`).
- `laneplan`: an agent's own plan waits, a long one (`lanePlan.ts`: `&plan=short|refused|stopping|blocked`, `&several=1` for
  two agents, `&plans=older` for an engine that takes no answers and no words at a plan). `&briefs=long` on `plan` gives
  each agent a part of several sentences.
- `plan`, `lanes`, `agents`: a plan to approve, an approved plan's lanes and the agent picker. `&open=lane` opens an
  agent on the right, `&tab=terminal` a scripted terminal (`terminal.ts`), `&tab=raw` the raw view, `&turns=1` three turns with
  checkpoints (`turns.ts`: `&rewind=confirm|done`, `&diff=turn`), `&notify=1` the notifications the attention rule
  would send (`notify.ts`), `&conflict=1` blocks the credit note's lane, `&agents=claude` puts every lane on Claude
  Code, and on `agents`, `&stage=plan|lanes` shows a plan's per-row agents or its lanes.
- `&page=search` on `lanes`: Search sessions (`sessionSearch.ts`: `&q=…`, `&sessions=on|reading|failed|declined|none`,
  `&scope=`, `&agent=`, `&when=`, `&open=session|elsewhere`, `&continue=folder|gone`, `&found=none`). `&sessions=` works on
  `settings&section=general` too.
- `needsyou`: one of each thing that waits on the person (a question, a plan, a review and a request for this Mac), on
  Needs you.
- `environment`: project trust and the dev server (`&state=running|failed|stopped`, `&fallback=1`). With
  `&state=running`, `&window=open|picking|picked|cancelled|navigated|nopick|unsupported|refused` shows the lane's
  preview window and the element picker (`previewWindow.ts`).
- `review`, `cloudreview`, `cloud`, `cloudplan`, `move`: Review and Publish (`&blocked=1|install`; `&app=failed|left` for
  an agent that failed and for going on without it, the other scenes in `finish.ts`), a cloud result held for approval
  (`&state=…`, `&change=…`; with `&state=published&open=pull` its pull request's page, `&rounds=1` where cloud rounds are
  offered, `&ship=rounds` with them on), a cloud lane, a cloud plan (`&stage=approve`) and Move to cloud (`&asked=1`,
  `&refused=1`).
- `across`: one change across two projects (`across.ts`: `&stage=running|review|partly|links|linked|new|choose`,
  `&open=web`, `&view=thread`), and one plan for both (`&stage=planNew|planning|plan|planFailed`; `&coordinate=single` is
  an engine that can't).
- `refused`, `team`, `teamthread`: a start without the planner, viewers with a suggestion, and a team project's
  request on this computer.
- `work`: Team work. `&open=1|runs|review|input|answer|draft|published|viewer|restricted|lost` opens a request
  read-only (`teamRequest.ts`); `&meter=limit|none` and `&computers=none|open` change the team's header
  (`glance.ts`).
- `computers`: New request on another computer (`computers.ts`: `&open=menu`, `&refuse=<code>`, and the request sent,
  `&ask=waiting|asleep|starting|declined|failed|expired`).
- `bots`: the teams' routines and team agents (`bots.ts`: `&bots=empty|readonly|refused|paused`,
  `&select=agent|mine|mine-paused`, `&sheet=new|edit|cron|refused`, `&confirm=delete`).
- `localbots`: bots on this computer (`localBots.ts`: `&chat=<state>` for talking with one:
  digest, working, reading, waiting, answered, edited, long, kept, failed (`&problem=<word>`), stopped, ask, request, done,
  noproject, suggested, older; `&open=<n>`, `&tab=sources|settings`,
  `&sheet=new|brief|ci|reviews|blank`, `&localbots=old`, `&team=1`, `&recent=1`,
  `&connectors=listed|none|missing|older`, `&accounts=listed|stale|none|older|all|six` for accounts connected through
  Vixentio (listed with the leftovers of unfinished sign-ins, one card per app; `stale` makes a bot name a leftover and a
  gone account, `all` connects all 34 apps, `six` is an older server that offers the first six), `&apps=<words>` to
  search the apps left to connect, `&at=accounts`, `&card=<app>` to open an app's card and `&disconnect=ask` to press its Disconnect, and
  `&connect=never` for a connect whose sign-in never finishes, `&plan=full|over|paid|refused` for what the plan holds, and
  `&figma=files|none` for a bot that reads Figma; `&sheet=design` is its template). To preview a Notion reconnect on the bot's
  Connectors tab or in Settings, add `&completion=connected|expired|someone_elses_connection|composio_refused|rate_limited|unauthorized|connectors_unavailable|port_busy`.
- `usage`: Usage (`usage.ts`: `&engine=old|none`, `&signedout=1`, `&team=none`, `&requests=none`, `&expand=1`).
- `hosting`, `settings`: hosting (`&view=settings|ask|run`, `&takeover=1`, `&backend=codex`) and Settings
  (`&section=general|agents|projects|hosting|connectors|account|about|licences`, `&update=ready|failed|unset`,
  `&login=on|off|approval|unavailable|fails` for Launch at login, `&awake=off|unavailable|approval|waiting|battery|on|problem|fails`
  for Keep awake with the lid closed (`on` also shows the status bar's Keeping awake); on `connectors`, the same `&accounts=…`,
  `&card=<app>` and `&disconnect=ask`).
- `restored`: the window after a restart (`restored.ts`: `&remove=1`, `&select=review|gone`, `&held=1` for a held
  queue, `&published=2`, `&fold=open`, `&earlier=N` for a long lane's earlier messages on disk, read back as you scroll
  up, and `&earlier=fails` for a read that fails).
- `markdown`: one long agent message with every Markdown construct (`markdown.ts`).
- `longstream`: one lane with a long history (`longStream.ts`). `&items=N` sets its length (500 by default, up to
  20,000), `&live=1` then appends 20 events a second for 30 seconds.
- `faces`: the bots' pictures on one sheet (`faces.tsx`): every character at 16, 24, 40 and 96, on each surface, the rings and the picker.

Switches that work on any scenario:

- `&theme=light|dark` draws the window in that theme whatever the system's appearance. Look at both.
- Extra windows open as browser pop-ups (allow them), drawn by the first page as in the app; `&windows=off` shows a
  computer that has none.
- `&palette=1` opens the command palette (`&q=…` types a query) and `&keys=1` the Keyboard shortcuts sheet.
- `&find=<words>` opens Find in a lane with a query.
- `&queue=1` queues two follow-ups for the followed lane, and `&comment=open|sent` opens or sends a comment on a diff
  line (`steer.ts`).
- `&attach=composer` pastes a screenshot into the followed lane's composer and picks a file with Attach (the chips),
  `&attach=sent` sends the lane a message with both (thumbnails in the conversation), and `&attach=refused` tries a
  file Vix Code doesn't attach (`attachments.ts`). `&attach=secret` attaches a config file and notes and presses
  Send, so the scanner's findings show with Remove and Send anyway; `&attach=unscanned` is an engine without
  `attachmentSecretsV1`, which takes no text files. `&lanes=old` is an engine without `attachmentsV1`.
- `&limits=reported|allowed|near|reached|signins|older|failed` gives the agents usage limits (`limits.ts`): the status
  bar's meters, the Usage panel they open and Settings › AI accounts. `signins` has two Claude Code sign-ins (read again
  in the panel), a plan and credits.
- `&signins=open` unfolds Claude Code's sign-ins in Settings › AI accounts (`settings&section=accounts`).
- `&agentupdates=card|states|cant|current|off|offline` shows the agents' updates (`agentUpdates.ts`): the one-time card
  on `newrequest`, and the rows of `settings&section=agents`. Nothing is looked up or updated.
- `&voice=ready|listening|asking|denied|noMicrophone|language|older` and the others in `voice.ts` show voice input on
  any scenario with a message box, with no microphone; `&voicelanguages=1` adds a second language. Without it there is
  no microphone button.
- On `threads`, `&live=1` shows Changes while the agent works (its edits read from its copy), and `&live=2&base=none`
  the same where the copy can't be compared.
- On `threads`, `&side=answering|answered|refused`, `&fork=sheet|made|refused` and `&pause=requested|held` show a
  lane's side chat, fork and pause (`laneControls.ts`). `&lanes=old` is an engine before protocol 1.10, with none of
  them.
- `&engine=died` stops the engine 1.5 s in while the window stays; `&engine=needsRestart|restartWaiting` shows a lost
  child reaper; `&restart=ask|failed` opens or fails Restart engine.
- `&startup=slow|failed` holds or refuses the first read of the core, and `&confirm=no` declines the native
  confirmations.
- `&platform=windows` shows a Windows engine with hosting, Publish and Move to cloud withheld.
- `&unknown=1` and `&listed=1` (`&others=1`) add agents the app's table doesn't know or the engine lists but doesn't
  run.

To see the real app, run `npm run dev` (`tauri dev`) with an engine linked.

## The checks

Run what CI runs before you open a pull request. Each command and what it checks:

```sh
node scripts/check-licences.mjs     # only code that can be redistributed under AGPL-3.0; agents' marks in one file
node --test scripts/tests/*.test.mjs  # the scripts' own tests
npm run notices:check                 # the bundled notices match the locked npm packages and crates
npm run typecheck                     # tsc over the app and the affect components
npm test                              # the app's unit tests (node --test "tests/**/*.test.ts" in app)
npm run web:build                     # tsc, then Vite builds the window into app/dist
(cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test)
```

`npm run notices:check` reads Cargo's cache offline, so run
`cargo fetch --locked --manifest-path src-tauri/Cargo.toml` once first. To compile the Rust core without an engine
build, run `scripts/placeholder-engine.sh` first; `cargo test` also needs an `app/dist/index.html`, which
`npm run web:build` writes (CI writes an empty one).

### CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main` and `claude/windows-*`, in two jobs:

- **`web`**, on `ubuntu-24.04` with Node 24: `npm ci`, `node scripts/check-licences.mjs`, `cargo fetch --locked`,
  then the other five commands above that aren't Rust, in that order.
- **`rust`**, a matrix of three jobs on `macos-15`, `ubuntu-24.04` and `windows-2022`: the engine stand-ins and an
  empty `app/dist/index.html`, then `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test`
  in `src-tauri`. Linux installs the WebKitGTK and Secret Service headers first.

So CI runs four jobs. The Rust code differs by platform in a few places, so a change can pass on one runner and fail
on another:

- The debug test hook is macOS only (`#[cfg(all(debug_assertions, target_os = "macos"))]` in `lib.rs`, and
  `test_hook.rs` uses Unix sockets). Its own tests run only in the macOS job.
- The lane's preview window and the element picker are macOS only (`preview_support` in
  `src-tauri/src/preview_window.rs`); elsewhere Open preview uses the browser.
- The app's own page is `tauri://localhost` on macOS and Linux and `http://tauri.localhost` on Windows. Tests that
  name it choose by platform (the tests at the end of `preview_window.rs`).
- A Windows engine withholds hosting, Publish and Move to cloud (`src-tauri/src/features.rs`), so tests that check
  those refusals expect `notOnWindows` on Windows and `protocolMismatch` elsewhere.

### The engine's suites

The engine lives in Vixentio's app repository (`Packages/VixentioHost`, products `vixentio-sidecar`, and
`Packages/VixentioDeveloper` for `vixentio-agent-guard`). When a change needs an engine change too, run only the suites
it touches there, for example:

```sh
cd Packages/VixentioHost
xcrun swift test --filter "SidecarProtocolTests|SidecarBotTests|SidecarLaneControlTests"
```

The engine's suites for Vix Code are in `Tests/VixentioSidecarTests` (`SidecarProtocolTests`, `SidecarAgentTests`,
`SidecarBotTests`, `SidecarLaneControlTests`, `SidecarCheckpointTests`, `SidecarRestoreTests`, `SidecarPublishTests`,
`SidecarHostTests`, `SidecarTeamThreadTests`, `SidecarProcessTests` and others). Use `xcrun`: the `swift` on `PATH` can
be older than the package's tools version.

## The scripts

Each script says what it does in its header comment. These are the ones for daily work.

### `scripts/link-engine.sh`

Copies a build of `vixentio-sidecar` and `vixentio-agent-guard` into `src-tauri/binaries` under the names Tauri's
sidecars need (`<name>-<target triple>`). The engine is built in Vixentio's app repository; the header gives the two
`swift build` commands. A Windows engine comes as a folder with a `manifest.json`: every file is checked against its
SHA-256 first, and the runtime DLLs go to `src-tauri/binaries/windows-runtime`.

```sh
scripts/link-engine.sh <folder with the built executables> [target triple]
```

### `scripts/placeholder-engine.sh`

Writes empty stand-ins with the sidecars' names, so the Rust core compiles and its tests run without the engine. CI
uses it. `--windows-runtime` also writes a stand-in runtime folder for the Windows packaging check. Installers people
run always get the real engine (`scripts/fetch-engine.sh`, which checks the release pinned in `engine.json` by
SHA-256).

### `scripts/real-check-stack.sh`

Checks the real app signed in, against a local Supabase stack named `vixreal`, on macOS. It needs
Docker, the Supabase CLI, Deno, Python 3.9 or newer, a linked engine, and `VIXENTIO_APP_REPO` when the app repository
isn't in the sibling folder. Its subcommands, from `--help`:

- `up [--planner] [--cloud]`: starts or reuses the stack and prints the debug app's command. `--planner` serves
  `ai-gateway` with a fake model on 127.0.0.1 that answers `work.plan` with a fixed three-agent plan, and gives the
  owner local Pro. `--cloud` turns on the local cloud stand-in, so each cloud run gets a native `vixentio-host` on this
  Mac with `fake-claude`. A plain `up` turns both off again.
- `build-cloud-host`: builds `vixentio-host` and the test stand-ins from the app checkout (needs 6.5 GB free).
- `plan-check`: asks the planner as the owner and prints the plan's status and agent roles.
- `cloud-check [--stop]`: starts a cloud run as the owner and waits for its end; `--stop` stops it at review.
- `publish-fixture [--signed-out]`: makes `build/realcheck/publish` (a bare origin, a clone with one commit and the
  test-only `fake-gh`), with no stack needed, and prints the Debug-only `VIXCODE_GH` and `VIXCODE_GIT_ENV`.
- `publish-check [--signed-out]`: proves the Publish path without the app, in `build/realcheck/publish-check`.
- `host-session`: signs the owner in for the debug app (read through `VIXCODE_DEBUG_SESSION_FILE`).
- `teammate ask "words"`, `ask-bypass`, `steer`, `answer accept|decline`, `status`: act as a teammate asking this
  computer. `teammate presence` is skipped, and `host-mail` says there is no mail in this flow.
- `app launch`, `app text|window`, `app shot NAME`, `app click TEXT`, `app fill LABEL VALUE`,
  `app choose LABEL OPTION`, `app wait TEXT`, `app quit`: start the debug `Vix Code Dev.app` with its test hook in
  `build/realcheck/hook` and drive it (below). `app shot` saves to `build/realcheck/hook/shots/NAME.png`, and
  `app quit` stops only the app this command started, by PID.
- `down` removes the stack, its accounts and scratch files except logs; `down --keep-data` keeps them for the next
  `up`.

`VIXCODE_REALCHECK_STACK` and `VIXCODE_REALCHECK_PORT` use another throwaway stack while `vixreal` is in use.

### `scripts/internal-build-mac.sh`

Builds a Release app for the team's own use on the Mac that builds it, with the engine built from a checkout of
Vixentio's app repository. It runs `npm run notices:check` first. Nothing is notarized, uploaded or installed; the
result is `build/internal/Vix Code.app`. It signs ad hoc unless `APPLE_SIGNING_IDENTITY` names a Developer ID
Application identity, and `--local` points it at the local stack `VIXCODE_BACKEND_URL` and `VIXCODE_BACKEND_KEY` name.

```sh
scripts/internal-build-mac.sh <checkout of Vixentio's app repository> [--local]
```

### `scripts/release-mac.sh`

A public macOS release: the production app signed with Developer ID, notarized and stapled, the updater's archive and
`latest.json`, and a DMG, in `build/release/<version>/`. It uploads nothing. `--dry-run` skips notarizing and needs no
keys. The procedure, the keys and what to upload: `docs/releasing.md`. Its feed helpers are
`scripts/lib/release-feed.mjs` (tests: `node --test scripts/tests/release-feed.test.mjs`).

### Voice input's scripts

`scripts/build-voice-helper.sh` builds and signs `build/voice/Vix Code Voice.app` (macOS 26 SDK or later); the two
scripts above call it. `scripts/check-entitlements.sh <app>` checks that the helper alone has an entitlement, and only
the microphone's. `scripts/test-voice-helper.sh` runs the helper's own tests with a stand-in microphone, and
`scripts/check-voice-bundle.sh` the core's code against the real helper; neither opens a microphone. A build without
`--config src-tauri/tauri.voice.conf.json` (`tauri dev`, CI and `.github/workflows/release-macos.yml`) has no helper, so
it shows no microphone button.

### `npm run notices`

Regenerates `app/src/generated/licences.txt`, the notice file Settings › About › Open-source licences shows, from the
installed npm packages and Cargo's locked cache (`scripts/build-notices.mjs`). It works offline. Run it after
`npm install` and `cargo fetch --locked --manifest-path src-tauri/Cargo.toml`, and commit the result.
`npm run notices:check` compares the file with the locked inputs.

### The others

- `scripts/check-licences.mjs`: fails on code that can't be redistributed under AGPL-3.0, an agent's mark outside
  `app/src/ui/AgentMarks.tsx`, or a shipped dependency under a licence not in `scripts/lib/shipped.mjs`.
- `scripts/check-token-drift.mjs <website checkout>`: says whether `packages/ui/src/semantic.css` still matches the
  website's copy.
- `scripts/local-stack-check.sh`, `scripts/host-e2e.sh`, `scripts/team-thread-e2e.sh`: end-to-end checks against a
  throwaway local stack of their own, given a checkout of Vixentio's app repository. Each removes its stack on exit.
- `scripts/fetch-engine.sh`: downloads and checks the engine release for a platform (needs `GH_TOKEN`).
- `scripts/check-file-preview-webkit.swift`: tries to get out of an HTML preview in real WebKit, off screen (how to run
  it is at its top). Run it after changing `src-tauri/src/file_preview.rs`, its policy or its rules.
- `src-tauri/icons/icon.svg` is the source of the app's icon. After a change, run `npx tauri icon src-tauri/icons/icon.svg`
  (keep only the files that were there), then the next one. `app/src/assets/brand/vix-code-mark.svg` is the mark alone.
- `scripts/tray-icons.py`: makes the menu-bar icons from `src-tauri/icons/icon.png`.

## The debug test hook

A way for a local script to check the real test build's window without a screen-control tool
(`src-tauri/src/test_hook.rs`, `docs/security-notes.md` › The debug test hook).

- **Never in a release build, and only on macOS.** `lib.rs` declares and starts the module under
  `#[cfg(all(debug_assertions, target_os = "macos"))]`, so release builds and Windows and Linux builds contain none of
  it. It adds no command, and no other file reads `VIXCODE_TEST_HOOK`; `src-tauri/tests/capabilities.rs`
  (`release_builds_contain_no_test_hook_and_the_command_list_is_pinned`) checks all three.
- **Only when asked.** It listens only when the app is launched with `VIXCODE_TEST_HOOK=<absolute folder>`, on
  `<folder>/hook.sock` (0600). The folder is created 0700 and refused when it is a link, another user's or open to
  others.
- **What it does.** One JSON request per line: `eval` runs a script in the main window's page and answers its JSON
  value, `snapshot` writes a PNG of the web view inside the folder, and `window` answers the window's state.
- **What it can't.** It can't answer native sheets or dialogs: confirmations, the Keychain and the folder picker stay
  the person's. Requests are bounded (64 KB of script, 1 MB of answer, 10 s of waiting).

`scripts/real-check-stack.sh app …` uses it, and `scripts/lib/app_hook.py` is the same client for Python checks
(`Hook`: `text`, `wait_for`, `click`, `fill`, `choose`, `snapshot`, `window`).

- **`app click TEXT`** presses a button, link, menu item, tab, option, switch, checkbox or tree item by its name, or
  the element a CSS selector names. For a tree item (`role="treeitem"`) it presses the item's own row, so a click
  opens the request or folds the group as a person's click does.
- **`app fill LABEL VALUE`** types into the field with that label.
- **`app choose LABEL OPTION`** picks an option by its text in the list with that label. On the app's own `Select`
  (`packages/ui/src/Select.tsx`) it opens the list, which is drawn on the page's body, and presses the option; on a
  native `<select>` it sets the value. It fails with a plain sentence when the list has no such option.
- **`app wait TEXT`** waits up to 15 s for the page to show the words.

```sh
scripts/real-check-stack.sh app launch
scripts/real-check-stack.sh app click "<a request's title in the tree>"
scripts/real-check-stack.sh app choose "<the list's label>" "<an option's text>"
scripts/real-check-stack.sh app shot after-choose
scripts/real-check-stack.sh app quit
```

Build the test app beside an installed one with its own identity:

```sh
npm run tauri -- build --debug --bundles app --config src-tauri/tauri.dev-instance.conf.json
```

## Debug-only switches

A debug build (`tauri dev`, or `npm run tauri -- build --debug`) reads a few environment variables that a release
build ignores or never compiles. They exist for local checks against a local stack:

- `VIXCODE_BACKEND_URL`, `VIXCODE_BACKEND_KEY` and `VIXCODE_FUNCTIONS_URL`: the backend (`src-tauri/src/config.rs`).
  Debug builds default to the local stack at `http://127.0.0.1:54521` and its publishable key. A release build takes
  the URL and key only as values baked in at build time, with no default.
- `VIXCODE_ENGINE_DIR`: a local engine build instead of the sidecars beside the app (`src-tauri/src/engine.rs`).
- `VIXCODE_CLAUDE` and `VIXCODE_AGENT_ENV`: the agent's executable and its environment (`;`-separated pairs), and
  `VIXCODE_GH` and `VIXCODE_GIT_ENV`: Publish's GitHub CLI and its environment (`engine.rs`). `publish-fixture` prints
  the last two.
- `VIXCODE_DEBUG_SESSION_FILE`: keeps a local test account's session in a file instead of the Keychain
  (`src-tauri/src/auth.rs`), because every debug rebuild is a new binary the Keychain asks about.
- `VIXCODE_TEST_HOOK`: the test hook (above).
- `VIXCODE_TEST_PREVIEW_PORT`: the lane's preview window shows a stand-in page on that loopback port, and the picker
  takes that page's scripted click (`src-tauri/src/preview_window.rs`). A release build's picker takes only a click a
  person made.

Google sign-in is on in every debug build; a release build offers it only when built with `VIXCODE_GOOGLE_SIGN_IN=on`
(`scripts/internal-build-mac.sh` sets it for production unless the variable says `off`).

## Tests

- **The window**: `app/tests/*.test.ts`, run with `npm test` (`node --test "tests/**/*.test.ts"` in `app`). They test
  models, the store with fake ports, the shortcut registry, the tokens' contrast, the palette, the select's and the
  tree's keys (`selectKeys.test.ts`, `treeKeys.test.ts`), the windowed event list (`windowing.test.ts`) and sheets'
  focus (`dialogFocus.test.ts`). They need no DOM.
- **The scripts**: `scripts/tests/*.test.mjs`, run with `node --test scripts/tests/*.test.mjs`. The Python helpers'
  offline checks are in `scripts/lib/test_*.py`: `python3 -B scripts/lib/test_real_check.py`, and
  `python3 -B -m unittest discover -s scripts/lib` for the others.
- **The Rust core**: unit tests sit in each module's `#[cfg(test)]` block, and `src-tauri/tests/` holds the
  integration tests. `capabilities.rs` pins the webview's permissions and command list. `local_stack.rs` and
  `host_e2e.rs` skip themselves unless `scripts/local-stack-check.sh` or `scripts/host-e2e.sh` set them up. Run
  `cargo test` in `src-tauri`.

## The keyboard shortcut registry

`app/src/ui/shortcuts.ts` declares every shortcut once, in `SHORTCUTS`. Each entry has a label, a scope, the key
(`KeyboardEvent.key`), its modifiers (`mod` is ⌘ on a Mac and Ctrl elsewhere), the chips people read, and, for the
ones the menu bar shows, a Tauri `accelerator`. A key pressed just before is `after` (G then I).

- **Scopes.** `app`, `lanes`, `needsYou`, `composer` and `diff`, with their names in `SCOPE_LABELS`. Two
  shortcuts of one scope never share keys, and neither do the scopes that always listen (`ALWAYS_ON`).
- **Matching.** `matchesShortcut` and `shortcutFor` take a `KeyboardEvent`'s fields, so they are tested without a DOM.
  Single keys (`isSingleKey`: a letter, `.`, `?` or an arrow, with no ⌘, Ctrl or ⌥) never act while a field, a select,
  the terminal or anything inside a modal sheet (`[aria-modal="true"]`) has focus, or while an input method composes
  (`isTypingTarget`). A key that matches by physical key as well as by character names it in `code` (⇧. is
  `Period`). The first key of a sequence waits `SEQUENCE_MS` (1.2 s) for the second.
- **Readers.** The command palette, the key chips, the Keyboard shortcuts sheet (`app/src/ui/ShortcutsSheet.tsx`),
  Settings › General (in `SHORTCUT_ORDER`) and the native menu bar all read from here. `src-tauri/src/menu.rs` writes
  the same accelerators, and `app/tests/shortcuts.test.ts` checks that they match and that the menu uses the palette's
  command ids.
- **With the engine.** `shortcutLabel` and `shortcutWhere` change the words for `.` and ⇧. when the engine can pause a
  lane.

To add a shortcut, add its id to `ShortcutId`, its entry to `SHORTCUTS` and its place in `SHORTCUT_ORDER`, then
handle it where its scope listens (`app/src/ui/palette/useCommands.ts` handles the global keys and runs them as
palette commands). If the menu bar shows it,
add the same accelerator in `menu.rs`.

## Design tokens

`packages/ui` (`@vixentio/ui`) holds the tokens and the shared components. `app/src/app.css` imports the token files
in this order: `semantic.css`, `neutral.css`, `agents.css`, `base.css`.

- **`semantic.css`**: the roles (surfaces, text, accent, agent, success, warning, danger, focus) as `--vx-*` values
  for light and dark, and the utility classes built on them. It is a byte-for-byte copy of the website's file;
  `scripts/check-token-drift.mjs` compares them.
- **`neutral.css`**: Vix Code's palette. It sets the same roles over `semantic.css`: true black where agents work and
  neutral greys for chrome. `app/tests/tokens.test.ts` measures its contrast in both themes.
- **`agents.css`**: the coding agents' brand colours (`--color-mark-*`), for their marks in `AgentMarks.tsx` only.
- **`avatarRing.css`**: the state ring round a bot's picture, imported by `AvatarRing.tsx`. The pictures themselves are
  Vixentio's own images in `app/src/assets/avatars/`, not AGPL (`THIRD_PARTY_NOTICES.md` › Bot avatars), drawn by the
  app's `BotAvatar.tsx`.
- **`base.css`**: fonts, the desktop's text defaults, focus and motion.

Light and dark follow the system: `app/src/main.tsx` sets `data-theme` on the document, and the tokens read it. The
shared components and class sets (`Button`, `Card`, `DIALOG` and `SCRIM`, `FIELD`, `Menu`, `Select`, `Segmented`,
`StateGlyph`, `StatusDot`, `SwitchTrack`, `AvatarRing`) are exported from `packages/ui/src/index.ts`. `Select` is the
app's own list: a button with the choice and a raised list drawn on the page's body, with the keys of
`selectKeys.ts`. Every list in the app uses it, never a native `<select>`. `packages/ui/src/affect/` holds free, MIT
licensed components with their own notice, styled through the adapter in `affect/style.ts`.
