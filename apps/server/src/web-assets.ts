import type { HTMLBundle } from "bun";
import { basename } from "node:path";

type BuiltFile = NonNullable<HTMLBundle["files"]>[number];
type FileRoute = { GET: (req: Request) => Promise<Response> };

/** Build hashes are in the names of everything except the page, so a new build has new names. */
const IMMUTABLE = "public, max-age=31536000, immutable";
/** Another site must not show the app in a frame, where it could trick a person into a click. A page cannot say this in its own HTML. */
const NO_FRAMES = { "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" };
/** Images are already compressed, so only text gets gzipped. */
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|manifest\+json)|image\/svg\+xml)/;

/**
 * Serves the web app. Dev mode passes the bundle to Bun, which rebuilds it on each request
 * and reloads the page on changes. The compiled binary lists its built files, so the host
 * serves them itself to add caching and compression: the page is revalidated on every load,
 * the hashed files are cached for a year, and text is gzipped once and kept in memory.
 */
export function webRoutes(bundle: HTMLBundle): Record<string, HTMLBundle | FileRoute> {
  if (!bundle.files) return { "/*": bundle };
  const routes: Record<string, FileRoute> = {};
  for (const file of bundle.files) {
    if (file.loader === "html") routes["/*"] = fileRoute(file, "no-cache", NO_FRAMES);
    else routes[`/${basename(file.path)}`] = fileRoute(file, IMMUTABLE);
  }
  return routes;
}

function fileRoute(file: BuiltFile, cacheControl: string, extra: Record<string, string> = {}): FileRoute {
  const compressible = COMPRESSIBLE.test(file.headers["content-type"]);
  const headers: Record<string, string> = { ...file.headers, "cache-control": cacheControl, ...extra };
  if (compressible) headers.vary = "accept-encoding";
  let plain: Uint8Array<ArrayBuffer> | undefined;
  let gzipped: Uint8Array | undefined;
  return {
    GET: async (req) => {
      if (req.headers.get("if-none-match") === file.headers.etag) return new Response(null, { status: 304, headers });
      plain ??= await Bun.file(file.path).bytes();
      if (compressible && acceptsGzip(req.headers.get("accept-encoding"))) {
        gzipped ??= Bun.gzipSync(plain, { level: 9 });
        return new Response(gzipped, { headers: { ...headers, "content-encoding": "gzip" } });
      }
      return new Response(plain, { headers });
    },
  };
}

function acceptsGzip(header: string | null): boolean {
  return (header ?? "").split(",").some((part) => {
    const [coding, ...params] = part.toLowerCase().split(";").map((piece) => piece.trim());
    return coding === "gzip" && !params.some((param) => /^q=0(\.0*)?$/.test(param));
  });
}
