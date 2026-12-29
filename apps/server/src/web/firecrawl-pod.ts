import { createHash } from "node:crypto";

/**
 * The exact images that this Skishes was tested with. To move to newer ones, change them all together and run
 * the check in `.claude/skills/verify-skishes/features/web-search.md` against the real server.
 */
const IMAGES = {
  // 2.11.990
  api: "ghcr.io/firecrawl/firecrawl@sha256:80921372e00d7cf191d669be47c0f4f1e414b10a62bcc1d7b6243a60ba91aaad",
  browser: "ghcr.io/firecrawl/playwright-service@sha256:937fd57c1f093a2117d40ce0493bee4c9743ecc37f79564653b67425750903d6",
  postgres: "ghcr.io/firecrawl/nuq-postgres@sha256:c2e33ff3b8d462800132cb4d9d00ea0069fb046784a85b471293931386b35fc5",
  // 8-alpine
  redis: "docker.io/library/redis@sha256:7c001f908c1ff6b7cb87fabf75dce17abea4de0f4a4a1e26d94a43a7c2a4ddb2",
  // 3.13-alpine
  rabbitmq: "docker.io/library/rabbitmq@sha256:d7af1c87c5f1eda13fcfca06db452bf3aeab6619fc3358b68535c0c02c4e52bc",
  searxng: "docker.io/searxng/searxng@sha256:98cd9865379b7e9140baffe5f2f6682a707ace5360c1f8dc4b47ae94f3790fa8",
};

/**
 * Leaves the pod a way to the public internet and to Podman's DNS forwarder, and no other. A page that Firecrawl
 * opens runs its own scripts, and they must not reach the home network or this computer. Podman's pasta network
 * answers for every address, so the default route needs no gateway.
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

/** The general web engines only. SearXNG's defaults include many that contact their sites at every start. */
const SEARXNG_SETTINGS = {
  use_default_settings: { engines: { keep_only: ["google", "bing", "duckduckgo", "brave", "startpage", "mojeek"] } },
  general: { enable_metrics: false },
  server: { limiter: false, image_proxy: false },
  search: { formats: ["json"], safe_search: 0 },
};

function podTemplate(name: string, port: number, password: string) {
  const env = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => ({ name: key, value }));
  const container = (id: keyof typeof IMAGES, rest: Record<string, unknown> = {}) => ({
    // Never: only the owner's Install and Update download anything.
    name: id, image: IMAGES[id], imagePullPolicy: "Never", ...rest,
  });
  const database = { POSTGRES_USER: "postgres", POSTGRES_PASSWORD: password, POSTGRES_DB: "postgres" };
  const settings = `${name}-searxng`;
  return [
    {
      apiVersion: "v1", kind: "ConfigMap", metadata: { name: settings },
      // JSON is also YAML, which SearXNG reads.
      data: { "settings.yml": JSON.stringify(SEARXNG_SETTINGS) },
    },
    {
      apiVersion: "v1", kind: "Pod", metadata: { name },
      spec: {
        restartPolicy: "Always",
        // Nothing here is worth saving, and systemd can give Skishes as little as two seconds to stop.
        terminationGracePeriodSeconds: 0,
        initContainers: [{
          ...container("redis"), name: "public-only", command: ["sh", "-c", PUBLIC_ONLY],
          securityContext: { capabilities: { add: ["NET_ADMIN"] } },
        }],
        containers: [
          container("redis", { args: ["redis-server", "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"] }),
          container("rabbitmq"),
          container("postgres", { env: env(database) }),
          container("searxng", {
            env: env({ GRANIAN_HOST: "127.0.0.1", GRANIAN_PORT: "8080", SEARXNG_SECRET: password }),
            volumeMounts: [{ name: "searxng", mountPath: "/etc/searxng" }],
          }),
          container("browser", {
            env: env({ PORT: "3000", MAX_CONCURRENT_PAGES: "2" }),
            resources: { limits: { memory: "3Gi" } },
          }),
          container("api", {
            command: ["node", "dist/src/harness.js", "--start-docker"],
            env: env({
              ENV: "local",
              HOST: "0.0.0.0",
              PORT: "3002",
              WORKER_PORT: "3005",
              EXTRACT_WORKER_PORT: "3004",
              USE_DB_AUTHENTICATION: "false",
              // Skishes reads two pages at once.
              NUQ_WORKER_COUNT: "2",
              NUM_WORKERS_PER_QUEUE: "2",
              BULL_AUTH_KEY: password,
              REDIS_URL: "redis://127.0.0.1:6379",
              REDIS_RATE_LIMIT_URL: "redis://127.0.0.1:6379",
              NUQ_RABBITMQ_URL: "amqp://127.0.0.1:5672",
              NUQ_DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:5432/postgres`,
              PLAYWRIGHT_MICROSERVICE_URL: "http://127.0.0.1:3000/scrape",
              SEARXNG_ENDPOINT: "http://127.0.0.1:8080",
            }),
            ports: [{ containerPort: 3002, hostIP: "127.0.0.1", hostPort: port }],
            resources: { limits: { memory: "4Gi" } },
          }),
        ],
        volumes: [{ name: "searxng", configMap: { name: settings } }],
      },
    },
  ];
}

const PORT_MARK = 65_535;
const PASSWORD_MARK = "{{password}}";

/** One version of the server, as Skishes saves it, so that a later Skishes still starts what the owner installed. */
export interface FirecrawlPod {
  revision: string;
  images: string[];
  /** What `podman kube play` reads, with marks for the port and the password. */
  manifest: string;
}

/** The version that this Skishes installs. */
export function currentPod(name: string): FirecrawlPod {
  const manifest = podTemplate(name, PORT_MARK, PASSWORD_MARK).map((part) => JSON.stringify(part)).join("\n---\n");
  return {
    revision: createHash("sha256").update(manifest).digest("hex").slice(0, 16),
    images: Object.values(IMAGES),
    manifest,
  };
}

export function fillPod(pod: FirecrawlPod, port: number, password: string): string {
  return pod.manifest.replace(`"hostPort":${PORT_MARK}`, `"hostPort":${port}`).replaceAll(PASSWORD_MARK, password);
}
