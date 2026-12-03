import alloRegular from "../../web/public/fonts/allo-regular.woff2" with { type: "file" };
import alloSemibold from "../../web/public/fonts/allo-semibold.woff2" with { type: "file" };
import bricolageGrotesque from "../../web/public/fonts/bricolage-grotesque.woff2" with { type: "file" };
import frauncesSoft from "../../web/public/fonts/fraunces-soft.woff2" with { type: "file" };
import katagamiText from "../../web/public/fonts/katagami-text.woff2" with { type: "file" };
import paperMono from "../../web/public/fonts/paper-mono.woff2" with { type: "file" };
import spaceGrotesk from "../../web/public/fonts/space-grotesk.woff2" with { type: "file" };

const FONTS: Record<string, string> = {
  "allo-regular.woff2": alloRegular,
  "allo-semibold.woff2": alloSemibold,
  "bricolage-grotesque.woff2": bricolageGrotesque,
  "fraunces-soft.woff2": frauncesSoft,
  "katagami-text.woff2": katagamiText,
  "paper-mono.woff2": paperMono,
  "space-grotesk.woff2": spaceGrotesk,
};

/**
 * Serves the bundled webfonts that index.html declares, in dev mode and in the compiled binary.
 * They are public, like the app icons, because the sign-in page uses them too.
 */
export function fontRoutes(): Record<string, { GET: () => Response }> {
  return Object.fromEntries(
    Object.entries(FONTS).map(([name, path]) => [
      `/fonts/${name}`,
      {
        GET: () =>
          new Response(Bun.file(path), {
            headers: { "content-type": "font/woff2", "cache-control": "public, max-age=86400" },
          }),
      },
    ]),
  );
}
