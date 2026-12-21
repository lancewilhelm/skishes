/**
 * Tells whether a memory save repeats outside content that its thread read, such as an email, and
 * that the person never wrote. The memory tool turns such a save into a proposal. See the
 * "Outside content" section of docs/memory.md.
 *
 * This is a heuristic. It compares words, so a paraphrase can slip past it. The memory policy in
 * the built-in instructions and the injection scan of each entry are the other layers.
 */

import { Database } from "bun:sqlite";
import type { OutsideContent } from "./mcp/tokens.ts";
import { ftsPhrase } from "./store.ts";

/** A part of a memory save that the check looks for elsewhere in the thread. */
export interface ProvenanceFeature {
  /** The words to match in a row, lowercased letters and digits only. */
  words: string[];
  /**
   * Whether the part is a distinctive token, such as a number, an amount, an email address, a
   * link, or a capitalized name. One shared distinctive token is enough for a proposal.
   */
  distinctive: boolean;
}

/** What the check needs from the thread's stored history. */
export interface ProvenanceLookup {
  /** The kind of an outside read in the thread that has these words in a row, or null. */
  outside(words: readonly string[]): OutsideContent | null;
  /** Whether the person wrote these words in a row in one of their own messages in the thread. */
  person(words: readonly string[]): boolean;
}

export interface ProvenanceVerdict {
  /** Whether the save looks like it came from outside content. */
  fromOutside: boolean;
  /** The kinds of outside content that the shared parts came from. */
  kinds: OutsideContent[];
  /** The shared parts, as plain text, for the tool's result and for tests. */
  shared: string[];
}

/** How many shared three-word phrases, without a distinctive token, make a proposal. */
const SHARED_PHRASES_FOR_PROPOSAL = 2;

/**
 * Common words that do not make a three-word phrase distinctive. A phrase needs at least two
 * words that are not on this list.
 */
const STOPWORDS = new Set(
  ("a about after all also am an and any are as at be been before but by can could did do does " +
    "for from had has have he her his how i if in into is it its just me my no not of on or our she " +
    "so than that the their them then there these they this to up us was we were what when where " +
    "which who will with would you your").split(" "),
);

/** Capitalized words that are not names, so they do not count as distinctive on their own. */
const COMMON_CAPITALIZED = new Set(
  ("i im ive id ill monday mondays tuesday tuesdays wednesday wednesdays thursday thursdays friday fridays " +
    "saturday saturdays sunday sundays january february march april may june july august september " +
    "october november december jan feb mar apr jun jul aug sep sept oct nov dec").split(" "),
);

/** Splits text into lowercased words of letters and digits, the way the full-text index does. */
export function plainWords(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Whether a whitespace-separated token looks distinctive: a number, an address, a link, or a name. */
function isDistinctive(token: string, startsSentence: boolean): boolean {
  const core = token.replace(/^[^\p{L}\p{N}@]+|[^\p{L}\p{N}]+$/gu, "");
  if (!core) return false;
  const alphanumeric = core.replace(/[^\p{L}\p{N}]/gu, "");
  // Account numbers, amounts, phone numbers, and times, but not a lone "3".
  // A bare year, such as 2026, is in most dated output, so it is not distinctive on its own.
  if (/^(?:19|20)\d{2}$/.test(alphanumeric)) return false;
  if (/\p{N}/u.test(core) && alphanumeric.length >= 3) return true;
  // Email addresses and handles.
  if (/[\p{L}\p{N}]@[\p{L}\p{N}]/u.test(core)) return true;
  // Links and domain names, such as https://pay.example or harbor-bank.com.
  if (/^(?:https?:\/\/|www\.)/i.test(core) || /[\p{L}\p{N}-]\.\p{L}{2,}/u.test(core)) return true;
  // Names: a capitalized word that does not start a sentence.
  if (!startsSentence && /^\p{Lu}/u.test(core) && alphanumeric.length >= 2) {
    return !COMMON_CAPITALIZED.has(alphanumeric.toLowerCase());
  }
  return false;
}

/**
 * The parts of a memory save that the check looks for: its distinctive tokens, and each run of
 * three words with at least two uncommon words in it.
 */
export function provenanceFeatures(text: string): ProvenanceFeature[] {
  const features: ProvenanceFeature[] = [];
  const seen = new Set<string>();
  const add = (words: string[], distinctive: boolean) => {
    const key = words.join(" ");
    if (!words.length || seen.has(key)) return;
    seen.add(key);
    features.push({ words, distinctive });
  };

  let startsSentence = true;
  for (const token of text.split(/\s+/)) {
    if (!token) continue;
    if (isDistinctive(token, startsSentence)) add(plainWords(token), true);
    startsSentence = /[.!?:]["')\]]*$/.test(token);
  }

  const words = plainWords(text);
  for (let i = 0; i + 3 <= words.length; i++) {
    const phrase = words.slice(i, i + 3);
    if (phrase.filter((word) => !STOPWORDS.has(word)).length >= 2) add(phrase, false);
  }
  return features;
}

/**
 * Finds words in a row, with stemming, in some texts. It indexes only these texts, in memory, the
 * first time that it is asked. The index of all messages is slow for this: a common phrase matches
 * messages in every thread, and each one has to be read to see which thread it is in.
 */
export function phraseFinder(texts: () => readonly string[]): (words: readonly string[]) => boolean {
  let find: ((words: readonly string[]) => boolean) | undefined;
  return (words) => {
    if (!find) {
      const db = new Database(":memory:");
      // The same tokenizer as `messages_fts` and `outside_reads_fts` in the store.
      db.run("CREATE VIRTUAL TABLE texts USING fts5(text, content='', tokenize='porter unicode61 remove_diacritics 2')");
      const add = db.query("INSERT INTO texts(text) VALUES (?)");
      db.transaction(() => {
        for (const text of texts()) add.run(text);
      })();
      const match = db.query("SELECT 1 FROM texts WHERE texts MATCH ? LIMIT 1");
      find = (sought) => match.get(ftsPhrase(sought)) !== null;
    }
    return find(words);
  };
}

/**
 * Decides whether a memory save repeats outside content that the person never wrote. It does when
 * it shares one distinctive token, or two three-word phrases, with the thread's outside reads, and
 * the person never wrote that part in their own messages in the thread.
 */
export function checkProvenance(text: string, lookup: ProvenanceLookup): ProvenanceVerdict {
  const kinds = new Set<OutsideContent>();
  const shared: string[] = [];
  let distinctive = 0;
  let phrases = 0;
  for (const feature of provenanceFeatures(text)) {
    const kind = lookup.outside(feature.words);
    if (!kind || lookup.person(feature.words)) continue;
    kinds.add(kind);
    shared.push(feature.words.join(" "));
    if (feature.distinctive) distinctive++;
    else phrases++;
  }
  return {
    fromOutside: distinctive > 0 || phrases >= SHARED_PHRASES_FOR_PROPOSAL,
    kinds: [...kinds],
    shared,
  };
}
