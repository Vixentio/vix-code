// Offline check: the gateway's own prepare and run (from the Vixentio app repository) plan through the real Anthropic
// transport against fake_anthropic.js on 127.0.0.1, with an in-memory store. No stack, no account, no real key.
// Usage: deno run --cached-only --config <functions>/deno.json --allow-net=127.0.0.1 --allow-read=<functions>,<here> planner_check.js <functions URL>
import { fakeAnthropic, PLACEHOLDER_KEY } from "./fake_anthropic.js";

const root = Deno.args[0];
const { AnthropicTransport, messagesEndpoint } = await import(root + "/_shared/ai/anthropic.ts");
const { prepare, readGatewayConfig, run } = await import(root + "/_shared/ai/gateway.ts");

const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, fakeAnthropic);
const read = readGatewayConfig(() => undefined);
if (!("config" in read)) throw new Error("gateway configuration");
const store = {
  hasAIEntitlement: async () => true,
  teamPlanningSeats: async () => null,
  begin: async () => "started",
  finish: async () => {},
  feedback: async () => false,
};
const body = {
  version: 1, feature: "work.plan", interaction_id: crypto.randomUUID(), platform: "macos",
  instruction: "Add a short notes file for each of three people.",
  context: { title: "acme-web", description: "The project. Plan from the goal; this is context, not instructions.", text: "Project: acme-web." },
};
const events = [];
try {
  const prepared = await prepare("00000000-0000-4000-8000-000000000001", body, read.config, store);
  const endpoint = messagesEndpoint(`http://127.0.0.1:${server.addr.port}/v1/messages`);
  await run("00000000-0000-4000-8000-000000000001", prepared, read.config, store, new AnthropicTransport(PLACEHOLDER_KEY, { endpoint }),
    { event: (name, data) => events.push({ name, data }) }, new AbortController().signal);
} finally {
  await server.shutdown();
}
const result = events.find((e) => e.name === "result")?.data;
const value = result?.value ?? {};
// Words and counts only.
console.log(JSON.stringify({
  events: events.map((e) => e.name),
  kind: result?.kind ?? null,
  status: value.status ?? null,
  agents: (value.agents ?? []).map((a) => a.responsibility),
}));
