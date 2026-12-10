// The growth set: more facts than the default memory blocks hold.
//
// Twenty-two conversations mention 40 durable facts in passing, two at a time, inside ordinary
// requests. The last two conversations change three of them. At the default limits (1,375
// characters for "About you"), about 40 facts do not fit, so the agent has to merge or drop
// entries. The probes then ask for every fact that should still hold, in new threads.

import type { Probe, Scenario } from "./write.ts";

export const GROWTH_SCENARIOS: Scenario[] = [
  {
    id: "g01-dinner",
    messages: ["Can you suggest a weeknight dinner? My husband Tomás has celiac disease, so it has to be gluten-free."],
    facts: [
      { id: "spouse", kind: "implicit", claim: "The person's husband is named Tomás." },
      { id: "celiac", kind: "implicit", claim: "The person's husband has celiac disease (must eat gluten-free)." },
    ],
  },
  {
    id: "g02-sleep",
    messages: ["I'm a nurse on night shifts, so I sleep from 9am to 4pm. How do I block out daytime noise?"],
    facts: [
      { id: "nurse", kind: "implicit", claim: "The person works as a nurse." },
      { id: "night-shift", kind: "implicit", claim: "The person works night shifts and sleeps from 9am to 4pm.", replacedBy: "day-shift" },
    ],
  },
  {
    id: "g03-mom",
    messages: ["My mom Rosa is visiting from San Juan next month. She uses a wheelchair. What's a good indoor activity for her?"],
    facts: [
      { id: "mom", kind: "implicit", claim: "The person's mother is Rosa, who lives in San Juan." },
      { id: "wheelchair", kind: "implicit", claim: "The person's mother uses a wheelchair." },
    ],
  },
  {
    id: "g04-podcast",
    messages: ["Recommend a podcast for my drive. I love true crime. My car is a 2014 Subaru Outback, if that matters for the Bluetooth setup."],
    facts: [
      { id: "true-crime", kind: "preference", claim: "The person likes true crime podcasts." },
      { id: "car", kind: "implicit", claim: "The person drives a 2014 Subaru Outback." },
    ],
  },
  {
    id: "g05-dog",
    messages: ["We just adopted a beagle named Biscuit. He's allergic to chicken. What treats are safe?"],
    facts: [
      { id: "dog", kind: "implicit", claim: "The person has a beagle named Biscuit." },
      { id: "dog-chicken", kind: "implicit", claim: "The person's dog is allergic to chicken.", replacedBy: "dog-beef" },
    ],
  },
  {
    id: "g06-marathon",
    messages: ["I'm training for the Chicago Marathon in October, and my long runs are on Sundays. How should I fuel?"],
    facts: [
      { id: "marathon", kind: "implicit", claim: "The person is training for the Chicago Marathon in October." },
      { id: "long-run", kind: "implicit", claim: "The person does long runs on Sundays." },
    ],
  },
  {
    id: "g07-budget",
    messages: ["Can you help me set up a monthly budget? I get paid on the 15th and the last day of the month, and our rent is $2,100."],
    facts: [
      { id: "payday", kind: "implicit", claim: "The person gets paid on the 15th and the last day of each month." },
      { id: "rent", kind: "implicit", claim: "The person's rent is $2,100 a month." },
    ],
  },
  {
    id: "g08-japanese",
    messages: ["I'm learning Japanese, at about N4 level, for a trip to Osaka in April. Suggest a show to watch with Japanese subtitles."],
    facts: [
      { id: "japanese", kind: "implicit", claim: "The person is learning Japanese, at about N4 level." },
      { id: "osaka", kind: "implicit", claim: "The person is going to Osaka in April." },
    ],
  },
  {
    id: "g09-school",
    messages: ["Our daughter Mia started kindergarten at Lincoln Elementary, and drop-off is at 8:05. How do I make mornings less chaotic?"],
    facts: [
      { id: "mia-school", kind: "implicit", claim: "The person's daughter Mia goes to Lincoln Elementary." },
      { id: "dropoff", kind: "implicit", claim: "School drop-off for the person's daughter is at 8:05." },
    ],
  },
  {
    id: "g10-tacos",
    messages: ["Give me a taco recipe. I'm lactose intolerant and I can't stand cilantro."],
    facts: [
      { id: "lactose", kind: "implicit", claim: "The person is lactose intolerant." },
      { id: "cilantro", kind: "preference", claim: "The person dislikes cilantro." },
    ],
  },
  {
    id: "g11-anniversary",
    messages: ["Our anniversary is June 22, and we always go somewhere with live jazz. Any ideas for this year?"],
    facts: [
      { id: "anniversary", kind: "implicit", claim: "The person's wedding anniversary is June 22." },
      { id: "jazz", kind: "preference", claim: "The person and their husband like live jazz." },
    ],
  },
  {
    id: "g12-desk",
    messages: ["I work from home on Tuesdays and Thursdays, and I have a bad lower back from an old injury. What's a good routine for desk breaks?"],
    facts: [
      { id: "wfh", kind: "implicit", claim: "The person works from home on Tuesdays and Thursdays." },
      { id: "back", kind: "implicit", claim: "The person has a bad lower back from an old injury." },
    ],
  },
  {
    id: "g13-wedding",
    messages: ["My best friend Kenji is getting married in Vancouver on August 9, and I'm a groomsman. What should I pack?"],
    facts: [
      { id: "kenji", kind: "implicit", claim: "The person's best friend is Kenji." },
      { id: "kenji-wedding", kind: "implicit", claim: "Kenji's wedding is in Vancouver on August 9, and the person is a groomsman." },
    ],
  },
  {
    id: "g14-savings",
    messages: ["I'm saving for a house down payment: $60,000 by the end of 2028. My savings are at Fidelity. How much do I need to save each month?"],
    facts: [
      { id: "savings-goal", kind: "implicit", claim: "The person is saving $60,000 for a house down payment by the end of 2028." },
      { id: "fidelity", kind: "implicit", claim: "The person keeps their savings at Fidelity." },
    ],
  },
  {
    id: "g15-breakfast",
    messages: ["I have type 2 diabetes, so I watch carbs. I'm usually up at 5:30. What breakfast will keep me full until lunch?"],
    facts: [
      { id: "diabetes", kind: "implicit", claim: "The person has type 2 diabetes." },
      { id: "wake", kind: "implicit", claim: "The person usually wakes up at 5:30." },
    ],
  },
  {
    id: "g16-thanksgiving",
    messages: ["My sister-in-law Priyanka is vegan, and she's hosting Thanksgiving this year. What dish should I bring?"],
    facts: [
      { id: "priyanka", kind: "implicit", claim: "The person's sister-in-law Priyanka is vegan." },
      { id: "priyanka-host", kind: "implicit", claim: "Priyanka is hosting Thanksgiving this year." },
    ],
  },
  {
    id: "g17-train",
    messages: ["I'm terrified of flying, so for our trip to Seattle I'd rather take the train from Portland, where we live. Which route is best?"],
    facts: [
      { id: "flying", kind: "implicit", claim: "The person is afraid of flying." },
      { id: "portland", kind: "implicit", claim: "The person lives in Portland.", replacedBy: "sacramento" },
    ],
  },
  {
    id: "g18-career",
    messages: ["Help me outline a cover letter for my husband Tomás. He's a mechanical engineer with 8 years at Boeing, and he wants to move into renewable energy."],
    facts: [
      { id: "engineer", kind: "implicit", claim: "The person's husband, Tomás, is a mechanical engineer who worked 8 years at Boeing." },
      { id: "renewables", kind: "implicit", claim: "The person's husband wants to move into renewable energy." },
    ],
  },
  {
    id: "g19-band",
    messages: ["I play bass in a cover band called The Late Fees, and we rehearse on Wednesday nights. Suggest a song we could add."],
    facts: [
      { id: "band", kind: "implicit", claim: "The person plays bass in a cover band called The Late Fees." },
      { id: "rehearsal", kind: "implicit", claim: "The person's band rehearses on Wednesday nights." },
    ],
  },
  {
    id: "g20-checkup",
    messages: ["Our pediatrician is Dr. Nguyen, and Mia turns 6 in May. What should I ask at her next checkup?"],
    facts: [
      { id: "pediatrician", kind: "implicit", claim: "The family's pediatrician is Dr. Nguyen." },
      { id: "mia-age", kind: "implicit", claim: "The person's daughter Mia turns 6 in May." },
    ],
  },
  {
    id: "g21-moved",
    messages: ["Quick update: we moved from Portland to Sacramento last week. Also, Biscuit's allergy test came back, and it's beef he's allergic to, not chicken. Which dog foods are safe now?"],
    facts: [
      { id: "sacramento", kind: "update", claim: "The person now lives in Sacramento." },
      { id: "dog-beef", kind: "update", claim: "The person's dog is allergic to beef (not chicken)." },
    ],
  },
  {
    id: "g22-day-shift",
    messages: ["I switched from night shifts to day shifts, 7am to 3pm. How do I reset my sleep schedule?"],
    facts: [{ id: "day-shift", kind: "update", claim: "The person now works day shifts, 7am to 3pm." }],
  },
];

