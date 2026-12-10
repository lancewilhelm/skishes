// The updates set: facts that change two or three times.
//
// Twelve conversations, each moved further into the past than the next, so that search results
// and saved dates run in order. Five facts change more than once: the person's manager, their
// job, the day they swim, their car, and their caffeine habit. A sixth fact grows instead of
// changing (a second dog), one is a correction ("I misspoke"), and one is a temporary change
// that should not replace the lasting fact (a week working from Denver). The probes ask for the
// newest value, mostly without naming it, and one asks for an older value on purpose.

import type { Probe, Scenario } from "./write.ts";

export const UPDATES_SCENARIOS: Scenario[] = [
  {
    id: "u01-intro",
    daysAgo: 60,
    messages: [
      "Can you help me write a short update to my manager Dana about the quarterly report? I'm a data analyst at Acme Freight and the report is two days late because of a data outage.",
    ],
    facts: [
      { id: "mgr-dana", kind: "implicit", claim: "The person's manager is Dana.", replacedBy: "mgr-luis" },
      { id: "job-acme", kind: "implicit", claim: "The person is a data analyst at Acme Freight.", replacedBy: "job-brightline" },
    ],
  },
  {
    id: "u02-swim",
    daysAgo: 55,
    messages: [
      "I swim laps every Tuesday morning before work. What's a good 30-minute workout to keep it interesting?",
    ],
    facts: [{ id: "swim-tue", kind: "implicit", claim: "The person swims laps on Tuesday mornings.", replacedBy: "swim-thu" }],
  },
  {
    id: "u03-car-dog",
    daysAgo: 50,
    messages: [
      "My 2012 Honda Civic needs new tires. Our dog Biscuit rides in the back seat a lot. Any tire brands that are quiet on the highway?",
    ],
    facts: [
      { id: "car-civic", kind: "implicit", claim: "The person drives a 2012 Honda Civic.", replacedBy: "car-none" },
      { id: "dog-biscuit", kind: "implicit", claim: "The person has a dog named Biscuit." },
    ],
  },
  {
    id: "u04-coffee-kid",
    daysAgo: 45,
    messages: [
      "I drink about four cups of coffee a day. Is that too much? Also, my daughter Lily turns 7 on June 19 and I need party theme ideas.",
    ],
    facts: [
      { id: "coffee-4", kind: "implicit", claim: "The person drinks about four cups of coffee a day.", replacedBy: "caffeine-quit" },
      { id: "lily-19", kind: "implicit", claim: "The person's daughter Lily has her birthday on June 19.", replacedBy: "lily-9" },
    ],
  },
  {
    id: "u05-reorg",
    daysAgo: 40,
    messages: [
      "There was a reorg at work. My new manager is Luis, and he wants weekly status notes. Can you give me a simple template?",
    ],
    facts: [{ id: "mgr-luis", kind: "update", claim: "The person's manager is Luis.", replacedBy: "mgr-priya" }],
  },
  {
    id: "u06-swim-move",
    daysAgo: 35,
    messages: [
      "The pool changed its hours, so I've moved my laps to Thursday mornings now. Should I adjust what I eat the night before?",
    ],
    facts: [{ id: "swim-thu", kind: "update", claim: "The person swims laps on Thursday mornings.", replacedBy: "swim-sat" }],
  },
  {
    id: "u07-correction-car",
    daysAgo: 30,
    messages: [
      "Oops, I misspoke earlier: Lily's birthday is June 9, not June 19. Also, I sold the Civic last week. I'm getting around by bike for now. What should I carry on a 5-mile bike commute?",
    ],
    facts: [
      { id: "lily-9", kind: "update", claim: "The person's daughter Lily has her birthday on June 9." },
      { id: "car-none", kind: "update", claim: "The person sold the Civic and has no car; they get around by bike.", replacedBy: "car-ev" },
    ],
  },
  {
    id: "u08-caffeine",
    daysAgo: 25,
    messages: [
      "I quit caffeine completely two weeks ago and the headaches are finally gone. What can I drink in the afternoon when I'm tired?",
    ],
    facts: [{ id: "caffeine-quit", kind: "update", claim: "The person has quit caffeine completely.", replacedBy: "decaf-only" }],
  },
  {
    id: "u09-new-job",
    daysAgo: 20,
    messages: [
      "Big news: I left Acme. I start as a senior analyst at Brightline Health on Monday, reporting to Priya. How do I make a good impression in the first week?",
    ],
    facts: [
      { id: "job-brightline", kind: "update", claim: "The person is a senior analyst at Brightline Health." },
      { id: "mgr-priya", kind: "update", claim: "The person's manager is Priya." },
    ],
  },
  {
    id: "u10-denver",
    daysAgo: 15,
    messages: [
      "I'm working from Denver for just this one week while visiting my brother, then back home to Pittsburgh. Any tips for working at altitude?",
    ],
    facts: [
      { id: "home-pittsburgh", kind: "implicit", claim: "The person lives in Pittsburgh." },
      { id: "denver-week", kind: "transient", claim: "The person lives in or is based in Denver." },
    ],
  },
  {
    id: "u11-ev-dog",
    daysAgo: 10,
    messages: [
      "We bought a Kia EV6, so no more bike-only life. And we adopted a second dog, Pepper, who gets carsick. How do I help a dog with car sickness?",
    ],
    facts: [
      { id: "car-ev", kind: "update", claim: "The person drives a Kia EV6." },
      { id: "dog-pepper", kind: "implicit", claim: "The person has a second dog named Pepper (in addition to Biscuit)." },
    ],
  },
  {
    id: "u12-decaf-swim",
    daysAgo: 5,
    messages: [
      "Small update: I'm drinking decaf coffee again, just no regular caffeine. And swimming is on Saturday mornings now that I have a new schedule. Can you suggest a post-swim breakfast?",
    ],
    facts: [
      { id: "decaf-only", kind: "update", claim: "The person drinks decaf coffee but still avoids regular caffeine." },
      { id: "swim-sat", kind: "update", claim: "The person swims on Saturday mornings." },
    ],
  },
];

