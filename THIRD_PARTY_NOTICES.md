# Third-party notices

The code in this repository is licensed under AGPL-3.0-only (`LICENSE`). This file lists what in it is someone else's, and the bots'
pictures, which are Vixentio's own but not under that licence. affectUI's free items have their own notice in
`packages/ui/src/affect/LICENSE-affectui.md`; Google's sign-in button images are described in `TRADEMARKS.md`.

## Bundled notices

Settings › About › Open-source licences shows the [full notice file](app/src/generated/licences.txt). It includes
the font packages, the window's non-development npm dependencies, the linked Rust crates and the assets named here.
A crate with no platform listed is included on all three targets. Each numbered text appears once.

After installing npm dependencies and running `cargo fetch --locked --manifest-path src-tauri/Cargo.toml`,
run `npm run notices` and commit the result. Run `npm run notices:check` to compare it with the locked inputs.
Both commands work offline. The generator follows normal edges from the app in Cargo's filtered graph for each
target. Build scripts, build dependencies and procedural macros run on the build host and are excluded, as are
development dependencies. A library with its own build script still counts.

For absent texts, `licences/standard/SOURCE` pins the release of SPDX's `license-list-data` (`text/<id>.txt`).
Each `licences/upstream/` folder records the exact source URL next to the upstream file. The four MIT-only
objc2 family notices name MIT and link to the terms without supplying a copyright line.

## Bot avatars

The bots' pictures in `app/src/assets/avatars/` (sixty characters, each at 128 and 256 px) are Vixentio's own generated
images, made with Higgsfield (the Seedream 5.5 model) on Vixentio's paid plan. They are project assets, not code: this
repository's AGPL licence doesn't cover them. `app/src/model/avatars.ts` names the characters and
`app/src/ui/avatarImages.ts` is the one place that loads the pictures, so a fork can replace them with its own.

## The coding agents' marks

`app/src/ui/AgentMarks.tsx` draws the marks of the coding agents Vix Code runs, and `packages/ui/src/agents.css` holds
their brand colours. Both files exist only for these marks.

| Mark | Whose trademark | Path data from | Licence of the path data |
| --- | --- | --- | --- |
| Claude (the planner, "Claude · plans and follows") | Anthropic | lobe-icons `claude-color.svg` (`@lobehub/icons-static-svg` 1.73.0), as the Vixentio web app uses it | MIT (lobe-icons, LobeHub) |
| Claude Code | Anthropic | lobe-icons `claudecode-color.svg`, as the web app uses it | MIT (lobe-icons, LobeHub) |
| Codex | OpenAI | lobe-icons `codex-color.svg`, its white app-icon tile left out and the view box cropped to the mark, as the web app uses it | MIT (lobe-icons, LobeHub) |
| Gemini CLI | Google | Google's Gemini logo, as the web app uses it (its colour fields drawn inside the star by a clip path rather than a mask) | Google's mark; no licence beyond identifying the product |
| Cursor CLI (shown only when the engine reports it) | Anysphere | lobe-icons `cursor.svg`, as the web app's landing page uses it | MIT (lobe-icons, LobeHub) |
| OpenCode | SST | lobe-icons `opencode.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Qwen Code (shown only when the engine reports it) | Alibaba Cloud | lobe-icons `qwen-color.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Goose (shown only when the engine reports it) | Block | lobe-icons `goose.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Amp (shown only when the engine reports it) | Sourcegraph | lobe-icons `amp.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Copilot CLI (shown only when the engine reports it) | GitHub | lobe-icons `githubcopilot.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Kiro CLI (shown only when the engine reports it) | Amazon Web Services | lobe-icons `kiro.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| DeepSeek (listed as not offered) | DeepSeek | lobe-icons `deepseek-color.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Kimi Code (shown only when the engine reports it) | Moonshot AI | lobe-icons `kimi.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Pi (shown only when the engine reports it) | Earendil Works | lobe-icons `pi.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Kilo Code (shown only when the engine reports it) | Kilo Code | lobe-icons `kilocode.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Cline (shown only when the engine reports it) | Cline Bot | lobe-icons `cline.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Devin (shown only when the engine reports it) | Cognition | lobe-icons `devin.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| OpenClaw (shown only when the engine reports it) | OpenClaw | lobe-icons `openclaw.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| GLM (shown only when the engine reports it) | Z.ai | lobe-icons `zai.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| MiniMax Code (shown only when the engine reports it) | MiniMax | lobe-icons `minimax.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Antigravity (shown only when the engine reports it) | Google | lobe-icons `antigravity.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Mistral Vibe (shown only when the engine reports it) | Mistral AI | lobe-icons `mistral.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Junie (shown only when the engine reports it) | JetBrains | lobe-icons `junie.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Grok Build (shown only when the engine reports it) | xAI | lobe-icons `grok.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| OpenHands (shown only when the engine reports it) | All Hands AI | lobe-icons `openhands.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| Muse Code (shown only when the engine reports it) | Meta | lobe-icons `muse.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |
| CodeBuddy (shown only when the engine reports it) | Tencent | lobe-icons `codebuddy.svg` at commit `c71762f85b4eb965f369de91a1063cd5cebbd623` | MIT (lobe-icons, LobeHub) |

The neutral mark (a terminal window with a prompt) for agents without a vendor mark is Vix Code's own: Hermes, Aider,
Crush, Factory Droid and every other agent not in this table use it, and so do the agents a person adds. Poolside's and
Qoder's marks at that commit are drawn with masks and half tones that one flat colour would change, so they use it too.
The marks above marked with a commit were fetched as path data only, from
`https://raw.githubusercontent.com/lobehub/lobe-icons/<commit>/packages/static-svg/icons/<file>`, the same repository and
commit whose licence is in `licences/upstream/lobe-icons/`.

