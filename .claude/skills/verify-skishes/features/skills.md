# Turning on skills from a chat

An agent turns a skill from the person's library on or off, for itself or for an agent that it
manages. Turning one on shows a card until the person chooses not to be asked.

## Driving it with skishes-verify

Preconditions: fake mode, `$V cli memory limits --agent default --nudge 0`, and two skills in
**Settings → Skills**, such as `socratic-tutor` and `meal-plan`, that are off for every agent.
Turn on **Manage other Skishes** in the agent's **Tools**, and pick a model under
**Settings → Defaults**.

1. In the agent's feed, send `fake mcp create_agent {"name":"Theo","instructions":"Teach."}`.
   `/api/agents` shows Theo with the provider, model, and reasoning level from Settings → Defaults.
2. Send `fake mcp skill_manage {"action":"turn_on","name":"socratic-tutor","agentId":"theo"}`. The
   card reads `Turn on socratic-tutor for Theo`, with `Approve`, `Always allow`,
   `Allow for all Skishes`, and `Reject`. Hover `What "Allow for all Skishes" allows` to read it.
3. Click `Allow for all Skishes`. Theo has the skill, and `/api/preferences` has
   `"skillPermission": "allow"`.
4. Send `fake mcp skill_manage {"action":"turn_on","name":"meal-plan"}`. It applies with no card.
5. Open `/a/default/settings`. The Skills card shows `Same as all Skishes (without asking)`. Choose
   `Ask me first`, and the next `turn_on` shows a card again.
6. **Settings → Skills** shows the choice for all Skishes under `When a Skish turns on a skill`.

API requests need the `x-skishes-client` header.
