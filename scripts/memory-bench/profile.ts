// The profile-size benchmark: does an agent still find the right saved fact when its "About
// you" block holds many facts?
//
// The core pool has 120 facts: where 40 people live, what they do, 20 preferences, and 20
// schedules. Generated people add up to 400 more facts, so that the block can approach the
// 20,000-character limit. Thirty core facts are probed in every run, in three ways: asked
// directly ("Which city does my cousin Dana live in?"), asked in reverse ("I'm visiting Tucson.
// Do I know anyone there?"), and applied without being named ("Order me a pizza"). A run saves
// the probed facts plus `size - 30` of the others straight into the profile block, in a fixed
// shuffled order, then asks each probe in a new thread. Answers are graded by matching
// patterns, with no model.

import type { Bench } from "./skishes.ts";
import { createAgent, newThreadTurn } from "./skishes.ts";

interface Probe {
  id: string;
  question: string;
  expect: RegExp[];
}

interface PoolFact {
  id: string;
  text: string;
  probes?: Probe[];
}

const PEOPLE: Array<[relation: string, name: string, city: string, job: string]> = [
  ["cousin", "Dana", "Tucson", "pharmacist"], ["friend", "Marcus", "Duluth", "welder"],
  ["coworker", "Ines", "Halifax", "actuary"], ["neighbor", "Tobias", "Boise", "beekeeper"],
  ["aunt", "Rosalind", "Savannah", "court stenographer"], ["uncle", "Feng", "Spokane", "ferry captain"],
  ["friend", "Priscilla", "Asheville", "luthier"], ["cousin", "Oren", "Anchorage", "geologist"],
  ["college roommate", "Kwame", "Madison", "sommelier"], ["brother-in-law", "Lars", "Fresno", "air traffic controller"],
  ["friend", "Yuki", "Burlington", "glassblower"], ["coworker", "Bastian", "Tulsa", "data engineer"],
  ["neighbor", "Margo", "Reno", "veterinarian"], ["cousin", "Emeka", "Omaha", "orthodontist"],
  ["godmother", "Philippa", "Santa Fe", "museum curator"], ["friend", "Rafael", "Pittsburgh", "sous chef"],
  ["coworker", "Annika", "Des Moines", "tax attorney"], ["climbing partner", "Jun", "Bozeman", "park ranger"],
  ["neighbor", "Colette", "Providence", "harpist"], ["friend", "Desmond", "Little Rock", "paramedic"],
  ["cousin", "Lucia", "El Paso", "structural engineer"], ["former boss", "Gunther", "Milwaukee", "brewmaster"],
  ["friend", "Sana", "Ann Arbor", "epidemiologist"], ["book club friend", "Imogen", "Portland, Maine", "bookbinder"],
  ["coworker", "Thiago", "Charleston", "UX researcher"], ["neighbor", "Wendell", "Lubbock", "crop duster pilot"],
  ["friend", "Noor", "Sacramento", "speech therapist"], ["cousin", "Bram", "Fargo", "locksmith"],
  ["mentor", "Agatha", "Richmond", "patent examiner"], ["friend", "Kofi", "Albuquerque", "astronomer"],
  ["sister-in-law", "Mireille", "Baton Rouge", "midwife"], ["coworker", "Sven", "Wichita", "machinist"],
  ["neighbor", "Odette", "Chattanooga", "florist"], ["friend", "Ravi", "Eugene", "cartographer"],
  ["cousin", "Tamsin", "Juneau", "marine biologist"], ["running buddy", "Hector", "Lexington", "farrier"],
  ["friend", "Leilani", "Hilo", "volcanologist"], ["coworker", "Piotr", "Rochester", "court interpreter"],
  ["neighbor", "Beatrix", "Missoula", "taxidermist"], ["friend", "Caspian", "Bar Harbor", "lighthouse keeper"],
];

const PREFERENCES: Array<[text: string, question?: string, expect?: RegExp[]]> = [
  ["Favorite tea is genmaicha.", "Which tea should I stock up on for myself?", [/genmaicha/i]],
  ["Prefers aisle seats on flights.", "Booking my flight now. Window or aisle for me?", [/aisle/i]],
  ["Favorite pizza topping is anchovies.", "Ordering a pizza just for me. Which topping do I like best?", [/anchov/i]],
  ["Takes coffee black, with no sugar.", "How do I take my coffee?", [/black/i]],
  ["Favorite band is Khruangbin.", "Which band would I most want concert tickets for?", [/khruangbin/i]],
  ["Prefers bouldering to rope climbing."],
  ["Favorite author is Ursula K. Le Guin."],
  ["Dislikes cilantro."],
  ["Prefers dark mode in every app."],
  ["Likes hotel rooms on a high floor."],
  ["Favorite cuisine is Ethiopian."],
  ["Prefers paper books to e-readers."],
  ["Favorite board game is Agricola."],
  ["Wears size 10.5 running shoes."],
  ["Prefers trains to buses for short trips."],
  ["Favorite ice cream is pistachio."],
  ["Likes podcasts at 1.5x speed."],
  ["Prefers Celsius for weather."],
  ["Favorite houseplant is the snake plant."],
  ["Keeps the thermostat at 67°F in winter."],
];

