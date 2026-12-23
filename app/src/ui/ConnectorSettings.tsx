import { Button, OBJECT } from "@vixentio/ui";
import { RefreshCw } from "lucide-react";
import { useContext, useId } from "react";

import { ACCOUNT_WORDS, TOOLKITS } from "../model/connectedAccounts.ts";
import { AccountsProblem, AppCards, useConnectedAccounts } from "./AccountControls.tsx";
import { SETTING, SettingsPage, SettingsQuery } from "./SettingsRows.tsx";
import { matchesQuery } from "./settingsNav.ts";
import { useStore } from "./useStore.ts";

/**
 * Settings › Connectors: the same cards as a bot's Connectors tab, one per app, two to a row. Here no bot is in
 * context, so an open card says which bots read the app instead of a switch; each bot chooses in its own tab.
 */
export function ConnectorSettings() {
  const [{ localBots }, store] = useStore();
  const { entry, phase, problem } = useConnectedAccounts();
  const heading = useId();
  const query = useContext(SettingsQuery);
  const searchingApp = !!query.trim() && TOOLKITS.some((app) => matchesQuery(query, app.name));
  const connected = phase === "listed" || phase === "none";
  const busy = entry.loading || !!entry.busy;
  const unknown = localBots.failure ? "Couldn’t check which bots use this account." : localBots.loadedAt === null ? "Checking bots…" : null;

  return (
    <SettingsPage title="Connectors" description="Choose what each bot can read in its Connectors tab.">
      <section aria-labelledby={heading} data-setting={ACCOUNT_WORDS.heading} className="mt-9">
        <div className="mb-1 flex items-end gap-3 px-0.5">
          <h2 id={heading} className="min-w-0 flex-1 font-medium text-fg">{ACCOUNT_WORDS.heading}</h2>
          {(connected || phase === "failed") && (
            <Button size="sm" variant="plain" disabled={busy} onClick={() => {
              void store.localBots.accounts();
              if (localBots.failure) void store.localBots.load();
            }}>
              <RefreshCw size={12} aria-hidden className={entry.loading ? "animate-spin motion-reduce:animate-none" : ""} />
              {ACCOUNT_WORDS.again}
            </Button>
          )}
        </div>
        <p className="mb-2.5 px-0.5 text-xs leading-4 text-fg-tertiary">{ACCOUNT_WORDS.readOnly} {ACCOUNT_WORDS.privacy}</p>
        {!connected && (
          <div className={`${OBJECT} mt-1.5`}>
            {phase === "signedOut" && <p className={SETTING}>{problem ?? "Sign in to connect accounts"}</p>}
            {phase === "olderEngine" && <p className={SETTING}>{ACCOUNT_WORDS.olderEngine}</p>}
            {phase === "loading" && <p className={SETTING} role="status">{ACCOUNT_WORDS.loading}</p>}
            {phase === "failed" && <p role="alert" className={`${SETTING} text-danger`}>{problem}</p>}
          </div>
        )}
        {connected && problem && <AccountsProblem problem={problem} className="mt-1.5 px-0.5" />}
        {connected && (
          <AppCards context={{ kind: "settings", bots: localBots.list, unknown }}
            shows={(name) => !searchingApp || matchesQuery(query, name)} />
        )}
      </section>
    </SettingsPage>
  );
}
