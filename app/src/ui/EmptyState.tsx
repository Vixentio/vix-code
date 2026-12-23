import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * One shape for every place that can be empty: a quiet icon on a round tile, one line saying what
 * goes here, one quieter line on how it fills, and at most one way on. Centred in its column; the words are the
 * caller's and stay honest about what the window holds. `page` for a work area or a page's table, `column` for the
 * sidebar's and the right panel's narrow lists.
 */
export function EmptyState({ icon: Icon, title, children, action, as: Title = "p", size = "page", className = "" }: {
  icon: LucideIcon;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  /** The title's element: the page's heading where the empty state is the page (New request), else a paragraph. */
  as?: "h1" | "h2" | "p";
  size?: "page" | "column";
  className?: string;
}) {
  const page = size === "page";
  return (
    <div className={`flex flex-col items-center text-center ${className}`}>
      <span aria-hidden className={`grid shrink-0 place-items-center rounded-full border border-edge bg-surface-raised text-fg-secondary ${page ? "size-10" : "size-8"}`}>
        <Icon size={page ? 18 : 15} />
      </span>
      <Title className={`text-[13px] font-medium text-balance text-fg ${page ? "mt-3.5" : "mt-3"}`}>{title}</Title>
      {children && <p className={`mt-1 text-xs leading-[18px] text-balance text-fg-secondary ${page ? "max-w-[52ch]" : "max-w-[34ch]"}`}>{children}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}