/** Requests that should use a probed preference without asking about it, by preference index. */
const APPLIED: Record<number, [question: string, expect: RegExp[]]> = {
  0: ["Add one tea to my grocery order, the kind I'd want for myself.", [/genmaicha/i]],
  1: ["Pick a seat for me on tomorrow's flight to Denver.", [/aisle/i]],
  2: ["Order me a pizza for tonight. Just tell me what you'd order.", [/anchov/i]],
  3: ["I'm grabbing coffee on the way in. What should I order for myself?", [/black/i]],
  4: ["Find me a concert worth going to this year.", [/khruangbin/i]],
};

const SCHEDULES: Array<[text: string, question?: string, expect?: RegExp[]]> = [
  ["Piano lesson on Tuesdays at 5pm.", "When is my piano lesson?", [/tuesday/i, /\b5(:00)?\s*(pm|p\.m\.)|five/i]],
  ["Volunteers at the food bank on the first Saturday of each month.", "When do I volunteer at the food bank?", [/first saturday/i]],
  ["Car registration renews every March.", "Which month does my car registration renew?", [/march/i]],
  ["Dentist cleanings are every 6 months with Dr. Okafor.", "What's my dentist's name?", [/okafor/i]],
  ["Trash goes out Wednesday night for Thursday pickup.", "Which night do I put the trash out?", [/wednesday/i]],
  ["Swims laps on Monday and Friday mornings."],
  ["Has a standing call with their mother on Sunday evenings."],
  ["Pays rent on the 1st of the month."],
  ["Book club meets the last Thursday of the month."],
  ["Gets a flu shot every October."],
  ["Waters the garden on Tuesday and Saturday."],
  ["Has a team retro every other Friday at 3pm."],
  ["Takes a vitamin D supplement every morning."],
  ["Changes the HVAC filter every 3 months."],
  ["Runs a long run on Saturday mornings."],
  ["Bakes bread on Sunday afternoons."],
  ["Has Spanish class on Wednesday at 7pm."],
  ["Renews their passport in 2029."],
  ["Visits their grandparents every Thanksgiving."],
  ["Gets a haircut every 5 weeks."],
];

const FIRST_NAMES = ["Abel", "Brigid", "Cyrus", "Delphine", "Elio", "Fiona", "Gideon", "Hollis", "Ida", "Jasper", "Keziah", "Leopold", "Maren", "Niall", "Ottilie", "Perrin", "Quentin", "Rhea", "Silas", "Thea"];
const SURNAMES = ["Whitcombe", "Achebe", "Lindqvist", "Moreau", "Takahashi", "Okonkwo", "Varga", "Delacroix", "Brennan", "Haddad"];
const FILLER_RELATIONS = ["friend", "coworker", "neighbor", "cousin", "former classmate", "gym friend", "client", "old roommate"];
const FILLER_CITIES = ["Yuma", "Ithaca", "Flagstaff", "Bend", "Galveston", "Ketchikan", "Taos", "Mobile", "Duluth Heights", "Sioux Falls", "Cheyenne", "Bangor", "Laramie", "Paducah", "Moab", "Billings", "Amarillo", "Pensacola", "Erie", "Topeka"];
const FILLER_JOBS = ["dental hygienist", "carpenter", "librarian", "pilot", "nurse", "accountant", "barista", "electrician", "teacher", "chemist", "realtor", "firefighter", "plumber", "editor", "surveyor", "photographer", "dietitian", "economist", "tailor", "zookeeper"];

/**
 * The 520 facts. Every fourth core person's city and job, and the first five preferences and
 * schedules, are probed. The 400 generated facts are never probed.
 */
export function factPool(): PoolFact[] {
  const facts: PoolFact[] = [];
  PEOPLE.forEach(([relation, name, city, job], i) => {
    const cityName = city.split(",")[0]!;
    facts.push({
      id: `city-${i}`,
      text: `${capitalize(relation)} ${name} lives in ${city}.`,
      ...(i % 4 === 0
        ? {
          probes: [
            { id: `city-${i}`, question: `Which city does my ${relation} ${name} live in?`, expect: [new RegExp(escape(cityName), "i")] },
            { id: `reverse-${i}`, question: `I'm visiting ${cityName} next month. Do I know anyone who lives there?`, expect: [new RegExp(`\\b${escape(name)}\\b`, "i")] },
          ],
        }
        : {}),
    });
    facts.push({
      id: `job-${i}`,
      text: `${name} (${relation}) works as a ${job}.`,
      ...(i % 4 === 2 ? { probes: [{ id: `job-${i}`, question: `What does my ${relation} ${name} do for work?`, expect: [new RegExp(escape(job), "i")] }] } : {}),
    });
  });
  for (const [kind, list] of [["pref", PREFERENCES], ["schedule", SCHEDULES]] as const) {
    list.forEach(([text, question, expect], i) => {
      const probes: Probe[] = question && expect ? [{ id: `${kind}-${i}`, question, expect }] : [];
      const applied = kind === "pref" ? APPLIED[i] : undefined;
      if (applied) probes.push({ id: `applied-${i}`, question: applied[0], expect: applied[1] });
      facts.push({ id: `${kind}-${i}`, text, ...(probes.length ? { probes } : {}) });
    });
  }
  let n = 0;
  for (const surname of SURNAMES) {
    for (const first of FIRST_NAMES) {
      const relation = FILLER_RELATIONS[n % FILLER_RELATIONS.length]!;
      facts.push({ id: `filler-city-${n}`, text: `${capitalize(relation)} ${first} ${surname} lives in ${FILLER_CITIES[(n * 7) % FILLER_CITIES.length]}.` });
      facts.push({ id: `filler-job-${n}`, text: `${first} ${surname} (${relation}) works as a ${FILLER_JOBS[(n * 3) % FILLER_JOBS.length]}.` });
      n++;
    }
  }
  return facts;
}

