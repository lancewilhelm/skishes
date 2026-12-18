import { expect, test } from "bun:test";
import { spellOut } from "../src/spell-out.ts";

test.each([
  ["Your flight leaves at 3:45 PM on March 14th.", "Your flight leaves at three forty-five PM on March fourteenth."],
  ["Be there at 7:05, or 9:00 a.m. at the latest.", "Be there at seven oh five, or nine AM at the latest."],
  ["Lunch is at 12:00.", "Lunch is at twelve o'clock."],
  ["Doors open at 6pm.", "Doors open at six PM."],
  ["The total came to $248.50.", "The total came to two hundred forty-eight dollars and fifty cents."],
  ["It costs $1, not $1,200, and tax is $0.99.", "It costs one dollar, not one thousand two hundred dollars, and tax is ninety-nine cents."],
  ["They raised $2.5 million and then €3M.", "They raised two point five million dollars and then three million euros."],
  ["It's 72°F with a 30% chance of rain.", "It's seventy-two degrees Fahrenheit with a thirty percent chance of rain."],
  ["It was -5 last night, and 10-15 today.", "It was minus five last night, and ten to fifteen today."],
  ["Your code is 4471, or 007.", "Your code is four four seven one, or zero zero seven."],
  ["Call 555-0132.", "Call five five five, zero one three two."],
  ["In 2026, 1,500 people came, up from 1905.", "In twenty twenty-six, one thousand five hundred people came, up from nineteen oh five."],
  ["On Dec. 3, 2026 it was the 21st time.", "On December third, twenty twenty-six it was the twenty-first time."],
  ["Version 2.10 supports 3D and 4K.", "Version two point one zero supports three D and four K."],
  ["It holds 12,345,678 rows, or 5000 pages.", "It holds twelve million three hundred forty-five thousand six hundred seventy-eight rows, or five thousand pages."],
  ["Salt & pepper, 2 + 2 = 4.", "Salt and pepper, two plus two equals four."],
  ["(That part is optional.) You can skip it.", "That part is optional. You can skip it."],
  ["The second step (which is optional) takes a while (an hour).", "The second step, which is optional, takes a while, an hour."],
  ["Nothing to change here, okay?", "Nothing to change here, okay?"],
])("spells out %p", (text, spoken) => {
  expect(spellOut(text)).toBe(spoken);
});
