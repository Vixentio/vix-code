// Whether the page shows anything (src-tauri/src/browser.rs, `browser_check_page`), run in Vix Code's own content world.
// Words, or something drawn: a picture, a field, a box with a color or a border of its own, also inside a component
// (an open shadow root). It reads and changes nothing else, and answers one of three words.
if (new URL(document.URL).origin !== origin) return "moved";
const clear = (color) => color === "transparent" || /^rgba\(.*, 0\)$/.test(color);
const large = ({ width, height }) => width >= 2 && height >= 2;
const visible = (style) => style.visibility === "visible" && style.opacity !== "0";
const DRAWN = "img,svg,canvas,video,iframe,input,button,select,textarea,object,embed";
const drawn = (element, style) => visible(style) && large(element.getBoundingClientRect())
  && (element.matches(DRAWN) || style.backgroundImage !== "none" || !clear(style.backgroundColor) || parseFloat(style.borderTopWidth) > 0);
// Where the words themselves are: the box around them may have no size (a layout placed over the page).
const placed = (text) => {
  const range = document.createRange();
  range.selectNodeContents(text);
  return [...range.getClientRects()].some(large);
};
let left = 10000;
const shows = (parent, style) => {
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.data.trim() && visible(style) && placed(node)) return true;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (left-- <= 0) return false;
      const own = getComputedStyle(node);
      if (own.display === "none") continue;
      if (drawn(node, own) || (node.shadowRoot && shows(node.shadowRoot, own)) || shows(node, own)) return true;
    }
  }
  return false;
};
return document.body && shows(document.body, getComputedStyle(document.body)) ? "shown" : "blank";
