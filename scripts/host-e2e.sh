#!/bin/bash
# Host mode end to end against a throwaway local Supabase stack (project id `vixhost`, ports 58680–58689):
# replays the app repository's migrations, runs the real `sharing` function with Deno, builds `vixentio-sidecar`,
# `vixentio-agent-guard` and `fake-claude`, creates two @example.test accounts in one team (owner hosting this Mac,
# editor asking), and checks:
#   1. Host lease opens (online in engine + devicesList on server)
#   2. Editor's request arrives as host.ask, is accepted, runs in its own copy and is reported
#   3. A steering message reaches fake-claude
#   4. The run ends Ready for review without touching the original folder
#   5. Hosting closes cleanly and the lease goes offline
#
# Never stops or resets another stack, never touches ports 5452x or 576xx, and removes the throwaway stack and accounts
# on exit.
#
# Usage: scripts/host-e2e.sh <Vixentio app repository checkout> [Swift binaries directory]
source "$(dirname "$0")/lib/e2e.sh"
python3 -B "$lib/e2e.py" vixhost "$repo"
