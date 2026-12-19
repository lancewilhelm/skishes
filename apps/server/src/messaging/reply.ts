import { type MessagingAdapter, type Posted, type ReplyTarget, splitText } from "./adapter.ts";

const WORKING_TEXT = "Working on it…";

/** A link to a place in the web app has no host, so a bot's message keeps only its words. */
export function withoutAppLinks(text: string): string {
  return text.replace(/(?<!!)\[([^\]\n]+)\]\(\/(?!\/)[^)\s]*\)/g, "$1");
}

/**
 * One answer in a bot conversation. It posts once, edits that post at most once per
 * `editIntervalMs` while the answer streams, and adds posts when the answer outgrows the
 * platform's length limit. Every network call runs in order on one chain.
 */
export class LiveReply {
  private readonly posted: Array<Posted & { shown: string }> = [];
  private text = "";
  private chain: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastSync = 0;
  private finished = false;

  constructor(
    private readonly adapter: MessagingAdapter,
    private readonly target: ReplyTarget,
    /** Called for each new post, so that a reply to it continues the right thread. */
    private readonly onPosted: (posted: Posted) => void,
    private readonly editIntervalMs = adapter.editIntervalMs,
  ) {}

  /** Posts the placeholder at once. */
  begin(): void {
    this.enqueue([WORKING_TEXT]);
  }

  append(text: string): void {
    this.text += text;
    this.schedule();
  }

  replace(text: string): void {
    this.text = text;
    this.schedule();
  }

  /** Shows the final text, and resolves when every post and edit is done. */
  async finish(text: string): Promise<void> {
    this.finished = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.enqueue(splitText(withoutAppLinks(text), this.adapter.maxLength));
    await this.chain;
  }

  private schedule(): void {
    if (this.finished || this.timer) return;
    const wait = Math.max(0, this.lastSync + this.editIntervalMs - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.finished) return;
      this.enqueue(this.text.trim() ? splitText(withoutAppLinks(this.text), this.adapter.maxLength) : [WORKING_TEXT]);
    }, wait);
  }

  private enqueue(parts: string[]): void {
    this.lastSync = Date.now();
    this.chain = this.chain.then(() => this.sync(parts)).catch((error: unknown) => {
      console.error(`Skishes could not update a bot reply: ${error instanceof Error ? error.message : error}`);
    });
  }

  private async sync(parts: string[]): Promise<void> {
    for (const [index, part] of parts.entries()) {
      const existing = this.posted[index];
      if (existing) {
        if (existing.shown !== part) {
          await this.adapter.edit(existing, part);
          existing.shown = part;
        }
        continue;
      }
      const target = index === 0 ? this.target : this.posted[index - 1]!.next;
      const posted = await this.adapter.post(target, part);
      this.posted.push({ ...posted, shown: part });
      this.onPosted(posted);
    }
    // The text got shorter, which is rare. Empty the posts that it no longer fills.
    for (const extra of this.posted.slice(parts.length)) {
      if (extra.shown !== "…") {
        await this.adapter.edit(extra, "…");
        extra.shown = "…";
      }
    }
  }
}
