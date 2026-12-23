// The local cloud stand-in's "provider": the server's local path answers cloudRunStart with the run's bootstrap for
// its caller to start a host. Here the functions process is that caller, as a provider's launch is in production, so
// the client (the real app) never sees a bootstrap: the answer goes out with `bootstrap: null`, as a launched run's does.

/** The actions whose local answer carries a bootstrap this stand-in hosts. */
export const hostedActions = new Set(["cloudRunStart"]);

/** The run and bootstrap to launch from a local answer, or null. Only a well-formed single-use token counts. */
export function launchOf(action, answer) {
  if (!hostedActions.has(action) || !answer || typeof answer !== "object") return null;
  const run = answer.run?.id, bootstrap = answer.bootstrap;
  if (typeof run !== "string" || !/^[0-9a-f-]{36}$/.test(run)) return null;
  if (typeof bootstrap !== "string" || !/^vxb_[A-Za-z0-9_-]{1,96}$/.test(bootstrap)) return null;
  return { run, bootstrap };
}

async function actionOf(request) {
  if (request.method !== "POST") return null;
  try {
    const body = await request.clone().json();
    return typeof body?.action === "string" ? body.action : null;
  } catch {
    return null;
  }
}

/** Starts cloud_host.py for one run with only what it needs; the bootstrap goes on its stdin, never an argument. */
function launch(launcher, { run, bootstrap }) {
  const env = { PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin", VIXREAL_CLOUD_HOST_SETTINGS: Deno.env.get("VIXREAL_CLOUD_HOST_SETTINGS") ?? "" };
  const child = new Deno.Command(launcher, { args: ["launch", run], clearEnv: true, env, stdin: "piped", stdout: "null", stderr: "null" }).spawn();
  const writer = child.stdin.getWriter();
  writer.write(new TextEncoder().encode(bootstrap)).then(() => writer.close()).catch(() => {});
  // The launcher waits for its host; its end needs no answer here.
  child.status.catch(() => {});
}

export function withCloudHosts(handler, launcher) {
  if (typeof handler !== "function" || !launcher) throw new Error("Missing cloud launcher");
  return async (request) => {
    const action = await actionOf(request);
    const response = await handler(request);
    if (!hostedActions.has(action) || response.status !== 200) return response;
    const answer = await response.json();
    const hosted = launchOf(action, answer);
    if (hosted) {
      try {
        launch(launcher, hosted);
      } catch {
        // The run stays `starting` until its bootstrap expires, as it would if a provider failed to launch.
      }
      answer.bootstrap = null;
    }
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(JSON.stringify(answer), { status: response.status, headers });
  };
}
