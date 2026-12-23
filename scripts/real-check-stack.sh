#!/bin/bash
set +x
set -eu
umask 077
unset DOCKER_HOST DOCKER_CONTEXT
case "${1:---help}" in
  -h|--help)
    cat <<'HELP'
Usage: scripts/real-check-stack.sh COMMAND
  up [--planner] [--cloud]   Start or reuse vixreal and print the debug app command.
                             --planner serves ai-gateway with a fake Anthropic on 127.0.0.1 that answers
                             work.plan with a fixed three-agent plan; the owner gets local Pro.
                             --cloud turns on the local cloud stand-in (VIXENTIO_CLOUD_PROVIDER=local)
                             and cloud runs for the project: each run the server starts gets a native
                             vixentio-host on this Mac with fake-claude (needs build-cloud-host once).
                             Plain up turns both off again.
  build-cloud-host           Build vixentio-host and the test stand-ins from the app checkout into its
                             build/realcheck-host/bin (needs 6.5 GB free; the build folder is deleted).
  plan-check                 Ask the planner as the owner; print the plan's status and agent roles.
  cloud-check [--stop]       Start a cloud run as the owner and wait, bounded, for its end; print only
                             state and step words. At review it asks Publish, with the project's teammate
                             review off for the run (no review Board is made); --stop stops it instead.
  publish-fixture [--signed-out]  Make build/realcheck/publish (no stack needed): a bare origin, a clone with one
                             commit and the test-only fake-gh, signed in or out. Prints the project folder to add
                             in the app and the Debug-only VIXCODE_GH and VIXCODE_GIT_ENV the app needs so its
                             engine publishes through fake-gh, never the person's gh (needs build-cloud-host once).
  publish-check [--signed-out]  Prove that path without the app, in build/realcheck/publish-check: the built engine
                             runs a fake-claude lane, then the publish preflight and Publish with --gh pointing at
                             fake-gh. Prints state words and names only; --signed-out stops at the sign-in blocker.
  host-session               Sign the owner in for the debug app (it reads VIXCODE_DEBUG_SESSION_FILE).
  teammate ask "words"       Queue an Auto request for the owner.
  teammate ask-bypass "words" Request Bypass Permissions from a host offering it.
  teammate steer "words"     Propose guidance on the last request.
  teammate answer accept|decline  Answer one question waiting for the teammate.
  teammate status            Show only request and run states.
  teammate presence on|off   Skipped. The e2e clients do not join Realtime presence.
  host-mail                  No mail. Use build/realcheck/credentials.env.
  app launch                 Start build/cargo-target's debug Vix Code Dev.app with its test hook in
                             build/realcheck/hook (the backend variables `up` prints, and the Debug-only
                             switches publish-fixture prints, are passed on when set; without them it
                             starts with no backend). Its PID is kept there.
  app text|window            Print the page's visible text, or the window's state.
  app shot NAME              Save a PNG of the web view to build/realcheck/hook/shots/NAME.png.
  app click TEXT             Click a button, link or menu item by its name (or a CSS selector).
  app fill LABEL VALUE       Type into the field with that label (or CSS selector).
  app choose LABEL OPTION    Choose an option in the list with that label.
  app wait TEXT              Wait up to 15 s for the page to show TEXT.
  app quit                   Stop the app this command started (and what it started), by PID.
  down                       Remove vixreal, including accounts and scratch files except logs.
  down --keep-data           Stop vixreal and keep its folder and volumes for the next up.
Stopping the functions (down, or up with other options) also stops every cloud host.
VIXCODE_REALCHECK_STACK=vix<letters> VIXCODE_REALCHECK_PORT=<base> use a throwaway stack instead of vixreal,
in build/realcheck-<name>, for trying changes while vixreal is in use.
HELP
    exit 0 ;;
  host-mail) echo "There is no mail in this flow."; exit 0 ;;
esac
cd "$(dirname "$0")/.." || { echo "Could not locate Vix Code." >&2; exit 1; }
exec python3 -B scripts/lib/real_check.py "$@"
