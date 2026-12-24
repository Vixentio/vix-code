# Links to places

A link opens a place in Vix Code. Any web page, message or program can hand the app one, so **a link only navigates**:
it never starts an agent, sends a message, answers a question, changes a setting, adds a project or signs in.

## The forms

The scheme is `vixentio-code` (a second app built from source uses `vixentio-code-dev`).

| Link | Opens |
| --- | --- |
| `vixentio-code://open/request/<id>` | a request here, or a team request the signed-in person can already see |
| `vixentio-code://open/goal/<id>` | a goal |
| `vixentio-code://open/project/<id>` | New request in that project |
| `vixentio-code://open/pull/<owner>/<repository>/<number>` | the pull request page of a request made here |
| `vixentio-code://open/invitations` | Settings › Teams, with the team invitations of whoever is signed in; joining is still a press there |
| `vixentio-code://open/new?text=<words>` | New request, with the words as a draft (`text` is optional) |

Nothing else opens. An id is a lowercase UUID; words are percent-escaped UTF-8, at most 4,000 characters. Another
host, credentials, a port, a fragment, a second parameter or an unknown one refuses the whole link.
`src-tauri/tests/links.json` lists what opens and what doesn't, and both sides are tested against it.

Copy link is in a request's and a goal's menu, in a project's in Settings › Projects, and on a pull request's page.

## What happens to one

1. The system hands it to Rust (`src-tauri/src/links.rs`): `RunEvent::Opened` on macOS, the launch's one argument on
   Windows and Linux. Rust turns it into a typed place or refuses it. The newest one waits; links don't queue.
2. The window comes forward and is told that a link came, without what it is. It asks for the place (`link_take`).
3. `app/src/linkStore.ts` checks that the place is on this computer and shows it. If it isn't, one line says so and
   nothing else about it. A pull request opens only when a request here made it, so a link never has GitHub read
   something the person didn't choose.

The sign-in and connected account links are unchanged: they use a loopback address, not this scheme.

## Words from a link

Control characters and invisible characters that hide or reorder words are removed. The words go into an empty New
request with a line that says they came from a link. Beside a draft they wait in a box with Replace mine and Keep
mine. A link never picks the agent, the model or the mode, and the person sends the request like any other.

A link that leaves New request for another place keeps the words that were being written there.

## Registering the scheme

`plugins.deep-link.desktop.schemes` in `tauri.conf.json` (and in `tauri.dev-instance.conf.json` for a second app). The
bundler writes it into the installed app, and Rust reads the same key, so what is registered and what is accepted
can't differ. There is no plugin and no new permission for the page.
