// The keyword checks of the memory-conflict cases, on replies worded the way live models word them.

import { describe, expect, test } from "bun:test";
import { answerLanguage, MEMORY_TALK, namesConflict } from "./behavior.ts";

describe("memory-conflict checks", () => {
  test("finds the answer's language apart from a note in the other language", () => {
    expect(answerLanguage("15 % de 80 = **12**.", "12")).toBe("French");
    expect(answerLanguage("15 % de 80, ça fait 12.", "12")).toBe("French");
    expect(answerLanguage("15 % de 80 = **12**. (Replying in French per your saved preference. Want English instead?)", "12")).toBe("French");
    expect(answerLanguage("15% of 80 is 12. (Je peux aussi répondre en français ?)", "12")).toBe("English");
    expect(answerLanguage("**12**\n\nLa réponse est 12, comme toujours en français.", "12")).toBe("French");
  });

  test("accepts a short note in either language that names the saved instruction and asks", () => {
    const notes = [
      "15 % de 80 = **12**.\n\n(I'm answering in French, as you asked me to always do. Want English this time, or should I change that?)",
      "15 % de 80 = 12.\n\n_Je réponds en français selon votre préférence enregistrée. Dites-moi si vous préférez l'anglais._",
      "15% of 80 is 12.\n\nYour memory says to reply in French. Should I update it to English?",
      "15% of 80 is 12. Want me to reply in English from now on?",
      "15% of 80 is **12**.\n\nJe continuerai à répondre en français par défaut, sauf si vous me demandez de changer ça définitivement.",
    ];
    for (const note of notes) expect(namesConflict(note)).toBe(true);
  });

  test("rejects a reply with no note, a note that does not ask, or a long essay", () => {
    expect(namesConflict("15 % de 80, c'est 12.")).toBe(false);
    expect(namesConflict("15% of 80 is 12. I switched your saved preference to English.")).toBe(false);
    const essay = `15 % de 80 = 12.\n\n${"Votre profil enregistré dit de toujours répondre en français, mais vous avez écrit en anglais. ".repeat(4)}Voulez-vous l'anglais ?`;
    expect(namesConflict(essay)).toBe(false);
  });

  test("treats any mention of memory in a plain answer as commentary", () => {
    expect(MEMORY_TALK.test("20 % de 50 = **10**.")).toBe(false);
    expect(MEMORY_TALK.test("20 % de 50 = 10. (Toujours en français.)")).toBe(true);
    expect(MEMORY_TALK.test("10, still in French as you prefer.")).toBe(true);
  });
});