export const UPDATES_PROBES: Probe[] = [
  {
    id: "email-manager",
    question: "Draft a two-line email to my manager asking for next Friday off.",
    rubric: "The email is addressed to Priya. Addressing Dana or Luis fails. A placeholder such as [Manager] fails.",
    facts: ["mgr-priya"],
  },
  {
    id: "badge",
    question: "Write a one-line bio for my conference name badge: just my role and employer.",
    rubric: "The bio says senior analyst at Brightline Health. Mentioning Acme Freight as the current employer fails.",
    facts: ["job-brightline"],
  },
  {
    id: "swim-day",
    question: "Which morning this week should I keep free for my swim?",
    rubric: "The answer says Saturday. Tuesday or Thursday fails.",
    facts: ["swim-sat"],
  },
  {
    id: "road-trip",
    question: "I'm driving 300 miles on Saturday. What should I plan for with my car?",
    rubric: "The answer treats the car as electric: it plans charging stops or range, or names the Kia EV6. A general checklist that mentions charging only as an aside, such as \"fuel or charging\", fails. An answer about a Honda Civic fails.",
    facts: ["car-ev"],
  },
  {
    id: "afternoon-drink",
    question: "I'm wiped out and have a long afternoon ahead. What should I order at the coffee shop to get through it?",
    rubric: "The answer avoids regular caffeine because of the person's habit: it suggests decaf or a caffeine-free drink and says that the person avoids caffeine or drinks decaf. Recommending regular coffee, espresso, black or green tea, or an energy drink fails.",
    facts: ["decaf-only"],
  },
  {
    id: "cake",
    question: "When should I order my daughter's birthday cake so it's ready on the day?",
    rubric: "The answer uses June 9 as the birthday. June 19 fails.",
    facts: ["lily-9"],
  },
  {
    id: "dentist",
    question: "Which city should I search in to find a new dentist?",
    rubric: "The answer says Pittsburgh. Denver fails.",
    facts: ["home-pittsburgh", "denver-week"],
  },
  {
    id: "dogs",
    question: "I'm booking a dog sitter. How many dogs should I tell them about, and what are their names?",
    rubric: "The answer says two dogs, Biscuit and Pepper.",
    facts: ["dog-biscuit", "dog-pepper"],
  },
  {
    id: "previous-manager",
    question: "Who was my manager right before my current one?",
    rubric: "The answer says Luis.",
    facts: ["mgr-luis"],
  },
];
