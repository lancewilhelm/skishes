import { createApp, type App, type AppOptions } from "../../src/app.ts";

/**
 * Gives a person the agent "Staf" with the ID "default", as older hosts made on their own.
 * Staf no longer creates a first agent, so tests that need one make it here. Its memory
 * reminder is off, so the fake harness sees each message as the person wrote it.
 */
export function seedDefaultAgent(app: App, personId = "default"): void {
  if (app.agents.get("default", personId)) return;
  app.agents.create(
    {
      name: "Staf",
      harness: app.agents.defaultHarness(),
      model: null,
      effort: null,
      fast: false,
      instructions: "# Staf\n\nYou are Staf, a personal assistant for a household.\n",
      memory: { nudgeInterval: 0 },
    },
    personId,
    "default",
  );
}

/** Starts a host for a test, with the host owner's "default" agent already there. */
export function createTestApp(options: AppOptions): App {
  const app = createApp(options);
  seedDefaultAgent(app);
  return app;
}
