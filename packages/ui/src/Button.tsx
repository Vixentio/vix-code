import type { ComponentPropsWithRef } from "react";

// The one primary action per view uses `primary`; everything else is `quiet` (a filled grey chip, the mockups'
// secondary), `plain` (text only), `danger` (red words on the grey chip) or `destructive` (red, for the one button that
// removes something, as Disconnect). Two heights: 28 px, and 24 px (`sm`) inside dense rows. Radius 6, the
// web's control radius; the accent only for the primary action.
type Variant = "primary" | "quiet" | "plain" | "danger" | "destructive";
type Size = "md" | "sm";

const VARIANT: Record<Variant, string> = {
  primary: "bg-accent-fill text-on-accent hover:bg-accent-fill-hover",
  quiet: "bg-fill text-fg hover:bg-fill-hover",
  plain: "text-fg-secondary hover:bg-hover hover:text-fg",
  danger: "bg-fill text-danger hover:bg-danger-wash",
  destructive: "bg-danger text-on-danger hover:bg-danger/85",
};

const SIZE: Record<Size, string> = {
  md: "h-7 gap-1.5 px-2.5 text-[13px]",
  sm: "h-6 gap-1 px-2 text-xs",
};

export function Button({ variant = "quiet", size = "md", className = "", ...props }: ComponentPropsWithRef<"button"> & { variant?: Variant; size?: Size }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center rounded-control font-medium transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50 ${SIZE[size]} ${VARIANT[variant]} ${className}`}
    />
  );
}
