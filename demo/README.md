# Vix Code Demo

A second app, **Vix Code Demo**, that opens Vix Code's window full of sample data: requests in every state, a plan
running in Split, a plan to approve, a cloud plan, a teammate's request for this Mac, the team's work, bots and
routines, Tasks, Automations and Usage with rows. It runs beside the real Vix Code and shares nothing with it.

## What it is

- The web app built with `VITE_DEMO=1` (`npm run build:demo -w app`, into `app/dist-demo`). That build includes the
  preview (`app/src/preview/`): Tauri's calls are answered by a mock and the engine is a script. It opens the `demo`
  scenario (`app/src/preview/demo.ts`), made from the other scenarios' fixtures. The status bar says "Demo data".
- A small Swift window (`demo/mac/main.swift`, built with `swiftc`, no Xcode project) that serves those files from its
  own Resources on the `vixdemo:` scheme in a `WKWebView`. Its bundle id is `ai.vixentio.code.demo`; what the web view
  keeps lives under that id (`~/Library/WebKit/ai.vixentio.code.demo`) and nowhere else.

Ordinary builds (`npm run build -w app`, and so the real app) leave the preview out as before.

## Build

```sh
scripts/demo-build-mac.sh
```

It builds the demo bundle, compiles the window, assembles `build/demo/Vix Code Demo.app` (macOS 14 or later), signs
it ad hoc and prints its path. Open that app like any other.

To check a build without looking at the screen, start the app's executable with `VIX_CODE_DEMO_SNAPSHOT=<file.png>`:
once the demo has settled it writes what the window shows to that file and prints where the traffic lights are.

## What it never does

- It contains no Rust part of Vix Code, never signs in, never reads the Keychain or any credential, never starts the
  engine or an agent, and never calls a server, Vixentio's or anyone's.
- The window loads only `vixdemo://app/…`, served from the app's own files. Every `http`, `https`, `ws`, `wss`, `ftp`
  and `file` load is blocked by a content rule, navigations elsewhere are cancelled and new windows aren't opened, so
  a link in the sample data goes nowhere.
- Nothing typed or clicked in it leaves the window. It never touches the real Vix Code or its data.
