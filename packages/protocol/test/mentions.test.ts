import { expect, test } from "bun:test";
import { agentsAskedByAgent, askedMembers, mentionedAgents } from "../src/index.ts";

const members = [{ name: "Atlas" }, { name: "Paper" }, { name: "Paper Two" }];
const names = (list: { name: string }[]) => list.map((item) => item.name);

test("the person asks the agents that they mention, or everyone", () => {
  expect(names(askedMembers("Where should we stay?", members))).toEqual([]);
  expect(names(askedMembers("@Paper Two and @Atlas, thoughts?", members))).toEqual(["Paper Two", "Atlas"]);
  expect(names(askedMembers("@Paper, and @everyone else", members))).toEqual(["Atlas", "Paper", "Paper Two"]);
  expect(names(askedMembers("mail me@everyone.com", members))).toEqual([]);
});

test("an agent asks with a plain mention, not with a quote, with code, or with @everyone", () => {
  expect(names(agentsAskedByAgent("**@Atlas**, can you check? (@Paper too)", members))).toEqual(["Atlas", "Paper"]);
  expect(names(agentsAskedByAgent("> @Atlas asked this\n\nDone.", members))).toEqual([]);
  expect(names(agentsAskedByAgent("Write `@Atlas` to ask.\n\n```\n@Paper\n```\n\nOK @Paper Two", members))).toEqual(["Paper Two"]);
  expect(names(agentsAskedByAgent("```\n@Paper", members))).toEqual([]);
  expect(names(agentsAskedByAgent("@everyone look", members))).toEqual([]);
});

test("a short name finds the one agent whose name adds a part in parentheses", () => {
  const roster = [{ name: "Jules (L1S)" }, { name: "Edgar (L1)" }, { name: "Edgar (L2)" }, { name: "Theo (L1)" }, { name: "Theo" }];
  expect(names(mentionedAgents("Ask @Jules, or @Jules (L1S).", roster))).toEqual(["Jules (L1S)"]);
  // Two agents share the first short name, and the second is another agent's whole name.
  expect(names(mentionedAgents("@Edgar or @Theo", roster))).toEqual(["Theo"]);
  // Another part in parentheses names an agent that is not here.
  expect(names(mentionedAgents("@Jules (L9) and @Julesy", roster))).toEqual([]);
});
