// Each Edge Function entry point registers one Deno.serve(handler). Mount those
// same handlers under the debug app's single functions base URL.
const [root, port] = Deno.args;
// up --planner adds the AI gateway and its fake Anthropic (fake_anthropic.js) on the next port.
// up --cloud starts a native host for each cloud run (cloud_launch.js, cloud_host.py).
const features = new Set((Deno.env.get("VIXREAL_FEATURES") ?? "").split(",").filter(Boolean));
const serve = Deno.serve;
const routes = new Map();
for (const name of ["sharing", "chat", ...(features.has("planner") ? ["ai-gateway"] : [])]) {
  Deno.serve = (handler) => routes.set("/" + name, handler);
  await import(root + "/" + name + "/index.ts");
  if (typeof routes.get("/" + name) !== "function") throw new Error("Missing function handler");
}
Deno.serve = serve;
if (features.has("cloud")) {
  const { withCloudHosts } = await import("./cloud_launch.js");
  routes.set("/sharing", withCloudHosts(routes.get("/sharing"), Deno.env.get("VIXREAL_CLOUD_LAUNCHER")));
}
// The host e2e also posts directly to the functions origin.
routes.set("/", routes.get("/sharing"));
if (features.has("planner")) {
  const { fakeAnthropic } = await import("./fake_anthropic.js");
  serve({ hostname: "127.0.0.1", port: Number(port) + 1, onListen() {} }, fakeAnthropic);
}
serve({ hostname: "127.0.0.1", port: Number(port) }, (request) => {
  // A cloud host calls `<api>/functions/v1/<name>`, as it does on the hosted project.
  const path = new URL(request.url).pathname.replace(/^\/functions\/v1(?=\/[a-z-]+$)/, "");
  const handler = routes.get(path);
  return handler ? handler(request) : new Response(null, { status: 404 });
});
