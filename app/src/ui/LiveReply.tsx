import { useSyncExternalStore, type ReactNode } from "react";

import { replies } from "../model/replies.ts";
import { Words } from "./stream/Words.tsx";

export const useReply = (of: string | null | undefined): string => {
  const read = () => replies.of(of);
  return useSyncExternalStore(replies.subscribe, read, read);
};

/** Whether a message is being written now: read where its words don't matter, so nothing is drawn again for each of them. */
export const useSpeaks = (of: string | null | undefined): boolean => {
  const read = () => !!replies.of(of);
  return useSyncExternalStore(replies.subscribe, read, read);
};

/** The message being written, where it will stand once it's whole. A screen reader hears the whole message, once. */
export function LiveReply({ of, className = "", children }: { of: string | null | undefined; className?: string; children?: ReactNode }) {
  const text = useReply(of);
  if (!of || !text) return null;
  return (
    <div aria-hidden="true" data-find-skip="" data-writing="" className={className || undefined}>
      {children}
      <Words id={of} text={text} writing />
    </div>
  );
}
