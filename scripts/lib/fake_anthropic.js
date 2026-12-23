// A stand-in for Anthropic's Messages API on 127.0.0.1, for the local stack only. It answers the planner
// (`work.plan`, a structured output whose schema has `agents`) with fake_plan.json, streamed like the real API, and
// refuses everything else. It accepts only the placeholder key below, which is not a key anywhere.
export const PLACEHOLDER_KEY = "sk-ant-local-placeholder-not-a-real-key";

const encoder = new TextEncoder();
const plan = await Deno.readTextFile(new URL("./fake_plan.json", import.meta.url));

function refuse(status, type) {
  return new Response(JSON.stringify({ type: "error", error: { type, message: "The local stand-in only plans." } }),
    { status, headers: { "content-type": "application/json" } });
}

export async function fakeAnthropic(request) {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/messages") return refuse(404, "not_found_error");
  if (request.headers.get("x-api-key") !== PLACEHOLDER_KEY) return refuse(401, "authentication_error");
  let body;
  try {
    body = await request.json();
  } catch {
    return refuse(400, "invalid_request_error");
  }
  const schema = body?.output_config?.format?.schema;
  if (!schema?.properties?.agents || (body.tools ?? []).length > 0) return refuse(400, "invalid_request_error");
  const answer = JSON.stringify(JSON.parse(plan));
  const events = [
    { type: "message_start", message: { model: body.model, usage: { input_tokens: 900, output_tokens: 1 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ...answer.match(/.{1,40}/gs).map((text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 300 } },
    { type: "message_stop" },
  ];
  const text = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(encoder.encode(text), { headers: { "content-type": "text/event-stream" } });
}
