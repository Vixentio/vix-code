type Service = "engine" | "core";
export type Startup =
  | { kind: "starting" }
  | { kind: "waiting"; message: string }
  | { kind: "failed"; error: unknown }
  | { kind: "ready" };

type Wait = <T>(service: Service, call: () => Promise<T>) => Promise<T>;
type Clock = Pick<Window, "setTimeout" | "clearTimeout">;

// One deadline for the whole sequence. A late answer can still finish startup, and if the next
// call stalls too, the window names the service we're waiting for now.
export async function runStartup(start: (wait: Wait) => Promise<void>, show: (state: Startup) => void, clock: Clock) {
  let pending: Service = "core";
  let slow = false;
  const waiting = () => show({ kind: "waiting", message: pending === "engine" ? "Waiting for the engine…" : "Waiting for the core…" });
  const deadline = clock.setTimeout(() => {
    slow = true;
    waiting();
  }, 10_000);
  try {
    await start((service, call) => {
      pending = service;
      if (slow) waiting();
      return call();
    });
    show({ kind: "ready" });
  } catch (error) {
    show({ kind: "failed", error });
  } finally {
    clock.clearTimeout(deadline);
  }
}
