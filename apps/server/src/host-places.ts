import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { describePlace, readOnlyPlace, type HostAccessGrant } from "@skishes/protocol";
import { hostTempRoot } from "./host-temp.ts";

/**
 * What a host command may not touch. An agent with host access otherwise works as the host user.
 * The sandbox applies these limits, so a command cannot talk its way past them.
 */
export interface HostLimits {
  /** Real paths that commands can neither read nor change. */
  blocked: string[];
  /** Real paths that commands can read but not change, such as installed tools. */
  readOnly: string[];
  /** Real paths that stay reachable, although they are inside a blocked one or are one themselves. */
  open: Array<{ path: string; write: boolean }>;
  /**
   * The host user's home folder, where commands may not make hidden files, such as a missing
   * `.zshenv` that the person's next shell would run. Linux cannot block names that do not exist, so
   * there commands can make nothing directly in this folder. Folders inside it are not affected.
   */
  home: string | null;
  /** macOS only: stops commands from using the Keychain. */
  keychain: boolean;
  /** macOS only: stops commands from opening or controlling other apps, which run without these limits. */
  apps: boolean;
  /** The private places that the host owner already opened, in words. */
  approved: string[];
}

/** Places that are not a folder. A person approves them by name. */
const NAMED_PLACES = {
  keychain: "The Keychain and the SSH agent: passwords, keys, and certificates that your apps saved",
  apps: "Other apps: opening and controlling them. An app can reach everything that you can, so this can get around the other limits",
  services: "Background services: systemd, the desktop's password store, and containers. They can reach everything that you can, so this can get around the other limits",
} as const;
export type NamedPlace = keyof typeof NAMED_PLACES;

export function namedPlaces(platform: string = process.platform): NamedPlace[] {
  return platform === "darwin" ? ["keychain", "apps"] : ["services"];
}

/**
 * Installed tools in the home folder. They stay readable, so that commands can run them, and
 * read-only, so that a command cannot change a program that the person runs later.
 */
const TOOL_FOLDERS = [
  ".asdf", ".bun", ".cargo", ".deno", ".nvm", ".pyenv", ".rbenv", ".rubies", ".rustup", ".volta",
  ".local/bin", ".local/lib", ".local/share/fnm", ".local/share/mise", ".local/share/pnpm", ".local/share/uv",
  "Library/Developer", "Library/Fonts", "Library/pnpm",
];

/** Credentials that a tool keeps beside its programs. */
const TOOL_SECRETS = [".cargo/credentials", ".cargo/credentials.toml"];

/** Whether `path` is `folder` or inside it. */
export function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);
}

function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Sockets of SSH agents, editors, and terminals such as tmux, which can type into a shell outside the sandbox. */
const TEMP_SOCKETS = /^(?:ssh-|tmux-|zellij-|vscode-|u?screens?$|\.screen$)/;

/** Sockets that reach programs outside the sandbox. On Linux, also the user's services and containers. */
function sockets(platform: string): string[] {
  const found = [...new Set(["/tmp", tmpdir()].flatMap((folder) => real(folder) ?? []))].flatMap((folder) => {
    try {
      return readdirSync(folder).filter((name) => TEMP_SOCKETS.test(name)).flatMap((name) => real(join(folder, name)) ?? []);
    } catch {
      return [];
    }
  });
  if (platform !== "linux") return found;
  return [...found, ...[`/run/user/${process.getuid?.() ?? 0}`, "/run/docker.sock", "/run/podman/podman.sock", "/run/screen", "/run/tmux"].filter((path) => existsSync(path))];
}

/**
 * The private places on this computer: every hidden file and folder in the host user's home
 * folder, plus ~/Library on macOS. Credentials and apps' settings live there, and a rule for all of
 * them also covers an app that no list knows about.
 */
