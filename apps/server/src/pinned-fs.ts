import { constants as fs, mkdirSync, openSync, renameSync } from "node:fs";
import { constants as os } from "node:os";
import { macNative } from "./mac-native.ts";

/**
 * Calls that work inside a folder that Skishes holds open, so that a folder an agent swaps for
 * a symbolic link after Skishes opened it cannot redirect them. Linux reaches the open folder
 * through `/proc/self/fd`, which names the folder itself rather than a path. macOS uses the
 * `*at` calls from libSystem. Each name must be one part of a path, with no slash.
 */

/** Opens a folder, refusing a symbolic link in place of its last part. */
export function openFolder(path: string): number {
  return openSync(path, fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW);
}

export function openAt(dirfd: number, name: string, flags: number): number {
  checkName(name);
  if (process.platform === "linux") return openSync(procPath(dirfd, name), flags);
  const native = macNative();
  const fd = native.openat(dirfd, name, flags);
  if (fd < 0) throw systemError(native.errno(), "openat", name);
  return fd;
}

/** Moves a file into the open folder, replacing a file of the same name there. */
export function renameInto(from: string, dirfd: number, name: string): void {
  checkName(name);
  if (process.platform === "linux") return renameSync(from, procPath(dirfd, name));
  const native = macNative();
  // AT_FDCWD on macOS: `from` is an absolute path.
  if (native.renameat(-2, from, dirfd, name) !== 0) throw systemError(native.errno(), "renameat", name);
}

export function mkdirAt(dirfd: number, name: string, mode = 0o755): void {
  checkName(name);
  if (process.platform === "linux") return void mkdirSync(procPath(dirfd, name), { mode });
  const native = macNative();
  if (native.mkdirat(dirfd, name, mode) !== 0) throw systemError(native.errno(), "mkdirat", name);
}

function procPath(dirfd: number, name: string): string {
  return `/proc/self/fd/${dirfd}/${name}`;
}

function checkName(name: string): void {
  if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\0")) {
    throw new Error(`"${name}" is not one part of a path.`);
  }
}

const ERROR_NAMES = new Map(Object.entries(os.errno).map(([name, value]) => [value, name]));

/** An error like the ones from node:fs, with its code, such as ENOENT. */
function systemError(errno: number, call: string, name: string): NodeJS.ErrnoException {
  const code = ERROR_NAMES.get(errno) ?? `E${errno}`;
  const error: NodeJS.ErrnoException = new Error(`${code}: ${call} ${name}`);
  error.code = code;
  error.errno = errno;
  error.syscall = call;
  return error;
}