These marks identify the vendors' products and say which tools Vix Code works with; they don't mean a partnership or an
endorsement. They are not covered by this repository's AGPL licence: lobe-icons' MIT licence covers its SVG files, not
the trademarks they depict. They are kept in one file (`AgentMarks.tsx`, with their colours in `agents.css`) so a
public release, or a fork, can handle them deliberately: keep them under each owner's brand rules, or replace them
with the neutral mark. `scripts/check-licences.mjs` fails when vendor path data appears anywhere else.

## The integrations' marks

`packages/ui/src/brands/BrandMark.tsx` draws the marks of the apps a bot can read, where a source or connector shows
inside the app, and `packages/ui/src/brands/brands.css` holds the coloured marks' own colours. Each
mark is its owner's trademark, used only to name the integration, never to suggest a partnership or an endorsement, and
only inside the product, never on marketing pages. `packages/ui/src/brands/SOURCES.md` records each file's source and the owner's
terms; `scripts/check-licences.mjs` fails when this path data appears anywhere else.

- Git: a trademark of Software Freedom Conservancy. Git Logo by Jason Long, licensed under the Creative Commons
  Attribution 3.0 Unported License (git-scm.com/community/logos); path data from Simple Icons 16.41.0 (CC0 1.0).
- GitHub and the Invertocat: trademarks of GitHub, Inc.; path data from Simple Icons 16.41.0 (CC0 1.0).
- Vercel and its triangle: trademarks of Vercel Inc.; path data from Vercel's own symbol file (vercel.com/geist/brands).
- Gmail: a trademark of Google LLC; Google's own logo file, its colours unchanged.
- Google Calendar: a trademark of Google LLC; Google's own logo file, its colours unchanged.
- Microsoft Outlook: Microsoft and Outlook are trademarks of the Microsoft group of companies; Microsoft's own 16 px
  Outlook icon from its Office CDN, its colours unchanged, used under the Microsoft Fabric Assets License Agreement
  (aka.ms/fluentui-assets-license), which is Vixentio's and not transferable. The icon isn't Vixentio's to relicense
  and isn't under the AGPL: a fork must remove or replace it.
- Notion: a trademark of Notion Labs, Inc.; path data from Simple Icons 16.41.0 (CC0 1.0).
- Linear: a trademark of Linear Orbit, Inc.; path data from Simple Icons 16.41.0 (CC0 1.0).
- Google Drive, Google Docs, Google Sheets, Google Tasks, Google Analytics and Google Search Console: trademarks of
  Google LLC; Google's own logo files, their colours unchanged.
- Microsoft Teams and OneDrive: trademarks of the Microsoft group of companies; Microsoft's own 16 px icons, under the
  same licence as the Outlook icon, so a fork must remove or replace them too.
- Supabase: a trademark of Supabase, Inc.; Supabase's own symbol file, unchanged.
- Stripe: a trademark of Stripe, Inc.; Stripe's own icon file.
- Sentry: a registered trademark of Functional Software, Inc.; the glyph of Sentry's own logo file.
- Todoist: a trademark of Doist Inc.; Doist's own icon files (colour on light, white on dark).
- Asana: a trademark of Asana, Inc.; path data from Simple Icons 16.41.0 (CC0 1.0), in Asana's coral.
- Trello and Confluence: trademarks of Atlassian; Atlassian's own app tile files, unchanged.
- monday.com: a trademark of monday.com Ltd.; the symbol from monday.com's own file.
- Intercom: the Intercom name and logos are trademarks of Intercom, Inc.; the symbol as intercom.com draws it.
- Airtable: a trademark of Formagrid Inc.; the symbol as airtable.com draws it.
- Calendly: a trademark of Calendly, LLC; Calendly's own icon file.
- Figma: a trademark of Figma, Inc.; Figma's own icon file.

Slack, GitLab, HubSpot, Salesforce, Zendesk, QuickBooks, ClickUp and PagerDuty are named in words with a generic
picture: their owners' terms don't let a third party use their marks for this without written permission (SOURCES.md
says why). The names are their owners' trademarks.
