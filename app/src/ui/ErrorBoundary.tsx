// A failure while drawing must never leave a blank window: React removes the whole tree when a component throws, and
// the agents behind it keep running unseen. The window-wide boundary offers a reload (the store reconciles with the
// engine again); a pane's boundary keeps the rest of the window working.

import { Button } from "@vixentio/ui";
import { Component, type ReactNode } from "react";

type Props = {
  /** `window` fills the window and offers a reload; `pane` is a quiet note where the pane was. */
  scope: "window" | "pane";
  /** What stopped, for the pane's sentence ("The terminal"). */
  what?: string;
  children: ReactNode;
};

/** The error's own words, bounded: they are the webview's, shown only on this computer and never sent anywhere. */
function words(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.length > 600 ? text.slice(0, 600) + "…" : text;
}

export class ErrorBoundary extends Component<Props, { failed: string | null }> {
  state: { failed: string | null } = { failed: null };

  static getDerivedStateFromError(error: unknown) {
    return { failed: words(error) };
  }

  /** Where in the window it failed (component names only), under the error's words: what a report needs to be useful. */
  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    const stack = (info.componentStack ?? "").trim().split("\n").slice(0, 12).map((line) => line.trim()).join("\n");
    if (stack) this.setState({ failed: `${words(error)}\n${stack}` });
  }

  render() {
    const { failed } = this.state;
    if (failed === null) return this.props.children;
    if (this.props.scope === "pane") {
      return (
        <div role="alert" className="flex flex-col items-start gap-2 px-6 py-3 text-xs text-fg-secondary">
          <p>{this.props.what ?? "This part of the window"} stopped working. The rest of the window still works.</p>
          <Button variant="quiet" size="sm" onClick={() => this.setState({ failed: null })}>Try again</Button>
          <details>
            <summary className="cursor-default text-fg-tertiary">Technical details</summary>
            <code className="mt-1 block select-text whitespace-pre-wrap break-words text-fg-tertiary">{failed}</code>
          </details>
        </div>
      );
    }
    return (
      <main role="alert" className="flex h-screen flex-col items-center justify-center gap-3 bg-surface-content px-8 text-center">
        <h1 className="title-pane text-fg">This window stopped working</h1>
        <p className="max-w-md text-sm text-fg-secondary">
          Agents that are running keep running. Reload the window to see them again.
        </p>
        <Button variant="primary" onClick={() => window.location.reload()}>Reload window</Button>
        <details className="max-w-xl text-xs">
          <summary className="cursor-default text-fg-tertiary">Technical details</summary>
          <code className="mt-1 block select-text whitespace-pre-wrap break-words text-fg-tertiary">{failed}</code>
        </details>
      </main>
    );
  }
}
