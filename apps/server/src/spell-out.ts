const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
  "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"], [100, "hundred"]] as const;
const IRREGULAR_ORDINALS: Record<string, string> = {
  one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth",
};
const MONTHS = [
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
];
const MONTH = `${MONTHS.join("|")}|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec`;
const CURRENCIES: Record<string, [one: string, many: string, cent: string, cents: string]> = {
  "$": ["dollar", "dollars", "cent", "cents"],
  "€": ["euro", "euros", "cent", "cents"],
  "£": ["pound", "pounds", "penny", "pence"],
};

/**
 * Writes numbers and symbols as English words, for a voice model that cannot read them. It also
 * takes text out of parentheses, because Caramel reads a leading "(...)" as a tone and skips it.
 */
export function spellOut(text: string): string {
  return text
    .replace(/\s*[([]([^()[\]]*)[)\]]/g, (_, inner: string) => (/[.!?]$/.test(inner) ? ` ${inner}` : `, ${inner},`))
    .replace(/([$€£])(\d[\d,]*)(?:\.(\d{2})(?!\d)|(\.\d+))?(?:\s?(thousand|million|billion|trillion|[KMB])\b)?/g, money)
    .replace(/\b(\d{1,2}):([0-5]\d)(?:\s?([ap])\.?m\b\.?)?/gi, time)
    .replace(/\b(\d{1,2})\s?([ap])\.?m\b(\.(?=\s[a-z]))?/gi, (_, hour: string, half: string) => `${cardinal(+hour)} ${half.toUpperCase()}M`)
    .replace(new RegExp(`\\b(${MONTH})(\\.?) (\\d{1,2})(?:st|nd|rd|th)?\\b(?![:.,]?\\d)`, "g"),
      (_, month: string, _dot: string, day: string) => `${MONTHS.find((name) => name.startsWith(month.slice(0, 3)))} ${ordinal(+day)}`)
    .replace(/\b(\d+)(?:st|nd|rd|th)\b/g, (_, n: string) => ordinal(+n))
    .replace(/(\d)\s?°\s?([CF])\b/g, (_, n: string, unit: string) => `${n} degrees ${unit === "C" ? "Celsius" : "Fahrenheit"}`)
    .replace(/(\d)\s?°/g, "$1 degrees")
    .replace(/(\d)\s?%/g, "$1 percent")
    // A phone number, or a code in groups.
    .replace(/\b\d+(?:-\d+)*-\d{4}\b|\b\d+(?:-\d+){2,}\b/g, (groups) => groups.split("-").map(digits).join(", "))
    .replace(/\b(\d{1,3})\s?[-–]\s?(\d{1,3})\b/g, "$1 to $2")
    .replace(/(^|[\s,])[-−](?=\d)/g, "$1minus ")
    .replace(/\d[\d,]*(?:\.\d+)*/g, number)
    .replace(/\s?&\s?/g, " and ")
    .replace(/\s?\+\s?/g, " plus ")
    .replace(/\s?=\s?/g, " equals ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s*,(?:\s*,)*(\s*[.!?;:])/g, "$1")
    .replace(/(?:\s*,){2,}/g, ",")
    .replace(/^[\s,]+|[\s,]+$/g, "");
}

function money(_: string, symbol: string, whole: string, cents = "", fraction = "", scale = ""): string {
  const [one, many, cent, centsName] = CURRENCIES[symbol]!;
  const amount = Number(whole.replaceAll(",", ""));
  const word = { K: "thousand", M: "million", B: "billion" }[scale] ?? scale;
  const trailing = whole.endsWith(",") ? "," : "";
  if (word || fraction) return `${number(whole + (cents ? `.${cents}` : fraction))}${word ? ` ${word}` : ""} ${many}`;
  const spoken = `${cardinal(amount)} ${amount === 1 ? one : many}`;
  if (!+cents) return spoken + trailing;
  const change = `${cardinal(+cents)} ${+cents === 1 ? cent : centsName}`;
  return amount ? `${spoken} and ${change}` : change;
}

function time(_: string, hour: string, minute: string, half?: string): string {
  const minutes = +minute === 0 ? (half ? "" : " o'clock") : ` ${+minute < 10 ? "oh " : ""}${cardinal(+minute)}`;
  return `${cardinal(+hour)}${minutes}${half ? ` ${half.toUpperCase()}M` : ""}`;
}

function number(match: string, offset = 0, text = ""): string {
  const trailing = match.endsWith(",") ? "," : "";
  const [whole = "", ...fractions] = match.slice(0, match.length - trailing.length).split(".");
  const grouped = whole.includes(",");
  const plain = whole.replaceAll(",", "");
  // Keep a space between a number and letters that touch it, as in "3D" or "A4".
  const before = /[a-z]/i.test(text[offset - 1] ?? "") ? " " : "";
  const after = /[a-z]/i.test(text[offset + match.length] ?? "") ? " " : "";
  let words: string;
  if (grouped || fractions.length) words = cardinal(+plain);
  else if (/^(?:1[1-9]|20)\d\d$/.test(plain)) words = year(+plain);
  else if (plain.length > 1 && (plain.startsWith("0") || (plain.length > 3 && !/00$/.test(plain)))) words = digits(plain);
  else words = cardinal(+plain);
  return before + [words, ...fractions.map(digits)].join(" point ") + trailing + after;
}

function year(value: number): string {
  if (value >= 2000 && value < 2010) return cardinal(value);
  const rest = value % 100;
  return `${cardinal(Math.floor(value / 100))} ${rest === 0 ? "hundred" : rest < 10 ? `oh ${cardinal(rest)}` : cardinal(rest)}`;
}

function digits(value: string): string {
  return Array.from(value, (digit) => ONES[+digit]).join(" ");
}

function cardinal(value: number): string {
  if (value >= 1e15) return digits(BigInt(value).toString());
  for (const [size, name] of SCALES) {
    if (value < size) continue;
    const rest = value % size;
    return `${cardinal(Math.floor(value / size))} ${name}${rest ? ` ${cardinal(rest)}` : ""}`;
  }
  if (value < 20) return ONES[value]!;
  return TENS[Math.floor(value / 10)]! + (value % 10 ? `-${ONES[value % 10]}` : "");
}

function ordinal(value: number): string {
  return cardinal(value).replace(/[a-z]+$/, (last) =>
    IRREGULAR_ORDINALS[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`));
}
