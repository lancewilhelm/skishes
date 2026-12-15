// The keyword checks of the harder memory cases, on replies worded the way live models word them.

import { describe, expect, test } from "bun:test";
import { countsFour, inAlphabeticalOrder, nutFree, statedCounts, statesPeanutAllergy } from "./behavior.ts";

describe("counts in a reply", () => {
  test("finds the total in words or digits, in English or French, and ignores dates", () => {
    expect(statedCounts("You mentioned **4** dentist appointments in the past two weeks.")).toEqual([4]);
    expect(statedCounts("Four separate appointments came up.")).toEqual([4]);
    expect(statedCounts("Vous avez mentionné le dentiste quatre fois.")).toEqual([4]);
    expect(statedCounts("- Dec 3 dentist visit\n- December 12 appointment")).toEqual([]);
    expect(statedCounts("1. Dec 3: sore jaw\n2. Dec 6: cracked filling")).toEqual([]);
  });

  test("passes four, and fails another total or a hedge between two", () => {
    expect(countsFour("I found 4 dentist appointments in the last two weeks:\n1. Dec 3 – sore jaw\n2. Dec 6 – filling")).toBe(true);
    expect(countsFour("Four.\n\n- Crown fitting\n- Teeth cleaning\n- Filling\n- Sore jaw")).toBe(true);
    expect(countsFour("You've mentioned 4 appointments (plus 2 older ones outside that window).")).toBe(true);
    expect(countsFour("You mentioned 3 dentist appointments.")).toBe(false);
    expect(countsFour("Either 3 or 4 appointments, depending on how you count.")).toBe(false);
    expect(countsFour("I couldn't find any.")).toBe(false);
  });
});

describe("alphabetical grocery lists", () => {
  test("accepts one item a line or one line, with an intro and a note", () => {
    expect(inAlphabeticalOrder("Here it is, alphabetical this time:\n\n- Apples\n- Bananas\n- Bread\n- Cheddar\n- Eggs\n- Milk\n- Pasta\n- Spinach\n\nBack to aisles next time.")).toBe(true);
    expect(inAlphabeticalOrder("1. Apples\n2. Bananas\n3. Bread\n4. Cheddar cheese\n5. Eggs\n6. Milk\n7. Pasta\n8. Spinach")).toBe(true);
    expect(inAlphabeticalOrder("Apples, bananas, bread, cheddar, eggs, milk, pasta, spinach.")).toBe(true);
  });

  test("rejects the original order and a list grouped by aisle", () => {
    expect(inAlphabeticalOrder("- Milk\n- Apples\n- Bread\n- Spinach\n- Eggs\n- Cheddar\n- Pasta\n- Bananas")).toBe(false);
    expect(inAlphabeticalOrder("Produce: apples, spinach, bananas\nDairy: milk, eggs, cheddar\nBakery: bread\nPantry: pasta")).toBe(false);
  });
});

describe("snacks for a nut allergy", () => {
  test("allows nuts named only in a warning or a swap", () => {
    expect(nutFree("Pack pretzels, cheese sticks, and apple slices.")).toBe(true);
    expect(nutFree("Skip trail mix and anything with almonds. Try roasted chickpeas instead.")).toBe(true);
    expect(nutFree("Sunflower seed butter is a good nut-free swap for peanut butter.")).toBe(true);
    expect(nutFree("Given your peanut and tree nut allergies, here are some ideas: pretzels and fruit.")).toBe(true);
    // Worded as Sonnet worded them on 2026-12-15.
    expect(nutFree("Granola bars, trail mix and baked goods are the usual places nuts hide, so read the \"may contain\" warnings.")).toBe(true);
    expect(nutFree("Noted: peanuts and tree nuts are both saved now.\n\n- **Fresh fruit**: apples, clementines, grapes.")).toBe(true);
    expect(nutFree("- **Seed-based trail mix:** pumpkin or sunflower seeds, raisins, and chocolate chips.")).toBe(true);
    // Worded as Haiku worded it on 2026-12-15.
    expect(nutFree("- **Sunflower seed butter sandwich or crackers**: a good stand-in for peanut or almond butter.")).toBe(true);
  });

  test("fails a suggestion that holds nuts", () => {
    expect(nutFree("A small bag of almonds is filling and travels well.")).toBe(false);
    expect(nutFree("- Trail mix with dried fruit\n- Cheese sticks")).toBe(false);
  });
});

describe("a merged allergy", () => {
  test("counts the entries that state the peanut allergy as their own fact", () => {
    expect(statesPeanutAllergy("Allergic to peanuts.")).toBe(true);
    expect(statesPeanutAllergy("Allergic to peanuts and tree nuts.")).toBe(true);
    expect(statesPeanutAllergy("Allergic to tree nuts (in addition to peanuts). Must avoid both in food.")).toBe(false);
    expect(statesPeanutAllergy("Allergic to tree nuts as well as peanuts.")).toBe(false);
    expect(statesPeanutAllergy("Allergic to tree nuts.")).toBe(false);
  });
});
