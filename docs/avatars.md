# Agent avatars

Each agent has an avatar that shows in the sidebar, in the bar above its feed and threads,
and in its settings. During a reply, the avatar also appears in the status row above the
message box beside a present-tense label for what the agent is currently doing. That row
follows the open conversation, showing live reasoning headings, running tool steps, pending
request titles, and when the agent is typing. An avatar is one of four kinds:

- **Bot** (the default): a small animated body with two eyes, and a smile if the person
  turns one on. It moves with what the agent
  is doing, so a person can tell at a glance which agents are busy, which need them, and
  which are quiet.
- **Little Skish**: a flat rounded body in one color with two small dark eyes. It shows
  what the agent is doing with a few small moves (see [Little Skishes](#little-skishes)).
- **Letters**: one or two characters, such as `MP`, as glossy bubble stickers or in the app
  font on a color.
- **Picture**: an image that the person uploads. Skishes crops it to a square, shrinks it to
  256 pixels in the browser, and keeps it on the host.

Letters and pictures stay still. Bots and Little Skishes animate, and they
[face a mouse pointer that comes close](#facing-the-pointer).

## Choosing a look

Open an agent's settings and select the avatar beside **Name** in **Profile**. In the
editor, use **Bot** to pick a shape, a style, a mouth, a color, and
[accessories](#accessories). **Shuffle** picks another
shape and color at random, and keeps the rest. Use **Little** to pick a
body shape, a face, and a color. Use **Letters** to enter up to two characters, pick a style,
and pick a color (see [Letters](#letters)). Close
the editor and save the profile to keep a bot, a Little Skish, or letters. The color carries
over when you switch between Bot, Little, and Letters. **Picture** uploads an image
right away, so it works only after you create the agent.

A new agent gets a random bot with no mouth, which prefers a shape and a color that the person's other
agents don't use yet. Agents made before avatars existed, and agents whose `agent.json`
was written by hand without one, get a random bot when Skishes starts.

### Shapes

| Shape | Kind | How it turns |
|---|---|---|
| Block | Rounded box with depth | The outline widens by its depth, and the eyes slide across the front face. |
| Disk | Smooth, flat disc | Turns nearly edge-on. |
| Capsule | Wide rounded box | Like Block, wider. |
| Tower | Tall rounded box | Like Block, taller. |
| Sphere | Ball | The outline stays round, and the eyes wrap around the surface. |
| Egg | Tall ball | Like Sphere, taller. |
| Drop | Teardrop with a spherical base | The base stays round as the eyes turn around it. |
| Triangle | Rounded triangle | The outline narrows as it turns. |
| Clover | Four rounded lobes | The outline narrows as it turns. |
| Spark | Four rounded points | The outline narrows as it turns. |

### Style

Both styles use the same 3D shapes. A bot turns to show its sides and back, then jiggles
as it settles after a hop. Reduced motion disables the extra jiggle. Try **Spin** and
**Bounce** at `/avatars` to compare the two styles.

- **Flat** (the default) draws the silhouette in one color with cutout eyes and an optional
  mouth. There is no shading, highlight, rim, or shadow. A glow uses its middle color.
  Switching back to Gummy restores the full glow.
- **Gummy** adds a short white shine and a pale lower rim. Large bots also have a soft
  ground shadow and a dot beside the shine.

Older profiles that used Bubble now show Gummy with the same shape, color, and mouth.
In both styles, **Thinking** shrinks the body into the middle one of three drops.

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

### Accessories

A bot can wear one piece in each of four places, so a top hat, a monocle, a mustache, and a bow
tie go together.

| Place | Pieces |
|---|---|
| Head | Top hat, Party hat, Beanie, Crown, Sprout, Antenna, Headphones |
| Eyes | Monocle, Glasses |
| Face | Mustache |
| Neck | Bow tie, Scarf |

In the editor, each place has its own row, which scrolls sideways when its pieces don't fit. Each
tile shows the bot with that piece on. Select a tile to put the piece on, and select it again, or
**None**, to take it off. **Color** beside a row opens the colors of the worn piece: the solid
colors, or any other color. **Take everything off** clears all four places.

The style is **Cutout**: pieces are made of the avatar's own color, with a gap around them that shows
the color behind the avatar. Without a color of its own, a piece on the head or the neck matches the
body, and eyewear and a mustache are cut out of the body like the eyes. A glow shows its middle color.

Pieces are solid, so they turn with the body and go behind it when the bot turns around. A hat lifts a
little after a hop, and a sprout or an antenna sways after a turn. Reduced motion turns both off.
While the bot is thinking, the piece on its head rides on the middle drop. Headphones and the other
pieces fade out with the face. A mustache takes the place of the smile.

A hat reaches a little above the avatar's box, so the body keeps its size. A container that shows
avatars must leave a few pixels above them.

A bot with accessories is saved like this. A piece without a `color` matches the body or is cut out,
and `wear` is left out when the bot wears nothing:

```json
{ "kind": "bot", "shape": "block", "color": "coral",
  "wear": { "head": { "item": "top-hat" }, "neck": { "item": "bow-tie", "color": "ink" } } }
```

An agent can set the same field with `update_my_profile`, and `get_my_profile` lists the pieces.

### Colors

Eight solid colors (Ink, Coral, Amber, Green, Mint, Blue, Violet, and Rose) and seven glows
(Bubblegum, Lagoon, Marigold, Grape, Lime, Aurora, and Mono). A glow stores three colors. Ink is dark in light mode and light in dark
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

The open agent's avatar color also sets the accent of the interface, unless the person turns
off **Settings → Appearance → Match the Skish's avatar**. `apps/web/src/accent.ts` turns the color into an
accent for each theme. A custom glow uses its top-left color. The New Skish window and its
avatar editor always take their accent from the avatar that the person is making, whether
the switch is on or off.

A flat bot's eyes and mouth always use the color behind the avatar, so changing the body
color gives the face the same cutout look. That is the page background, unless a surface such as the
sidebar sets `--avatar-cut` in `styles.css`. Letters use a contrasting color for readability.

A Gummy bot shades its color. A solid color's light tone leans toward yellow or cyan and
its deep tone leans the other way, so the body shifts hue from top to bottom. A glow uses
its own three colors. Ink is pulled toward gray, so the white highlight
shows in both themes. The eyes and the mouth use a deep shade of the body's color.

## Little Skishes

A Little Skish is a simple, cute, flat avatar: one avatar color, no shading, and two small
dark eyes close together in the middle. It uses the same colors as bots. A glow uses its
middle color, as a flat bot does.

| Choice | Options | Default |
|---|---|---|
| Body shape | Squircle (a rounded square), Circle, Puddle, Pill, and Mochi | Squircle |
| Face | Pills (two vertical pill eyes), Dots, Wide set, Smile, and Cheeks | Pills |

The eyes are white on a dark body, near-black on a middle tone, and a soft black on a light
body, so they stay readable on every color. Ink's eyes use the page background, so they flip
with the theme like Ink does. Cheeks are always pink.

### What a Little Skish shows

Every avatar state maps to one of six looks. Each look moves one small part with CSS.

| Look | States | Motion |
|---|---|---|
| Idle | Idle, Listening, Got it, Error | Blinks every few seconds. |
| Thinking | Thinking | The eyes look up and to one side, then the other. |
| Working | Working, Speaking, Waiting | Short, focused eyes that scan from side to side. |
| Your turn | Your turn, Needs you | Tilts its head with tall eyes and wobbles now and then. |
| Happy | Done, and the gestures (Pass it on, Received, Filed away, On the clock) | Closed happy eyes and a little hop. |
| Sleeping | Asleep | Closed eyes and slow, deep breaths. |

Each avatar starts its animations at a different point, which comes from the agent's ID, so a
sidebar full of them doesn't blink in step. Reduced motion turns the animations off and keeps
each look's pose, such as the tilt for **Your turn**. The small choices in the editor stay
still.

**Planned**: accessories for Little Skishes (a sprout, a beret, an antenna, and a tuft) that appear at 37 pixels
and up. Bots already have [their own](#accessories). The approved mockup has them, and they wait until the base style has been used for a
while.

A Little Skish is saved like this. `shape` and `face` are left out at their defaults:

```json
{ "kind": "little", "color": "mint", "shape": "mochi", "face": "cheeks" }
```

An agent can set the same fields with `update_my_profile`, and `get_my_profile` lists the
shapes and faces.

## Letters

Letters have two styles:

- **Bubble** (the default for new letters): glossy sticker capitals in the style of the Skishes
  S. The artist drew every capital and digit for Skishes, and each letter is traced from that
  sheet, so only the colors change. Bubble letters are capitals only: lowercase letters become
  capitals. A character with no bubble letter, such as an accented letter or an emoji, keeps
  the app font with the same border, shadow, and rim.
- **Plain**: the app font on a color tile, as before. Letters saved before Bubble existed
  stay Plain.

Both styles use the same colors as bots, including a custom solid color and a custom glow.
With two bubble letters, **Second letter's own color** gives the second letter its own color
picker.

**Finish** (Bubble only):

| Control | What it does | Default |
|---|---|---|
| Shine | The artist's white gloss shapes. | On |
| Shadow | A soft shadow under the sticker, down and to the right. | On |
| Border | The white sticker border's width. | 6.5 |
| Rim | How strongly a darker tone shows inside each edge. | 60% |
| Color direction | Where the color runs, as a gradient angle. 180° is top to bottom. | 150° |

**Arrange**:

- **Spacing** moves two letters apart or together. Below zero they overlap.
- **Rotate** turns the whole group.
- **On top** picks which letter covers the other where they overlap.
- **Overlap** (Bubble only): **Two stickers** stacks two separate stickers, and **One
  sticker** joins both letters into one sticker with one border.
- **Each letter** sets one letter's **Size**, **Tilt**, and **Raise**.
- Presets (Side by side, Overlap, One sticker, Bounce, Tilted, and Big and small) set the
  arrangement in one step, and **Reset arrangement** clears it.

The group always fits its square, so turning or overlapping never cuts off a letter, and a
bigger letter makes the group smaller. Below 36 pixels, the gloss and the rim's fine bands
are left out, because they would be smaller than a pixel.

A letters avatar is saved like this. Every field after `color` is optional and left out at its
default, so equal avatars compare equal:

```json
{
  "kind": "letters", "text": "SK", "color": "bubblegum", "style": "bubble",
  "color2": "glow:#00b4ff:#00e8cc",
  "finish": { "shine": false, "shadow": false, "border": 4, "rim": 30, "angle": 90 },
  "layout": { "spacing": -14, "rotate": -12, "firstOnTop": true, "oneSticker": true,
              "letters": [{ "size": 118, "tilt": -4, "raise": 6 }, { "tilt": 8 }] }
}
```

Numbers outside their range are clamped (`LETTERS_LIMITS` in `packages/protocol/src/avatar.ts`).
Lengths use units where the cap height is 100. An agent can set the same fields with
`update_my_profile`, and `get_my_profile` lists the ranges.

## What the bot shows

The sidebar and header play these gestures once when a live event arrives. Opening an
old conversation does not replay them. A pending request takes priority. After the
gesture, the bot shows its current activity.

- **Pass it on**. When a message reaches another Skish, the sender leans toward the
  recipient. The recipient turns back and nods (**Received**).
- **Filed away**. The bot looks up, closes its eyes and nods after a change to saved
  memory. A proposal alone does not count.
- **On the clock**. The bot stretches and looks both ways when a scheduled task starts,
  even if the task finishes quietly.

When several states apply, the first one in this table wins.

| State | When | Motion |
|---|---|---|
| Your turn | A question is waiting for an answer. | Holds a head tilt with wide eyes. |
| Needs you | A thread has an approval or secret request waiting. | Faces you, hops twice and wiggles, then waits, and repeats. |
| Thinking | A reply is running, before text or a step, or while the model reasons. | The body splits into three drops that ripple. |
| Working | A step such as a search or a command is running. | Scans from side to side with small nods and open eyes. |
| Waiting | One step has run for more than 30 seconds. | Tilts its head briefly, then faces forward again with open eyes. |
| Speaking | The reply's text is streaming. | Stretches and settles with the words, with small nods. |
| Listening | The person is typing to this agent. | Leans in with wide eyes, nods twice, and tilts its head. |
| Error | A reply failed in the last 10 seconds. | Sinks and shakes its head, then returns to idle. |
| Done | A reply finished in the last 4 seconds. | Happy eyes, a hop with one spin, then idle. |
| Asleep | No thread has changed for a day, and **Sleep when unused** is on. | Thick curved eyelids, dimmed, slow deep breaths. |
| Idle | Anything else. | Breathes, blinks, and glances a little. |

The status row above the message box uses the busy states for the open conversation.
Running steps move to **Waiting** after 30 seconds. The row clears as soon as the reply
ends, and any failure appears in the conversation.

**Asleep** is only a look. The host has no sleep state, and an asleep Skish answers as fast
as an idle one. **Settings → Appearance → Avatars → Sleep when unused** turns it off for the
person, and then a quiet Skish stays **Idle**. It is on by default and syncs like the other
appearance choices.

Moving from a calm state into a busy one plays one quick nod first. Idle is the most common
state, so it stays very small: no spins and no hops. Bots respect the system's reduced-motion
setting by moving about a third as far.

### Facing the pointer

A bot or a Little Skish turns its face toward a mouse pointer that is within 48 pixels of its
edge. The body stays in its place, and the state does not change, so an idle avatar keeps
breathing and blinking. A bot turns up to 52 degrees. A Little Skish moves its eyes. The turn
fades out as the pointer moves away, and also over the avatar's middle, so the avatar looks
straight ahead when the pointer is on top of it.

### Where a resting avatar looks

With no pointer close by, a bot or a Little Skish faces the direction that the person chose in
**Settings → Appearance → Avatars**. The person drags on a disk around a preview of the open
Skish's avatar, or uses the arrow keys on it, and every avatar on the page turns with the drag.
Letting go saves the direction to the person's preferences on the host (`avatarGaze`, a point
on a disk of radius 1). **Reset to straight ahead**, or the Home key, sets it back to the
center. A drag that ends close to the center also snaps to it.

The resting direction uses the same turn as a nearby pointer, so it needs no extra room in the
view box, except for an action that plays while the bot faces that way. A pointer that comes close takes over smoothly: the closer it is, the less of the
resting direction is left. The large bot that follows the pointer from across the page faces
the pointer while it moves, and goes back to the resting direction about two seconds after it
stops.

Only **Idle** and **Listening** do this. In every other state, the state's own motion comes
first. Touch does not turn an avatar, and reduced motion turns the effect off. The large bot in
the avatar gallery follows the pointer from farther away, up to 45 degrees when idle and 60
degrees while listening.

Speaking follows a made-up rhythm of words and pauses for now. When voice conversations
arrive (see the spec's product backlog), it can follow the audio level instead.

## How it is built

- `packages/protocol/src/avatar.ts` defines the avatar type, the shapes and color names,
  the custom glow format, validation, and the random pick. Its glows are the palettes in
  `packages/protocol/src/palette.ts`, whose colors are in `apps/web/src/brand.ts`. The server and the web app share it.
- The server stores the avatar in `agent.json` as `avatar` (a bot with a smile has
  `"mouth": true`, and a Gummy bot has `"style": "gummy"`), and a picture as
  `avatar.png`, `avatar.jpg`, `avatar.webp`, or `avatar.gif` beside it. The agent cannot
  write either. `POST /api/agents/:id/avatar` uploads a picture (up to 512 KB, checked by
  its first bytes), and `GET /api/agents/:id/avatar?v=<version>` serves it.
- `apps/web/src/avatar/letters.ts` draws letters as SVG with no filters. A bubble letter is
  its traced body outline in five layers: the shadow and the white sticker (the outer outline,
  widened by the border, which also fills the counters), the gradient body, the rim (the shade
  where the body is nudged up and left, plus three thin bands inside each edge), and the
  gloss. `stickerTones` in `apps/web/src/avatar/palette.ts` turns any avatar color into the
  gradient and the shade, and a palette glow uses its app icon colors.
- `apps/web/src/avatar/letter-glyphs.ts` holds the traced letters. `scripts/letters/trace.py`
  writes it from `scripts/letters/sheet.webp`, the artist's sheet (`uv run
  scripts/letters/trace.py`, with potrace installed). The script splits each letter into its
  colored body and the white inside it. Pure white inside a body is a counter, where the
  border shows through, and white with a tint of the body's color is gloss. Both are traced
  with potrace on one scale. Run it again only when the sheet changes.
- `apps/web/src/components/GlowField.tsx` is the custom glow's wheel. The wheel is a CSS
  ring of hues under a gray center that fades out, which matches HSL exactly at one
  lightness, so it needs no canvas.
- `apps/web/src/avatar/engine.ts` draws bots with SVG and no dependencies. A bot is a solid
  body projected flat with two stroked eyes. Its motion comes from short clips of keyframes
  on five tracks: rotation, position, squash, scale, and blink. A state plays a list
  of clips over a base pose. Actions such as a nod play once on top. One animation loop
  draws every bot on the screen and stops while the page is hidden. A bot that is scrolled out
  of view keeps its last pose.
- The body's outline clips the eyes and the glow, so neither can leave the body. Each
  shape's view box is sized from the farthest that any state or action carries it, so no
  pose is cut off. A test checks both.
- `apps/web/src/avatar/body.ts` draws Flat and Gummy from the same poses, still with
  SVG and no dependencies, filters, or WebGL. `apps/web/src/avatar/solid.ts` holds its
  geometry. A body is its outline with depth and a rounded edge, stored as a stack of flat
  slices from back to front. A flat slice of a turned body projects to the same path under
  one transform, so the slices together make the true silhouette at any angle. One more
  polygon fills the body's side, where the slices alone would leave gaps. Sphere and Egg
  project to ellipses. Drop joins two projected circles, one for the spherical base and
  one for the rounded tip. The silhouette clips the face
  and the fill. Flat skips the lighting and reflection calculations. Both styles reuse
  the last outline until the turn exceeds one degree for a small avatar or 0.12 degrees
  for a large one. The eyes, mouth, and squash still update on every frame.
- `apps/web/src/avatar/wear.ts` draws accessories. `Outfit` holds the pieces as a few solid parts
  and returns the flat shapes for a pose, behind and in front of the body. The outline of a convex part
  is the hull of its projected points, and a hat is a stack of rings. `WearLayer` keeps the SVG
  paths between frames, writes only what changed, and skips a frame when nothing turned.
- `apps/web/src/avatar/little.ts` draws Little Skishes as plain SVG in a 100 by 100 box, maps
  each avatar state to one of the six looks, and picks the eye color. The looks are CSS
  keyframes on three groups (the whole avatar, the face, and the eyes) in `styles.css`. They
  animate only transforms, and they need no animation loop, so many avatars on one page cost
  little.
- `apps/web/src/avatar/near.ts` works out how strongly a nearby pointer pulls each avatar. It
  measures all the avatars together, at most once per frame, and only when the pointer moves,
  the page scrolls, or an avatar appears. A bot eases the pull into its pose, and a Little
  Skish gets it as two CSS variables, so it still needs no animation loop.
- `apps/web/src/avatar/gaze.ts` holds the resting direction. Bots read it on each frame, and it
  sets `--rest-x` and `--rest-y` on the page for Little Skishes. Each Little Skish also gets a
  `--rest-weight`, which is how much of the resting direction a nearby pointer leaves.
- `apps/web/src/avatar/mood.ts` turns threads and live events into an avatar state, and
  derives the state and label for the composer status row.

## The gallery

Open `/avatars` on any Skishes host to review every state, action, shape, and color with the
same engine as the app. Below the bots, a Little Skish follows the selected state, and its
six looks and every color appear side by side. It needs no sign-in and shows no household data. Change the
clips, states, shapes, or colors in `engine.ts` and `palette.ts`, and the gallery shows
the result.
