import { COPYABLE, CopyMessage } from "./CopyMessage.tsx";
import { rightPanel } from "./rightPanel.ts";
import { Words } from "./stream/Words.tsx";
import { useActions } from "./useStore.ts";

/** An agent's name, which opens its work. */
export function AgentName({ request, lane, name }: { request: string; lane: string; name: string }) {
  const store = useActions();
  return <button type="button" title="Open this agent’s work" className="font-semibold hover:underline" onClick={() => rightPanel.openAgent(store, request, lane)}>{name}</button>;
}

/** What several agents were asked and said, one under the other: `text` is how each one's words open, Copy takes the `whole`. */
export function AgentParts({ request, parts }: { request: string; parts: readonly { lane: string; name: string; asked?: string; text: string; whole: string }[] }) {
  return (
    <ul className="mb-1 flex flex-col gap-4 pl-5">
      {parts.map(({ lane, name, asked, text, whole }) => (
        <li key={lane} className={`min-w-0 ${COPYABLE}`}>
          <AgentName request={request} lane={lane} name={name} />
          {asked && <Words id={`${request}:${lane}:asked`} text={asked} className="selectable md-talk mt-0.5 text-fg-secondary" />}
          {text && <Words id={`${request}:${lane}:said`} text={text} className={`selectable md-talk ${asked ? "mt-1.5" : "mt-0.5 text-fg-secondary"}`} />}
          <CopyMessage text={[asked, whole].filter(Boolean).join("\n\n")} />
        </li>
      ))}
    </ul>
  );
}