function privatePlaces(userHome: string, platform: string): string[] {
  let names: string[];
  try {
    names = readdirSync(userHome);
  } catch {
    return [userHome];
  }
  const tools = new Set(TOOL_FOLDERS);
  const places = names
    .filter((name) => (name.startsWith(".") && !tools.has(name)) || (platform === "darwin" && name === "Library"))
    .concat(TOOL_SECRETS)
    .flatMap((name) => real(join(userHome, name)) ?? [])
    // A link to the home folder or above it would block everything.
    .filter((path) => !within(userHome, path));
  return [...new Set(places)];
}

/** Whether an agent's host commands run in a sandbox that keeps some places out of reach. */
export function hostLimited(grant: HostAccessGrant | null): boolean {
  return grant !== null && (grant.level === "ask" || grant.protectSkishes);
}

/** The limits for one command, worked out just before it runs, so that a new grant or a new file counts at once. */
export function hostLimits(input: {
  grant: HostAccessGrant;
  /** Places that the person allowed, beyond the grant: for all of their Skishes, or for this answer. */
  allowed: readonly string[];
  /** The agent's own folders and the folders that the host owner granted. */
  folders: { writable: readonly string[]; readable: readonly string[] };
  skishesHome: string;
  userHome?: string;
  platform?: string;
}): HostLimits | null {
  const asks = input.grant.level === "ask";
  if (!asks && !input.grant.protectSkishes) return null;
  const platform = input.platform ?? process.platform;
  const userHome = real(input.userHome ?? homedir()) ?? homedir();
  const skishes = real(input.skishesHome) ?? input.skishesHome;
  const allowed = new Set([...(input.grant.allowed ?? []), ...input.allowed]);
  // An approval saves the real path. One that leads elsewhere now was replaced by a link.
  // An approval never opens Skishes' own data.
  const usable = (path: string) => path.startsWith("/") && real(path) === path && !within(path, skishes) && !within(skishes, path);
  const open: HostLimits["open"] = [
    ...input.folders.readable.map((path) => ({ path, write: false })),
    ...input.folders.writable.map((path) => ({ path, write: true })),
  ];
  let blocked: string[] = [];
  let readOnly: string[] = [];
  if (asks) {
    blocked = privatePlaces(userHome, platform);
    readOnly = TOOL_FOLDERS.flatMap((name) => real(join(userHome, name)) ?? []);
    open.push(...readOnly.map((path) => ({ path, write: false })));
    open.push(...[...allowed].filter(usable).map((path) => ({ path, write: true })));
    // A read-only approval takes nothing away from a writable folder around it. Its place stays in
    // `blocked`, which keeps it from being changed.
    const viewed = [...allowed].flatMap((place) => readOnlyPlace(place) ?? [])
      .filter((path) => usable(path) && !open.some((item) => item.write && within(path, item.path)) && blocked.some((place) => within(path, place)));
    open.push(...viewed.map((path) => ({ path, write: false })));
    blocked = blocked.filter((path) => !viewed.some((place) => path !== place && within(path, place)));
    if (!allowed.has(platform === "linux" ? "services" : "apps")) blocked.push(...sockets(platform));
  }
  // The temporary folders of other answers and scripts, which hold their files and tool tokens.
  blocked.push(hostTempRoot());
  const reachable = (path: string) => open.some((item) => item.write && within(path, item.path));
  blocked = blocked.filter((path) => !reachable(path));
  if (!blocked.some((path) => within(skishes, path))) blocked.push(skishes);
  readOnly = readOnly.filter((path) => !blocked.some((place) => within(path, place)) && !reachable(path));
  const home = asks && !reachable(userHome) ? userHome : null;
  return {
    home,
    // A place inside another needs no rule of its own, unless an open folder lies between them.
    blocked: blocked.filter((path, index) => blocked.indexOf(path) === index && !blocked.some((other) =>
      other !== path && within(path, other) && !open.some((item) => within(path, item.path) && within(item.path, other)))),
    readOnly,
    open: open.filter((item) => blocked.some((path) => within(item.path, path)) || (item.write && home !== null && item.path.startsWith(join(home, ".")))),
    keychain: asks && platform === "darwin" && !allowed.has("keychain"),
    apps: asks && platform === "darwin" && !allowed.has("apps"),
    approved: asks ? [...allowed].map(describePlace) : [],
  };
}

