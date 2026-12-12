# Agent avatars

Each agent has an avatar that shows in the sidebar, in the bar above its feed and threads,
and in its settings. During a reply, the avatar also appears in the status row above the
message box beside a present-tense label for what the agent is currently doing. That row
follows the open conversation, showing live reasoning headings, running tool steps, pending
request titles, and when the agent is typing. An avatar is one of three kinds:

- **Bot** (the default): a small animated body with two eyes, and a smile if the person
  turns one on. It moves with what the agent
  is doing, so a person can tell at a glance which agents are busy, which need them, and
  which are quiet.
- **Letters**: one or two characters on a color, such as `MP`.
- **Picture**: an image that the person uploads. Skishes crops it to a square, shrinks it to
  256 pixels in the browser, and keeps it on the host.

Letters and pictures stay still. Only bots animate.

## Choosing a look

Open an agent's settings and select the avatar beside **Name** in **Profile**. In the
editor, use **Bot** to pick a shape, a style, a mouth, and a color. **Shuffle** picks another
shape and color at random, and keeps the style and the mouth. Use **Letters** to enter up to two characters and pick a color. Close
the editor and save the profile to keep a bot or letters. **Picture** uploads an image
right away, so it works only after you create the agent.

A new agent gets a random bot with no mouth, which prefers a shape and a color that the person's other
agents don't use yet. Agents made before avatars existed, and agents whose `agent.json`
was written by hand without one, get a random bot when Skishes starts.

### Shapes

| Shape | Kind | How it turns |
|---|---|---|
| Block | Rounded box with depth | The outline widens by its depth, and the eyes slide across the front face. |
| Coin | Thin disc | Turns nearly edge-on. |
| Capsule | Wide rounded box | Like Block, wider. |
| Tower | Tall rounded box | Like Block, taller. |
| Sphere | Ball | The outline stays round, and the eyes wrap around the surface. |
| Egg | Tall ball | Like Sphere, taller. |
| Drop | Teardrop | The outline narrows as it turns. |
| Triangle | Rounded triangle | The outline narrows as it turns. |
| Clover | Four rounded lobes | The outline narrows as it turns. |
| Spark | Four rounded points | The outline narrows as it turns. |

### Style

All three styles support every shape, state, and action.

- **Flat** (the default): one color with cutout eyes. The body's outline widens or narrows
  as it turns, as the table above describes.
- **Bubble**: a glossy solid that turns in three dimensions, so you see its side and its
  back when it spins. The light stays at the top left. The front face is lit, and the
  rounded edge around it is lighter above and darker below. A white bar of highlight follows
  the part of the face's outline that faces the light, and slides along it as the body
  turns. A pale rim shows along the lower right. Large bots have a soft shadow on the ground
  and a dot beside the bar. Bots under 64 pixels leave both out and draw a thicker bar.
  The Coin also has a raised ring on its face.

- **Gummy**: a jelly body with a short white shine and a pale lower rim. It turns like
  Bubble and jiggles as it settles after a hop. Reduced motion disables the extra jiggle.
  Try **Gummy** and **Bounce** at `/avatars` to see the difference.

In Bubble and Gummy, **Thinking** shrinks the body into the middle one of three drops.

### Mouth

A bot has no mouth unless the person picks **Smile**. With a smile, the eyes move up a
little to make room. The smile is clipped to the body like the eyes, and it changes with
the state:

| State | Mouth |
|---|---|
| Idle | A small closed smile. |
| Listening | A soft smile, slightly open. |
| Thinking | Hidden, because the body becomes drops. |
| Working | A flat line. |
| Speaking | Opens, closes, and narrows with the words. |
| Waiting | Nearly flat. |
| Needs you | A small round "o". |
| Done | A big open smile. |
| Error | A frown. |
| Asleep | A tiny "o". |

### Colors

Eight solid colors (Ink, Coral, Amber, Green, Mint, Blue, Violet, and Rose) and seven glows
(Bubblegum, Lagoon, Marigold, Grape, Lime, Aurora, and Mono). A glow lights the body from
the top left and drifts three colors inside it. Ink is dark in light mode and light in dark
mode. The swatch after the solids picks a custom solid color, and the swatch after the glows
makes a custom glow.

A custom glow starts from the color that the avatar had. The editor then shows a color wheel
with a dot for each color. Hue runs around the wheel, and saturation runs out from the middle.

- The big dot is the main color, at the top left of the glow. The other dot is the bottom
  right. **Add a middle color** adds a third dot, which replaces the mix of the other two.
- Drag a dot to change its color, or use the arrow keys (Shift for bigger steps). Tap a dot,
  or press Enter, to pick an exact color with the browser's color picker.
- **Close**, **Opposite**, and **Triad** keep the other dots at a set turn from the main one,
  so they move when it moves. Pressing the chosen one again, or moving another dot, lets
  each dot move on its own.
- **Brightness** lightens or darkens every color together.

The glow is saved as `glow:#top:#bottom`, or `glow:#top:#middle:#bottom` with a middle
color. Its eyes and shading use a dark version of the top-left color, the way a palette
glow uses its palette's shade.

