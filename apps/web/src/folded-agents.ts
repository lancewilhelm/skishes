// The agents whose threads are folded away in the sidebar and the phone's roster. This browser
// keeps the list, like the sidebar's width.

import { useState } from "react";
import { readStorage, writeStorage } from "./storage.ts";

const FOLDED_KEY = "skishes.foldedAgents";

/** Reads the saved list, or an empty one when it is missing or damaged. */
export function readFoldedAgents(): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(readStorage("localStorage", FOLDED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** The folded agents, and a function that folds or unfolds one and saves the change. */
export function useFoldedAgents(): [ReadonlySet<string>, (agentId: string) => void] {
  const [folded, setFolded] = useState(readFoldedAgents);
  const toggle = (agentId: string) => {
    const next = new Set(folded);
    if (!next.delete(agentId)) next.add(agentId);
    setFolded(next);
    writeStorage("localStorage", FOLDED_KEY, JSON.stringify([...next]));
  };
  return [folded, toggle];
}
