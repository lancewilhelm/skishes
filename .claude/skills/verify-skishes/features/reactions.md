# Reactions

A person reacts to an agent's answer with standard or custom emoji, and an agent reacts to the
person's message. Reactions are chips in a line under the message.

## Sub-features

- `reactions-quick` adds a reaction from the quick row. It shows as
  `button: Remove your reaction <emoji>`, which removes it.
- `reactions-picker` searches all emoji. Enter picks the first result, and the arrow keys move
  between emoji.
- `reactions-custom` uploads a picture with a name and a meaning, and reacts with it.
- `reactions-agent` shows an agent's reaction under the person's message, as
  `image: <agent> reacted <emoji>`. A custom emoji's meaning follows after a dash.
- `reactions-inline` draws a custom emoji whose name is in the text of an answer, as
  `image: :<name>:`.
- `reactions-settings` adds several emoji, changes a meaning, and deletes an emoji.

## How to get to it (user POV)

- Hover over a finished answer or a report card, and choose **Add reaction**.
- On a touch screen, press and hold the message.
- **Settings → Emoji**, at `/settings/emoji`.

## Driving it with skishes-verify

Preconditions: a run with the browser started, the memory reminder off
(`$V cli memory limits --agent default --nudge 0`), and a thread with a finished answer.

- **React twice in a row.** Click `--role button --name "Add reaction"`, then
  `--role button --name "React ❤️"`. Without moving away first, click `Add reaction` again, then
  `--role button --name "All emoji"`. The focus is in `searchbox: Search emoji`.
- **Search.** Fill `Search emoji` with `pizza` and press Enter. The answer shows
  `button: Remove your reaction 🍕`.
- **Add a custom emoji.** Open the picker, and click `--role button --name "Add emoji"`. The driver
  cannot choose a file, so set `input[aria-label=Picture]` with `browser eval`, from a
  `DataTransfer` that holds a `File`, and dispatch a bubbling `change` event. The name comes from the
  file name. Fill `What it means`, and click `Add and react`. Check
  `curl -s "$SKISHES_BASE_URL/api/emoji"`.
- **See the agent use it.** Send `ok fake react :<name>:`. Your message shows
  `image: Skish reacted :<name>: — <meaning>`.
- **See it in an answer.** Send `Done :<name>: at 10:30:45`. The fake echoes it, and the answer shows
  the picture. Send the name in backticks, and it stays text.
  Send only `🎉` or `:<name>:`, and your message is 48 px high without a bubble. For an emoji alone on a
  line of an answer, send several lines with `$V cli ask`, because `browser fill` removes line breaks.
- **Change and delete it.** Open `/settings/emoji`. Click `Change what :<name>: means`, fill the box,
  and click `Save`. Click `Delete :<name>:`, then `Delete`. The old messages show `:<name>:` as text.
- **Touch.** Run `$V browser emulate phone`, and long-press the answer. The sheet shows the quick row.

## Gotchas

- `fake react` works only at the end of the message.
- The quick row shows the last two emoji used in this browser, so its last two buttons change.
