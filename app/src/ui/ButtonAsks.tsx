import { Button, FIELD } from "@vixentio/ui";
import { useState } from "react";

import { ASK_LIMIT, askWords, BUTTON_ASKS, type ButtonAsk } from "../model/buttonAsks.ts";
import { Setting, SettingFold, SettingsGroup } from "./SettingsRows.tsx";
import { useStore } from "./useStore.ts";

const HOLDS = BUTTON_ASKS.map((ask) => ask.label);

/** Settings › Agents › What buttons ask for: the person's own words behind the buttons that send work to an agent,
 *  folded, since most people keep Vix Code's. */
export function ButtonAsksGroup() {
  const [{ asks }] = useStore();
  const changed = BUTTON_ASKS.filter((ask) => asks[ask.id] !== undefined).length;
  return (
    <SettingsGroup title="What buttons ask for" terms={["Prompts", "Wording for the agent", ...HOLDS]}
      more="Vix Code always adds the facts before your words, and after them that the agent works in its own copy only and doesn’t commit, push or merge.">
      <SettingFold label="Wording for the agent" holds={HOLDS} detail="What “Send to the agent” and “Resolve with the agent” say."
        value={<span className="text-xs text-fg-tertiary">{changed ? `${changed} changed` : "Default"}</span>}>
        <div className="divide-y divide-hairline border-t border-hairline">
          {BUTTON_ASKS.map(({ id, label, about }) => <AskRow key={id} ask={id} label={label} about={about} />)}
        </div>
      </SettingFold>
    </SettingsGroup>
  );
}

function AskRow({ ask, label, about }: { ask: ButtonAsk; label: string; about: string }) {
  const [{ asks }, store] = useStore();
  const [draft, setDraft] = useState<string | null>(null);
  const words = askWords(asks, ask);
  const keep = () => { if (draft !== null) store.setAsk(ask, draft); setDraft(null); };
  return (
    <Setting label={label} detail={about}>
      <div className="flex min-w-0 basis-full items-center gap-2">
        <input type="text" aria-label={`What to ask for: ${label}`} maxLength={ASK_LIMIT} value={draft ?? words} className={`${FIELD} min-w-0 flex-1`}
          onChange={(event) => setDraft(event.target.value)} onBlur={keep}
          onKeyDown={(event) => { if (event.key === "Enter") keep(); else if (event.key === "Escape" && draft !== null) { event.stopPropagation(); setDraft(null); } }} />
        {asks[ask] !== undefined && <Button size="sm" variant="plain" onClick={() => { setDraft(null); store.setAsk(ask, ""); }}>Reset</Button>}
      </div>
    </Setting>
  );
}
