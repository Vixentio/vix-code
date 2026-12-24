<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/hero-dark.webp">
    <img src="docs/images/hero-light.webp" width="824" alt="Vix Code. All your coding agents, in one conversation. Each one in its own copy of your project, on your Mac.">
  </picture>
</h1>

<p align="center">
  <a href="https://github.com/Vixentio/vix-code/releases/latest/download/Vix-Code-macOS-arm64.dmg"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/download-dark.webp"><img src="docs/images/download-light.webp" height="44" alt="Download for macOS"></picture></a>
  &nbsp;
  <a href="docs/features.md"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/features-dark.webp"><img src="docs/images/features-light.webp" height="44" alt="See everything it does"></picture></a>
</p>

<p align="center">
  <sub>Open source under <a href="LICENSE">AGPL-3.0</a> &nbsp;·&nbsp; Apple silicon, macOS 14 or newer &nbsp;·&nbsp; Works without an account</sub>
</p>

<br>

<p align="center">
  <b>Write what you want.</b> Vix Code works out whether that is one agent's work or several, starts them,<br>
  shows you their answers as they're written, and brings you their questions and changes.<br>
  You use the agents you already have, on your own subscriptions or API keys, with no Vixentio fee.
</p>

<br>

<p align="center">
  <a href="docs/features.md#running-agents"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/race-dark.webp"><img src="docs/images/race-light.webp" width="408" alt="Race them. Keep one. One request, several agents, compared: files changed, checks and tokens for each."></picture></a>
  <a href="docs/features.md#review-and-publish"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.webp"><img src="docs/images/review-light.webp" width="408" alt="Read every line first. Comment on lines, revert a hunk, or try the change in your own folder."></picture></a>
</p>
<p align="center">
  <a href="docs/features.md#projects-and-your-files"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/files-dark.webp"><img src="docs/images/files-light.webp" width="408" alt="Edit it yourself. Open any file in the project, change it and commit it without leaving Vix Code."></picture></a>
  <a href="docs/features.md#review-and-publish"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/merge-dark.webp"><img src="docs/images/merge-light.webp" width="408" alt="From request to merged. A pull request's checks, reviews and replies on one page."></picture></a>
</p>
<p align="center">
  <a href="docs/features.md#browser-and-terminal"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/browser-dark.webp"><img src="docs/images/browser-light.webp" width="408" alt="A browser built in. It opens on the servers running on your Mac, your bookmarks and what your agents build."></picture></a>
  <a href="docs/features.md#bots-and-connected-apps"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/auto-dark.webp"><img src="docs/images/auto-light.webp" width="408" alt="Tasks on a schedule. An agent does a job in a project every hour, day, week or month."></picture></a>
</p>
<p align="center">
  <a href="docs/features.md#bots-and-connected-apps"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/bots-dark.webp"><img src="docs/images/bots-light.webp" width="408" alt="Bots that keep watch. They read on a schedule and write to you when there is news. This one drafted a mail reply, not sent."></picture></a>
  <a href="docs/features.md#teams-hosting-and-the-cloud"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/team-dark.webp"><img src="docs/images/team-light.webp" width="408" alt="Work on it together. Watch a teammate's request, suggest the next step, and hand it over."></picture></a>
</p>

<br>

## Your agents, your rules

Runs **Claude Code**, **Codex**, **Gemini CLI**, **OpenCode**, **Kilo Code** and some forty others that speak
[ACP](https://agentclientprotocol.com). See [what each one can do](docs/features.md#what-each-agent-can-do).

Agents work in their own copies, so your folder stays as it is until you publish or try a change. You choose how much
they ask: **Always Ask**, **Auto** or **Never ask**. Force pushes, `rm -rf` and `sudo` are refused in all three. The
[security notes](docs/security-notes.md) say how that is enforced, and what it doesn't cover.

## Get started

1. **[Download Vix Code](https://github.com/Vixentio/vix-code/releases/latest/download/Vix-Code-macOS-arm64.dmg)**
   and drag it to Applications.
2. Have `git` and at least one coding agent installed and signed in. Add [`gh`](https://cli.github.com) to publish to
   GitHub.
3. Open a project and write your first request.

Vix Code updates itself, and checks each update's signature first.

<details>
<summary><b>Build it from source</b></summary>

<br>

You need Rust 1.85 or newer and Node 24 or newer.

```sh
npm install
npm test
sh scripts/placeholder-engine.sh    # empty stand-ins for the engine
npm run dev
```

The window is React and TypeScript, and the core is Rust with Tauri 2. The engine that runs the agents is a separate,
closed-source program and isn't built from this repository. To run real agents, link it from an installed release:

```sh
sh scripts/link-engine.sh "/Applications/Vix Code.app/Contents/MacOS"
```

Most screens need neither: they open in a browser with made-up data, as in the pictures above.
[Architecture](docs/architecture.md) · [Development](docs/development.md) · [Contributing](CONTRIBUTING.md)

</details>

## License

The code in this repository, Vix Code's window and Rust core, is licensed under the
**[GNU Affero General Public License v3.0](LICENSE)** (`AGPL-3.0-only`). You may use, study, change, share and sell it. If
you distribute a changed version, or let others use one over a network, offer them its source under the same license.

The AGPL doesn't cover the engine, a separate closed-source program, the
["Vix Code" and "Vixentio" names and logos](TRADEMARKS.md), or [other products' marks](THIRD_PARTY_NOTICES.md).

<br>

<p align="center">
  <sub><a href="https://github.com/Vixentio/vix-code/issues">Report a problem</a> &nbsp;·&nbsp; <a href="SECURITY.md">Report a security problem privately</a> &nbsp;·&nbsp; Copyright © 2026 Vixentio</sub>
</p>
