/**
 * The attribute on a message while the person selects its text. On a touch screen a long press
 * opens the message's menu, so the message turns off the browser's own selection until the
 * person picks Select text in that menu.
 */
export const SELECTING_ATTR = "data-selecting";

/**
 * Selects the text of `message`, so that the browser shows its own selection handles and menu.
 * The message stays selectable until the selection is cleared or moves off the message.
 */
export function selectMessageText(message: Element): void {
  const parts = message.querySelectorAll(".bubble, .prose");
  const first = parts[0];
  const last = parts[parts.length - 1];
  const selection = window.getSelection();
  if (!first || !last || !selection) return;

  message.setAttribute(SELECTING_ATTR, "");
  const range = document.createRange();
  range.setStart(first, 0);
  range.setEnd(last, last.childNodes.length);
  selection.removeAllRanges();
  selection.addRange(range);

  const onChange = () => {
    const current = window.getSelection();
    if (current && !current.isCollapsed && current.rangeCount > 0 && current.getRangeAt(0).intersectsNode(message)) return;
    message.removeAttribute(SELECTING_ATTR);
    document.removeEventListener("selectionchange", onChange);
  };
  document.addEventListener("selectionchange", onChange);
}
