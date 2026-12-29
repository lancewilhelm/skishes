import { createHash } from "node:crypto";

/**
 * The exact SearXNG that this Skishes was tested with. To move to a newer one, change the digest and follow
 * `.claude/skills/verify-skishes/features/web-search.md`, because engines stop working without notice.
 */
const IMAGE = "docker.io/searxng/searxng@sha256:98cd9865379b7e9140baffe5f2f6682a707ace5360c1f8dc4b47ae94f3790fa8";

/**
 * Leaves the pod a way to the public internet and to Podman's DNS forwarder, and no other, so that
 * nothing in it can reach the home network or this computer. Podman's pasta network answers for every address, so the
 * default route needs no gateway.
 */
const PUBLIC_ONLY = `set -eu
dev=$(ip route show default | sed -n 's/.* dev \\([^ ]*\\).*/\\1/p' | head -n 1)
test -n "$dev"
ip route flush table main
ip route add default dev "$dev"
ip route add 169.254.1.1/32 dev "$dev"
for net in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16 198.18.0.0/15; do
  ip route add blackhole "$net"
done`;

/**
 * The engines that answered in our tests on 2026-12-29. SearXNG turns all of them off by default except DuckDuckGo, which
 * asks for a CAPTCHA after a few searches. Google refused, and Brave's links did not work. SearXNG's other defaults
 * include many that contact their sites at every start.
 */
const ENGINES = ["bing", "duckduckgo", "mojeek", "yahoo"];
const SETTINGS = {
  use_default_settings: { engines: { keep_only: ENGINES } },
  engines: ENGINES.map((name) => ({ name, disabled: false, inactive: false })),
  general: { enable_metrics: false },
  server: { limiter: false, image_proxy: false },
  search: { formats: ["json"], safe_search: 0 },
};

function podTemplate(name: string, port: number, secret: string) {
  // Never: only the owner's Install and Update download anything.
  const image = { image: IMAGE, imagePullPolicy: "Never" };
  const settings = `${name}-settings`;
  const cache = `${name}-cache`;
  // The image declares both folders as volumes. Without these mounts, Podman leaves unnamed volumes behind at each start.
  const volumeMounts = [{ name: "settings", mountPath: "/etc/searxng" }, { name: cache, mountPath: "/var/cache/searxng" }];
  return [
    {
      apiVersion: "v1", kind: "ConfigMap", metadata: { name: settings },
      // JSON is also YAML, which SearXNG reads.
      data: { "settings.yml": JSON.stringify(SETTINGS) },
    },
    {
      apiVersion: "v1", kind: "Pod", metadata: { name },
      spec: {
        restartPolicy: "Always",
        // Nothing here is worth saving, and systemd can give Skishes as little as two seconds to stop.
        terminationGracePeriodSeconds: 0,
        initContainers: [{
          ...image, name: "public-only", command: ["sh", "-c", PUBLIC_ONLY], volumeMounts,
          securityContext: { runAsUser: 0, capabilities: { add: ["NET_ADMIN"] } },
        }],
        containers: [{
          ...image, name: "searxng",
          env: [{ name: "SEARXNG_SECRET", value: secret }],
          ports: [{ containerPort: 8080, hostIP: "127.0.0.1", hostPort: port }],
          resources: { limits: { memory: "1Gi" } },
          volumeMounts,
        }],
        volumes: [{ name: "settings", configMap: { name: settings } }, { name: cache, emptyDir: { medium: "Memory" } }],
      },
    },
  ];
}

const PORT_MARK = 65_535;
const SECRET_MARK = "{{secret}}";

/** One version of the server, as Skishes saves it, so that a later Skishes still starts what the owner installed. */
export interface SearxngPod {
  revision: string;
  images: string[];
  /** What `podman kube play` reads, with marks for the port and the secret. */
  manifest: string;
}

/** The version that this Skishes installs. */
export function currentPod(name: string): SearxngPod {
  const manifest = podTemplate(name, PORT_MARK, SECRET_MARK).map((part) => JSON.stringify(part)).join("\n---\n");
  return {
    revision: createHash("sha256").update(manifest).digest("hex").slice(0, 16),
    images: [IMAGE],
    manifest,
  };
}

export function fillPod(pod: SearxngPod, port: number, secret: string): string {
  return pod.manifest.replace(`"hostPort":${PORT_MARK}`, `"hostPort":${port}`).replaceAll(SECRET_MARK, secret);
}