/** What an agent wants to do in a private place. */
export type PlaceMode = "read-only" | "writable";

/** Whether commands can already use `path` in this way. The innermost rule decides, as in the sandbox. */
function isOpen(path: string, mode: PlaceMode, limits: HostLimits): boolean {
  const depth = (paths: string[]) => Math.max(-1, ...paths.filter((place) => within(path, place)).map((place) => place.length));
  const open = limits.open.filter((item) => item.write || mode === "read-only").map((item) => item.path);
  const blocked = depth(limits.blocked);
  return blocked === -1 || depth(open) >= blocked;
}

/** The list of allowed places with `added` in it, without the read-only places that a writable one now covers. */
export function addPlaces(saved: readonly string[], added: readonly string[]): string[] {
  const kept = saved.filter((place) => {
    const path = readOnlyPlace(place);
    return path === null || !added.some((other) => other.startsWith("/") && within(path, other));
  });
  return [...new Set([...kept, ...added])];
}

/** One place that an agent asks for, checked and in words for the approval card. */
export type RequestedPlace = { place: string; description: string } | { place: string; problem: string };

/** Checks a place that an agent wants to open. `place` in the result is what an approval saves. */
export function describeRequestedPlace(raw: string, limits: HostLimits, skishesHome: string, options: { userHome?: string; platform?: string; mode?: PlaceMode } = {}): RequestedPlace {
  const mode = options.mode ?? "writable";
  const platform = options.platform ?? process.platform;
  const input = raw.trim();
  if ((namedPlaces(platform) as string[]).includes(input)) {
    return mode === "read-only"
      ? { place: input, problem: 'It cannot be opened read-only. Ask with mode "writable" if the request needs it.' }
      : { place: input, description: NAMED_PLACES[input as NamedPlace] };
  }
  const userHome = real(options.userHome ?? homedir()) ?? homedir();
  // In an agent's commands, ~ is its own home folder, so this only accepts the full path.
  if (!input.startsWith("/")) return { place: input, problem: `Use a full path, such as ${join(userHome, ".config/gh")}, or one of: ${namedPlaces(platform).join(", ")}.` };
  const path = real(resolve(input));
  if (!path) return { place: input, problem: "It does not exist. Ask the person to make it if you need it." };
  const skishes = real(skishesHome) ?? skishesHome;
  if (within(path, skishes)) return { place: path, problem: "It holds Skishes' own data, which commands can never open." };
  if (isOpen(path, mode, limits)) {
    return { place: path, problem: !limits.blocked.some((blocked) => within(path, blocked)) && limits.blocked.some((blocked) => within(blocked, path))
      ? "It is too broad. Ask for the exact folder or file inside it."
      : "It is not blocked, so you need no approval for it." };
  }
  if (within(skishes, path)) return { place: path, problem: "Skishes' own data is inside it. Ask for something narrower." };
  // A program behind a socket takes requests through it even when the socket's folder is read-only.
  if (mode === "read-only" && (statSync(path).isSocket() || sockets(platform).some((socket) => within(path, socket) || within(socket, path)))) {
    return { place: path, problem: 'It reaches other programs, so it cannot be opened read-only. Ask with mode "writable" if the request needs it.' };
  }
  return { place: path, description: path };
}

/** The places that the host owner allowed for all of their Skishes, in `host-places.json`. */
export class SharedHostPlaces {
  constructor(private readonly file: string) {}

  list(): string[] {
    if (!existsSync(this.file)) return [];
    try {
      const value = JSON.parse(readFileSync(this.file, "utf8")) as { allowed?: unknown };
      return Array.isArray(value.allowed) ? value.allowed.filter((item): item is string => typeof item === "string") : [];
    } catch {
      // A broken file allows nothing.
      return [];
    }
  }

  save(allowed: readonly string[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const staged = `${this.file}.${crypto.randomUUID()}.tmp`;
    writeFileSync(staged, JSON.stringify({ allowed: [...new Set(allowed)] }, null, 2) + "\n", { mode: 0o600 });
    renameSync(staged, this.file);
  }
}
