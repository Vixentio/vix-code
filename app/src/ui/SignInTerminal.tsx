// An agent's own sign-in in its terminal, under a row of Settings › AI accounts (AiAccounts.tsx). Loaded lazily with xterm.js.

import { useState, useSyncExternalStore } from "react";

import { terminalSessions } from "../terminal/live.ts";
import { TerminalPanes } from "./TerminalViews.tsx";

export default function SignInTerminal({ page }: { page: string }) {
  useSyncExternalStore(terminalSessions.subscribe, terminalSessions.version);
  const [finding, setFinding] = useState(false);
  return <TerminalPanes owner={page} terminals={terminalSessions.lane(page)} folder="signIn" finding={finding} onFinding={setFinding} onSelection={() => undefined} />;
}
