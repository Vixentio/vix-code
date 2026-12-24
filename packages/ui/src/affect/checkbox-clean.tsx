// affectUI · checkbox-clean (free, MIT): https://www.affectui.com/r/checkbox-clean.json. License: LICENSE-affectui.md in this folder.
// Vixentio's changes: the CSS on a constructed stylesheet (AffectStyle, ./style.ts) for the app's CSP; the theme's own
// tokens; the mark fades and grows instead of drawing itself, and not from the keyboard; no card or error variant.
"use client";

import { useId, type ComponentPropsWithRef, type ReactNode } from "react";

import { AffectStyle } from "./style.ts";

/*
 * Checkbox (Clean). A real checkbox with a label and a quiet second line, and a third "some of them" state. Focus shows
 * a ring only from the keyboard.
 */

export type CheckboxProps = Omit<ComponentPropsWithRef<"input">, "type" | "size"> & {
  /** Shown next to the box; clicking it toggles. Without it, give an `aria-label`. */
  label?: ReactNode;
  /** A quiet second line under the label. */
  description?: ReactNode;
  /** "Some of them": a dash instead of the check, and "mixed" for screen readers. */
  indeterminate?: boolean;
};

export function Checkbox({ label, description, indeterminate = false, className, id, disabled, ref, "aria-describedby": describedBy, ...rest }: CheckboxProps) {
  const autoId = useId();
  const inputId = id ?? `${autoId}-input`;
  const descId = `${autoId}-desc`;
  return (
    <label className={["ui-chkc", className].filter(Boolean).join(" ")} htmlFor={inputId} data-disabled={disabled || undefined}>
      <AffectStyle id="ui-checkbox-clean" css={css} />
      <span className="ui-chkc__control">
        <input {...rest} id={inputId} type="checkbox" className="ui-chkc__input" disabled={disabled}
          aria-describedby={[describedBy, description ? descId : null].filter(Boolean).join(" ") || undefined}
          // Indeterminate is a property, not an attribute
          ref={(el) => {
            if (el) el.indeterminate = indeterminate;
            if (typeof ref === "function") ref(el);
            else if (ref) ref.current = el;
          }} />
        <span className="ui-chkc__box" aria-hidden="true">
          <svg className="ui-chkc__mark" viewBox="0 0 16 16">
            <path className="ui-chkc__tick" d="M4 8.5 6.75 11.25 12 5" />
            <path className="ui-chkc__dash" d="M4.5 8h7" />
          </svg>
        </span>
      </span>
      {(label != null || description != null) && (
        <span className="ui-chkc__text">
          {label != null && <span className="ui-chkc__label">{label}</span>}
          {description != null && <span className="ui-chkc__desc" id={descId}>{description}</span>}
        </span>
      )}
    </label>
  );
}

const css = /* css */ `
.ui-chkc { display: flex; align-items: flex-start; gap: 8px; min-width: 0; line-height: 20px; }
.ui-chkc[data-disabled] { opacity: 0.5; }

/* The box sits on the first line of the label, centered on it */
.ui-chkc__control { position: relative; display: grid; flex: none; place-items: center; width: 16px; height: 20px; }
/* The real input covers the box and a bit more: invisible, but it takes the clicks and the focus */
.ui-chkc__input { position: absolute; inset: -4px; width: calc(100% + 8px); height: calc(100% + 8px); margin: 0; opacity: 0; }
.ui-chkc__box {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border: 1px solid var(--vx-border-control);
  border-radius: 4px;
  background: var(--vx-fill);
  color: var(--vx-accent-label);
  pointer-events: none;
}
.ui-chkc:hover .ui-chkc__input:not(:checked, :indeterminate, :disabled) + .ui-chkc__box { border-color: var(--vx-text-tertiary); }
.ui-chkc__input:is(:checked, :indeterminate) + .ui-chkc__box { border-color: var(--vx-accent-fill); background: var(--vx-accent-fill); }
.ui-chkc__input:focus-visible + .ui-chkc__box { outline: 2px solid var(--vx-focus); outline-offset: 2px; }

.ui-chkc__mark { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.ui-chkc__tick, .ui-chkc__dash { opacity: 0; transform: scale(0.6); transform-origin: center; transition: opacity 160ms ease-out, transform 160ms ease-out; }
.ui-chkc__input:checked:not(:indeterminate) + .ui-chkc__box .ui-chkc__tick,
.ui-chkc__input:indeterminate + .ui-chkc__box .ui-chkc__dash { opacity: 1; transform: none; }
.ui-chkc__input:focus-visible + .ui-chkc__box :is(.ui-chkc__tick, .ui-chkc__dash) { transition: none; }

.ui-chkc__text { display: grid; flex: 1 1 auto; min-width: 0; }
.ui-chkc__label { overflow-wrap: anywhere; }
.ui-chkc__desc { font-size: 12px; line-height: 16px; color: var(--vx-text-secondary); overflow-wrap: anywhere; }

@media (prefers-reduced-motion: reduce) {
  .ui-chkc__tick, .ui-chkc__dash { transition: none; }
}
`;
