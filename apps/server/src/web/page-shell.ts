/** A page with more text than this is taken as it is, whatever it says about scripts. */
export const SHELL_TEXT = 1_500;

const NEEDS_SCRIPTS = new RegExp([
  String.raw`\b(?:please|must|need to|have to) (?:enable|turn on|activate|allow) java ?script\b`,
  String.raw`\b(?:enable|turn on|activate|allow) java ?script (?:to|and|in your browser|in order)\b`,
  String.raw`\bjava ?script (?:is|must be|needs to be|has to be) (?:required|disabled|enabled|turned off|turned on|not enabled|not available)\b`,
  String.raw`\b(?:requires?|needs) java ?script\b`,
  String.raw`\b(?:doesn['’]t|does not|won['’]t|will not|can ?not|can['’]t) (?:work|run|load|function)(?: properly| correctly)? without java ?script\b`,
].join("|"), "i");

/** A line that says only that something loads, such as "Loading…" or "Loading, please wait...". */
const LOADING_LINE = /^[ \t#*_>-]{0,10}(?:(?:please wait|just a second)\W{1,5})?loading(?: (?:the )?(?:page|app|application|content|site))?(?:\W{1,5}please wait)?[ \t.…*_]{0,10}$/im;

const ROOT = String.raw`<(?:(?:div|main|section)\b[^<>]{0,300}\bid\s{0,5}=\s{0,5}["']?(?:root|app|__next|__nuxt|___gatsby|svelte|react-root|app-root|main-app)["']?(?:\s[^<>]{0,300})?|app-root\b[^<>]{0,300})>`;
/**
 * An element that a script fills with the whole page, and that is still empty or says only "Loading". The HTML has to
 * show this, because the text extractor can drop such a line. Every repeat has a limit, because the page comes from a
 * stranger.
 */
const EMPTY_ROOT = new RegExp(String.raw`${ROOT}\s{0,200}(?:<\/(?:div|main|section|app-root)>|(?:<[^<>]{0,300}>\s{0,50}){0,5}loading(?:[\s.…]|&hellip;){0,10}<\/)`, "i");
const SCRIPT_FILE = /<script\b[^<>]{0,500}\bsrc\s{0,5}=/i;

/** Whether a page's text is only what it shows while its scripts have not run: a request to turn them on, or "Loading…". */
export function isPlaceholderText(text: string): boolean {
  return text.length < SHELL_TEXT && (NEEDS_SCRIPTS.test(text) || LOADING_LINE.test(text));
}

/** Whether a page that was fetched without running its scripts needs them to show its content. */
export function needsScripts(html: string, text: string): boolean {
  return text.length < SHELL_TEXT && /<script/i.test(html)
    && (isPlaceholderText(text) || (SCRIPT_FILE.test(html) && EMPTY_ROOT.test(html)));
}