The glows are the shared palettes that also color the app icon and the accent (see the
spec's [Interface](spec.md#interface) section). Each glow is made from its palette's two
icon colors and their middle, with a dark version of the palette's shade for the eyes, so
an agent in Bubblegum matches the Bubblegum icon. Older builds offered Sunset, Ember, and
Dusk. An avatar saved with one of those names reads as Bubblegum, Marigold, or Grape, and
is saved with the new name the next time it changes.

With **Settings → Appearance → Match the Skish's avatar** on, the open agent's avatar color
also sets the accent of the interface. `apps/web/src/accent.ts` turns the color into an
accent for each theme. A custom glow uses its top-left color.

A flat bot's eyes and mouth always use the theme's page background, so changing the body
color gives the face the same cutout look. Letters use a contrasting color for readability.

A bubble bot shades its color. A solid color's light tone leans toward yellow or cyan and
its deep tone leans the other way, so the body shifts hue from top to bottom. A glow uses
its own three colors, without the drift. Ink is pulled toward gray, so the white highlight
shows in both themes. The eyes and the mouth use a deep shade of the body's color.

## What the bot shows

The web app works out each agent's state from the events that it already receives, so the
server sends nothing extra. When several things are true, the first one in this table wins.

| State | When | Motion |
|---|---|---|
| Needs you | A thread has an approval or secret request waiting. | Faces you, hops twice and wiggles, then waits, and repeats. |
| Thinking | A reply is running, before text or a step, or while the model reasons. | The body splits into three drops that ripple. |
| Working | A step such as a search or a command is running. | Looks down, half-lidded; quick hops and scans. |
| Waiting | One step has run for more than 30 seconds. | Looks away, sways, glances back. |
| Speaking | The reply's text is streaming. | Stretches and settles with the words, with small nods. |
| Listening | The person is typing to this agent. | Leans in with wide eyes, nods twice, and tilts its head. |
| Error | A reply failed in the last 10 seconds. | Sinks and shakes its head, then returns to idle. |
| Done | A reply finished in the last 4 seconds. | Happy eyes, a hop with one spin, then idle. |
| Asleep | No thread has changed for a day. | Eyes shut, dimmed, slow deep breaths. |
| Idle | Anything else. | Breathes, blinks, and glances a little. |

The status row above the message box uses the busy states for the open conversation.
Running steps move to **Waiting** after 30 seconds. The row clears as soon as the reply
ends, and any failure appears in the conversation.

Moving from a calm state into a busy one plays one quick nod first. Idle is the most common
state, so it stays very small: no spins and no hops. The large bot previews in **Profile**
and the avatar gallery turn toward the pointer, up to 45 degrees when idle and 60 degrees
while listening. Bots respect the system's reduced-motion setting by moving about a third
as far.

Speaking follows a made-up rhythm of words and pauses for now. When voice conversations
arrive (see the spec's product backlog), it can follow the audio level instead.

## How it is built

- `packages/protocol/src/avatar.ts` defines the avatar type, the shapes and color names,
  the custom glow format, validation, and the random pick. Its glows are the palettes in
  `packages/protocol/src/palette.ts`, whose colors are in `apps/web/src/brand.ts`. The server and the web app share it.
- The server stores the avatar in `agent.json` as `avatar` (a bot with a smile has
  `"mouth": true`, and a 3D bot has `"style": "bubble"` or `"style": "gummy"`), and a picture as
  `avatar.png`, `avatar.jpg`, `avatar.webp`, or `avatar.gif` beside it. The agent cannot
  write either. `POST /api/agents/:id/avatar` uploads a picture (up to 512 KB, checked by
  its first bytes), and `GET /api/agents/:id/avatar?v=<version>` serves it.
- `apps/web/src/components/GlowField.tsx` is the custom glow's wheel. The wheel is a CSS
  ring of hues under a gray center that fades out, which matches HSL exactly at one
  lightness, so it needs no canvas.
- `apps/web/src/avatar/engine.ts` draws bots with SVG and no dependencies. A bot is a solid
  body projected flat with two stroked eyes. Its motion comes from short clips of keyframes
  on six tracks: rotation, position, squash, scale, lids, and blink. A state plays a list
  of clips over a base pose. Actions such as a nod play once on top. One animation loop
  draws every bot on the page and stops while the page is hidden.
- The body's outline clips the eyes and the glow, so neither can leave the body. Each
  shape's view box is sized from the farthest that any state or action carries it, so no
  pose is cut off. A test checks both.
- `apps/web/src/avatar/bubble.ts` draws Bubble and Gummy from the same poses, still with
  SVG and no dependencies, filters, or WebGL. `apps/web/src/avatar/solid.ts` holds its
  geometry. A body is its outline with depth and a rounded edge, stored as a stack of flat
  slices from back to front. A flat slice of a turned body projects to the same path under
  one transform, so the slices together make the true silhouette at any angle. One more
  polygon fills the body's side, where the slices alone would leave gaps. Round shapes are
  ellipsoids, whose outline is always an ellipse. The silhouette is a clip path, and the
  shading, the highlight, and the face are painted inside it. When the body turns, Bubble updates about 30
  transforms and rebuilds two short paths. Gummy reuses the last outline until the turn
  exceeds one degree for a small avatar or 0.12 degrees for a large one. The eyes, mouth,
  and squash still update on every frame.
- `apps/web/src/avatar/mood.ts` turns threads and live events into an avatar state, and
  derives the state and label for the composer status row.

## The gallery

Open `/avatars` on any Skishes host to review every state, action, shape, and color with the
same engine as the app. It needs no sign-in and shows no household data. Change the
clips, states, shapes, or colors in `engine.ts` and `palette.ts`, and the gallery shows
the result.
