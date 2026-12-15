#!/usr/bin/env bun
// Runs this run's fake Discord and fake Slack, and drives them as the person on the other side.
// skishes-verify.sh calls it; see features/messaging.md.
//
//   fake-messaging.ts serve --discord-port <n> --slack-port <n>
//   fake-messaging.ts dm <discord|slack> <text> [--as <user>] [--reply-to <message id>] [--thread <ts>] [--file <path>, Discord only]
//   fake-messaging.ts command discord <name> [--as <user>]
//   fake-messaging.ts press <discord|slack> <approve|reject> [--as <user>]
//   fake-messaging.ts wait <discord|slack> --text <text> [--timeout <ms>]
//   fake-messaging.ts state <discord|slack>
//
// Every command except `serve` needs DISCORD_CONTROL and SLACK_CONTROL, the fakes' origins.
import { FakeDiscord } from "../../../../apps/server/test/fixtures/fake-discord.ts";
import { FakeSlack } from "../../../../apps/server/test/fixtures/fake-slack.ts";

/** The person who uses the bots. Any other ID acts as a stranger. */
const PERSON = "111";
export const DISCORD_TOKEN = "verify-discord-token";
export const SLACK_BOT_TOKEN = "xoxb-verify-bot";
export const SLACK_APP_TOKEN = "xapp-verify-app";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const positional = args.filter((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
const [command, platform, value] = positional;

/** Reads a file to send with a Discord message. Skishes counts it as outside content. */
async function attachment(path: string): Promise<{ name: string; type: string; base64: string }> {
  const file = Bun.file(path);
  return {
    name: path.split("/").at(-1)!,
    type: file.type.split(";")[0] || "application/octet-stream",
    base64: Buffer.from(await file.arrayBuffer()).toString("base64"),
  };
}

function control(name: "discord" | "slack"): string {
  const base = process.env[name === "discord" ? "DISCORD_CONTROL" : "SLACK_CONTROL"];
  if (!base) throw new Error(`Start the fakes first with 'skishes-verify.sh messaging start'.`);
  return `${base}/_control`;
}

async function call(name: "discord" | "slack", action: string, body?: unknown): Promise<any> {
  const res = await fetch(`${control(name)}/${action}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`The fake ${name} answered ${res.status}: ${await res.text()}`);
  return res.json();
}

function botText(name: "discord" | "slack", message: any): string {
  return name === "discord" ? message.content : message.text;
}

function isBot(name: "discord" | "slack", message: any): boolean {
  return name === "discord" ? Boolean(message.author?.bot) : Boolean(message.bot_id);
}

function platformOf(raw: string | undefined): "discord" | "slack" {
  if (raw !== "discord" && raw !== "slack") throw new Error("Name the platform: discord or slack.");
  return raw;
}

async function main(): Promise<void> {
  switch (command) {
    case "serve": {
      const discord = new FakeDiscord({ token: DISCORD_TOKEN, port: Number(flag("discord-port") ?? 0) });
      const slack = new FakeSlack({ botToken: SLACK_BOT_TOKEN, appToken: SLACK_APP_TOKEN, port: Number(flag("slack-port") ?? 0) });
      process.stdout.write(`discord ${discord.apiBase}\nslack ${slack.apiBase}\n`);
      return;
    }
    case "dm": {
      const name = platformOf(platform);
      if (!value) throw new Error("Give the message text.");
      const user = flag("as") ?? PERSON;
      const sent =
        name === "discord"
          ? await call(name, "dm", {
              userId: user,
              content: value,
              ...(flag("reply-to") ? { replyTo: flag("reply-to") } : {}),
              ...(flag("file") ? { attachment: await attachment(flag("file")!) } : {}),
            })
          : await call(name, "dm", { userId: user, text: value, ...(flag("thread") ? { threadTs: flag("thread") } : {}) });
      process.stdout.write(`${JSON.stringify(sent, null, 2)}\n`);
      return;
    }
    case "command": {
      if (platform !== "discord" || !value) throw new Error("Usage: command discord <name>");
      process.stdout.write(`${JSON.stringify(await call("discord", "command", { userId: flag("as") ?? PERSON, name: value }))}\n`);
      return;
    }
    case "press": {
      const name = platformOf(platform);
      if (value !== "approve" && value !== "reject") throw new Error("Press approve or reject.");
      const state = await call(name, "state");
      const cards = (state.messages as any[]).filter((m) =>
        name === "discord" ? m.components?.length > 0 : /skishes_(memory_)?approve/.test(JSON.stringify(m.blocks ?? [])),
      );
      const card = cards.at(-1);
      if (!card) throw new Error("No approval or memory card has buttons right now.");
      const user = flag("as") ?? PERSON;
      if (name === "discord") {
        // An approval card's buttons are skishes:<action>:<id>, and a memory card's are skishes:memory:<action>:<id>.
        const customId = card.components[0].components.find((b: any) => b.custom_id.split(":").at(-2) === value).custom_id;
        await call(name, "press", { userId: user, messageId: card.id, customId });
      } else {
        const button = card.blocks.find((b: any) => b.type === "actions").elements.find((e: any) => e.action_id.endsWith(`_${value}`));
        await call(name, "press", { userId: user, messageTs: card.ts, actionId: button.action_id, value: button.value });
      }
      process.stdout.write(`Pressed ${value} on: ${botText(name, card).split("\n")[0]}\n`);
      return;
    }
    case "wait": {
      const name = platformOf(platform);
      const text = flag("text");
      if (!text) throw new Error("Give --text to wait for.");
      const deadline = Date.now() + Number(flag("timeout") ?? 10_000);
      for (;;) {
        const state = await call(name, "state");
        const match = (state.messages as any[]).filter((m) => isBot(name, m)).find((m) => botText(name, m).includes(text));
        if (match) {
          process.stdout.write(`${JSON.stringify(match, null, 2)}\n`);
          return;
        }
        if (Date.now() > deadline) throw new Error(`No ${name} bot message contains "${text}".`);
        await Bun.sleep(250);
      }
    }
    case "state": {
      const name = platformOf(platform);
      process.stdout.write(`${JSON.stringify(await call(name, "state"), null, 2)}\n`);
      return;
    }
    default:
      throw new Error("Usage: fake-messaging.ts serve|dm|command|press|wait|state …");
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`fake-messaging: ${error instanceof Error ? error.message : error}\n`);
  process.exit(1);
});
