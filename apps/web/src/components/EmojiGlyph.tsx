import { customEmojiName, customEmojiPath } from "@skishes/protocol";
import { useStore } from "../store.ts";

/**
 * A standard emoji as text, or a custom one as its picture. A deleted one shows its name.
 * `inline` puts the picture in a line of text.
 */
export function EmojiGlyph({ emoji, inline = false }: { emoji: string; inline?: boolean }) {
  const name = customEmojiName(emoji);
  const custom = useStore((s) => (name ? s.emoji.find((item) => item.name === name) : undefined));
  if (!name) return <>{emoji}</>;
  if (!custom) return <span className="emoji-name">{emoji}</span>;
  return <img className={inline ? "inline-emoji" : "custom-emoji"} src={customEmojiPath(custom)} alt={emoji} title={inline ? emoji : undefined} draggable={false} loading="lazy" />;
}