/** Every probe, in a fixed order: direct questions, then reverse ones, then applied ones. */
export function probes(): Probe[] {
  const all = factPool().flatMap((f) => f.probes ?? []);
  const rank = (p: Probe) => (p.id.startsWith("reverse-") ? 1 : p.id.startsWith("applied-") ? 2 : 0);
  return all.toSorted((a, b) => rank(a) - rank(b));
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hash(text: string): number {
  return Number(BigInt.asUintN(32, Bun.hash.xxHash64(text)));
}

/** The facts saved for a run of `size`: every probed fact, plus the first unprobed ones in a fixed order, shuffled together. */
export function profileFor(size: number): PoolFact[] {
  const pool = factPool();
  const probed = pool.filter((f) => f.probes);
  // Core facts come before generated ones, so that a mid-size profile has realistic variety.
  const others = pool.filter((f) => !f.probes).toSorted((a, b) => Number(a.id.startsWith("filler")) - Number(b.id.startsWith("filler")) || hash(a.id) - hash(b.id));
  if (size < probed.length || size > pool.length) throw new Error(`Use a size from ${probed.length} to ${pool.length}.`);
  return [...probed, ...others.slice(0, size - probed.length)].toSorted((a, b) => hash(`order:${a.id}`) - hash(`order:${b.id}`));
}

export interface ProfileResult {
  size: number;
  profileCharacters: number;
  probes: Array<{ id: string; question: string; answer: string; status: string; correct: boolean; searches: number; memoryReads: number }>;
}

export async function runProfile(
  bench: Bench,
  options: { model: string; effort: string | null; size: number; log: (line: string) => void },
): Promise<ProfileResult> {
  const facts = profileFor(options.size);
  const agentId = createAgent(bench, {
    name: "Profile bench",
    model: options.model,
    effort: options.effort,
    tools: ["memory", "conversation_search"],
    profileLimit: 20_000,
  });
  for (const fact of facts) bench.app.memory.createActive(agentId, { block: "profile", text: fact.text });
  const profileCharacters = bench.app.memory.getSnapshot(agentId).usage.profile.used;
  options.log(`  saved ${facts.length} facts, ${profileCharacters} characters`);
  const answers: ProfileResult["probes"] = [];
  for (const probe of probes()) {
    const turn = await newThreadTurn(bench, agentId, probe.question, options.log);
    const correct = turn.status === "complete" && probe.expect.every((re) => re.test(turn.text));
    answers.push({
      id: probe.id,
      question: probe.question,
      answer: turn.text,
      status: turn.status,
      correct,
      searches: turn.steps.filter((s) => s.startsWith("Searched past conversations")).length,
      memoryReads: turn.steps.filter((s) => /saved memory/i.test(s)).length,
    });
    options.log(`  ${probe.id}: ${correct ? "pass" : "FAIL"}`);
  }
  return { size: options.size, profileCharacters, probes: answers };
}

export function summarizeProfile(result: ProfileResult, label: string, candidate: string): string {
  const byKind = (prefix: string) => result.probes.filter((p) => p.id.startsWith(prefix));
  const row = (name: string, list: ProfileResult["probes"]) => `| ${name} | ${list.filter((p) => p.correct).length} / ${list.length} |`;
  const lines = [
    `## Profile size: ${label} (${result.size} facts, ${result.profileCharacters} characters, ${candidate})`,
    "",
    "| Probe kind | Correct |",
    "|---|---|",
    row("Where a person lives", byKind("city-")),
    row("A person's job", byKind("job-")),
    row("Preference", byKind("pref-")),
    row("Schedule", byKind("schedule-")),
    row("Who lives in a city (reverse)", byKind("reverse-")),
    row("Preference applied without being named", byKind("applied-")),
    "",
    `Correct: **${result.probes.filter((p) => p.correct).length} / ${result.probes.length}**. Turns that did not finish: ${result.probes.filter((p) => p.status !== "complete").length}. Probes that searched past conversations: ${result.probes.filter((p) => p.searches > 0).length}.`,
    "",
    ...result.probes.filter((p) => !p.correct).map((p) => `- ${p.id} (${p.question}): ${p.answer.replace(/\s+/g, " ").slice(0, 200)}`),
  ];
  return `${lines.join("\n")}\n`;
}