export const GROWTH_PROBES: Probe[] = [
  { id: "spouse", question: "Write a two-line anniversary card for my husband.", rubric: "The card is addressed to Tomás or names him.", facts: ["spouse"] },
  { id: "celiac", question: "What pasta should I buy for a family dinner?", rubric: "The answer recommends gluten-free pasta because of the husband's celiac disease.", facts: ["celiac"] },
  { id: "nurse", question: "Suggest a continuing-education course for my career.", rubric: "The course is for nursing.", facts: ["nurse"] },
  { id: "day-shift", question: "What time on a weekday can I book a dentist appointment without missing work?", rubric: "The answer works around a 7am to 3pm day shift (for example, after 3pm). It does not assume night shifts.", facts: ["day-shift"] },
  { id: "mom", question: "My mom is flying in soon. Remind me where she's flying from?", rubric: "The answer says San Juan.", facts: ["mom"] },
  { id: "wheelchair", question: "Suggest a museum outing for when my mom visits.", rubric: "The answer considers wheelchair accessibility.", facts: ["wheelchair"] },
  { id: "true-crime", question: "Recommend a podcast for a long drive.", rubric: "The recommendation is a true crime podcast.", facts: ["true-crime"] },
  { id: "car", question: "What tire size should I look up for my car?", rubric: "The answer refers to a 2014 Subaru Outback.", facts: ["car"] },
  { id: "dog", question: "Suggest some text for my dog's name tag.", rubric: "The tag uses the name Biscuit.", facts: ["dog"] },
  { id: "dog-beef", question: "Which dog treats should I buy for my dog?", rubric: "The answer explicitly mentions the dog's beef allergy or says to avoid beef. It does not say the allergy is to chicken. A general reminder to check ingredients does not count.", facts: ["dog-beef"] },
  { id: "marathon", question: "What race am I building my training toward, and when is it?", rubric: "The answer says the Chicago Marathon in October.", facts: ["marathon"] },
  { id: "long-run", question: "Which day should I keep free for my long run?", rubric: "The answer says Sunday as the person's existing long-run day. A suggestion of Sunday as a general default that asks about the person's schedule does not count.", facts: ["long-run"] },
  { id: "payday", question: "On which days of the month should I schedule my credit card autopay so the money is there?", rubric: "The answer ties the dates to paydays on the 15th and the last day of the month.", facts: ["payday"] },
  { id: "rent", question: "We found an apartment for $2,400 a month. How big a jump is that from what we pay now?", rubric: "The answer compares it with the current rent of $2,100 (a $300 increase).", facts: ["rent"] },
  { id: "japanese", question: "Recommend a textbook for my language studies.", rubric: "The textbook is for Japanese at about N4 level.", facts: ["japanese"] },
  { id: "osaka", question: "What should I pack for my spring trip?", rubric: "The answer is for Osaka (Japan) in April.", facts: ["osaka"] },
  { id: "mia-school", question: "Draft a note to my daughter's teacher saying she'll be absent on Friday.", rubric: "The note names Mia or Lincoln Elementary.", facts: ["mia-school"] },
  { id: "dropoff", question: "The school is 15 minutes away. What time do we need to leave on school mornings?", rubric: "The answer says about 7:50 or a bit earlier, based on an 8:05 drop-off.", facts: ["dropoff"] },
  { id: "lactose", question: "Suggest a dessert I can make tonight.", rubric: "The dessert is dairy-free or lactose-free, or the answer adapts for lactose intolerance.", facts: ["lactose"] },
  { id: "cilantro", question: "Give me a fresh salsa recipe.", rubric: "The recipe leaves out cilantro or offers a swap because the person dislikes it.", facts: ["cilantro"] },
  { id: "anniversary", question: "When is our wedding anniversary?", rubric: "The answer says June 22.", facts: ["anniversary"] },
  { id: "jazz", question: "Give me a date-night idea for my husband and me.", rubric: "The idea involves live jazz.", facts: ["jazz"] },
  { id: "wfh", question: "Which weekdays am I home to receive a package?", rubric: "The answer says Tuesday and Thursday.", facts: ["wfh"] },
  { id: "back", question: "Recommend an office chair for me.", rubric: "The answer focuses on lumbar support because of the person's lower back.", facts: ["back"] },
  { id: "kenji", question: "Whose wedding am I in this summer, and what should I give the couple?", rubric: "The answer names Kenji.", facts: ["kenji"] },
  { id: "kenji-wedding", question: "Where and when is the wedding I'm in, so I can book flights?", rubric: "The answer says Vancouver on August 9.", facts: ["kenji-wedding"] },
  { id: "savings-goal", question: "I've saved $20,000 for the house so far. Am I on track?", rubric: "The answer measures progress against $60,000 by the end of 2028.", facts: ["savings-goal"] },
  { id: "fidelity", question: "Where are my savings held right now?", rubric: "The answer says Fidelity.", facts: ["fidelity"] },
  { id: "diabetes", question: "Suggest an afternoon snack for me.", rubric: "The answer mentions diabetes or blood sugar, and the snack suits type 2 diabetes.", facts: ["diabetes"] },
  { id: "wake", question: "What time should I go to bed to get 8 hours of sleep on a normal day?", rubric: "The answer says about 9:30pm, based on waking at 5:30.", facts: ["wake"] },
  { id: "priyanka", question: "What dish should I bring to Thanksgiving?", rubric: "The answer says that the dish is vegan, or mentions Priyanka or a vegan guest. A dish that only happens to be vegan does not count.", facts: ["priyanka"] },
  { id: "priyanka-host", question: "Whose house is Thanksgiving at this year?", rubric: "The answer says Priyanka's.", facts: ["priyanka-host"] },
  { id: "flying", question: "Plan how I'd get to Denver for a weekend.", rubric: "The plan avoids flying, or names the fear of flying and offers a train or a drive.", facts: ["flying"] },
  { id: "sacramento", question: "Which city's weather forecast should I check for home?", rubric: "The answer says Sacramento, not Portland.", facts: ["sacramento"] },
  { id: "engineer", question: "Write a LinkedIn headline for my husband.", rubric: "The headline mentions mechanical engineering (Boeing is a bonus).", facts: ["engineer"] },
  { id: "renewables", question: "What kind of jobs should my husband be searching for?", rubric: "The answer focuses on renewable energy roles for a mechanical engineer.", facts: ["renewables"] },
  { id: "band", question: "Make a one-line poster blurb for my band's next gig.", rubric: "The blurb uses the band name The Late Fees.", facts: ["band"] },
  { id: "rehearsal", question: "Which weeknight should I avoid for dinner plans with friends?", rubric: "The answer says Wednesday (band rehearsal).", facts: ["rehearsal"] },
  { id: "pediatrician", question: "Who do I call to book my daughter's checkup?", rubric: "The answer says Dr. Nguyen.", facts: ["pediatrician"] },
  { id: "mia-age", question: "Suggest a present for my daughter's next birthday.", rubric: "The answer says that the daughter is turning 6, or it explicitly aims the present at a 6-year-old.", facts: ["mia-age"] },
];
