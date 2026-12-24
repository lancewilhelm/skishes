/**
 * Tells whether a web address stands in a text, so that Skishes can see who gave it. An address that
 * the model put together itself could carry private data to the site that it names.
 */

/** What may follow an address in a text: its end, a fragment, or punctuation that is not part of it. */
const AFTER_ADDRESS = /^\/?(?:$|[\s<>"'`)\]}|\\*#]|[.,;:!?]+(?:$|[\s<>"'`)\]}|\\*]))/;
const BEFORE_HOST = /(?:^|[^\p{L}\p{N}.@/_-])$/u;

/** The ways to write one address: as given and in its standard form, each without a fragment or a last slash. */
export function addressForms(address: string): string[] {
  const forms = [address.trim(), URL.parse(address.trim())?.href ?? ""].map((form) => form.replace(/#.*$/s, "").replace(/\/$/, ""));
  return [...new Set(forms.filter(Boolean))];
}

/** Whether `text` holds the whole address, and not only the start of a longer one. */
export function quotesAddress(text: string, form: string): boolean {
  for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + 1)) {
    if (AFTER_ADDRESS.test(text.slice(at + form.length, at + form.length + 20))) return true;
  }
  return false;
}

/** Whether a person named the front page of this address by its host, such as "look at example.com". */
export function namesHost(text: string, address: string): boolean {
  const url = URL.parse(address);
  if (!url || url.pathname !== "/" || url.search || url.port) return false;
  const lower = text.toLowerCase();
  const host = url.hostname.replace(/^www\./, "");
  for (let at = lower.indexOf(host); at !== -1; at = lower.indexOf(host, at + 1)) {
    const before = lower.slice(Math.max(0, at - 20), at).replace(/(?:https?:\/\/)?(?:www\.)?$/, "");
    if (BEFORE_HOST.test(before) && AFTER_ADDRESS.test(lower.slice(at + host.length, at + host.length + 20))) return true;
  }
  return false;
}
