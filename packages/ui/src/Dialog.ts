// A dialog is a last answer (design § 9: cards and inline confirmations first). When one is needed it is a sheet: the
// raised object (12 px corners, the object's edge, the floating shadow) over the scrim, whether it's a <dialog> (DIALOG
// plus its ::backdrop) or a positioned element over SCRIM. One language for every sheet: a 15 px title, a 13 px
// explanation, fields and pickers in rows, and the actions at the bottom right with one primary, under a hairline.
export const SHEET = "rounded-card border border-edge bg-surface-raised text-fg shadow-float";
export const DIALOG = `w-[min(480px,calc(100vw-48px))] ${SHEET} p-6 backdrop:bg-scrim`;
export const SCRIM = "bg-scrim";
/** The sheet's title and the sentence under it. */
export const SHEET_TITLE = "title-section text-fg";
export const SHEET_TEXT = "text-[13px] leading-5 text-fg-secondary";
/** The actions' row at a padded sheet's foot (DIALOG's p-6): a hairline across the sheet, the buttons at the right. */
export const SHEET_ACTIONS = "-mx-6 -mb-6 mt-6 flex items-center justify-end gap-2 border-t border-hairline px-6 py-4";
