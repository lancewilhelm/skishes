import { closeSync, constants as fs, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { constants as os } from "node:os";
import { basename, dirname, sep } from "node:path";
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

/** Deletes a file from the open folder. A symbolic link is deleted itself, not its target. */
export function unlinkAt(dirfd: number, name: string): void {
  checkName(name);
  if (process.platform === "linux") return unlinkSync(procPath(dirfd, name));
  const native = macNative();
  if (native.unlinkat(dirfd, name) !== 0) throw systemError(native.errno(), "unlinkat", name);
}

/**
 * The functions below take a real path: an absolute one that `realpathSync` returned, so it had
 * no symbolic links when the caller checked which folder it is in. They refuse a link anywhere in
 * it (ELOOP, or ENOTDIR for a folder on Linux), so a file or folder that an agent swaps for a link
 * after that check cannot lead Skishes out of the checked folder.
 */

/** macOS: refuse a symbolic link in any part of the path, not only the last one. */
const O_NOFOLLOW_ANY = 0x20000000;
/** Linux: open a folder only to reach what is in it, which needs no permission to list it. */
const O_PATH = 0o10000000;

/** Opens a real path. The caller closes the descriptor. */
export function openReal(path: string, flags: number, mode = 0o666): number {
  if (process.platform !== "linux") return openSync(path, flags | O_NOFOLLOW_ANY, mode);
  const names = path.split(sep).filter(Boolean);
  const last = names.pop();
  let folder = openSync("/", O_PATH | fs.O_DIRECTORY);
  try {
    if (last === undefined) return openSync("/", flags);
    for (const name of names) {
      const next = openAt(folder, name, O_PATH | fs.O_DIRECTORY | fs.O_NOFOLLOW);
      closeSync(folder);
      folder = next;
    }
    checkName(last);
    return openSync(procPath(folder, last), flags | fs.O_NOFOLLOW, mode);
  } finally {
    closeSync(folder);
  }
}

/** Opens a regular file to read it. A named pipe fails at once instead of holding up the host until something writes to it. */
export function openRealFile(path: string): number {
  return regularFile(openReal(path, fs.O_RDONLY | fs.O_NONBLOCK), basename(path));
}

/** Like `openRealFile`, for a file in an open folder. */
export function openFileAt(dirfd: number, name: string): number {
  return regularFile(openAt(dirfd, name, fs.O_RDONLY | fs.O_NONBLOCK | fs.O_NOFOLLOW), name);
}

function regularFile(fd: number, name: string): number {
  if (fstatSync(fd).isFile()) return fd;
  closeSync(fd);
  throw new Error(`"${name}" is not a regular file.`);
}

/**
 * The names in an open folder. macOS has no path for an open folder, so there this lists `path`, and refuses it when
 * it is not the open folder any more. A name only means something after a call such as `openFileAt` found it in the folder.
 */
export function namesIn(dirfd: number, path: string): string[] {
  if (process.platform === "linux") return readdirSync(`/proc/self/fd/${dirfd}`);
  const names = readdirSync(path);
  const open = fstatSync(dirfd);
  const now = lstatSync(path);
  if (now.dev !== open.dev || now.ino !== open.ino) throw new Error(`"${basename(path)}" is not the same folder any more.`);
  return names;
}

/** Reads a whole file, or refuses one that is larger than `maxBytes`, because the host reads it into memory at once. */
export function readRealFile(path: string, maxBytes: number): Buffer {
  return readAndClose(openRealFile(path), basename(path), maxBytes);
}

/** Like `readRealFile`, for a file in an open folder. */
export function readFileAt(dirfd: number, name: string, maxBytes: number): Buffer {
  return readAndClose(openFileAt(dirfd, name), name, maxBytes);
}

/** The least that one read asks for, when the file has no more than its size said. */
const READ_BYTES = 64 * 1024;

function readAndClose(fd: number, name: string, maxBytes: number): Buffer {
  const tooLarge = (bytes: string) => new Error(`"${name}" is too large to read (${bytes} bytes, and the limit is ${maxBytes.toLocaleString("en-US")}).`);
  try {
    const { size } = fstatSync(fd);
    if (size > maxBytes) throw tooLarge(size.toLocaleString("en-US"));
    const chunks: Buffer[] = [];
    let total = 0;
    // The file can grow while this reads it, so its size is only a hint. One byte more than the limit is enough to refuse it.
    for (;;) {
      const chunk = Buffer.allocUnsafeSlow(Math.min(size > total ? size - total : READ_BYTES, maxBytes - total) + 1);
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (count === 0) return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
      total += count;
      if (total > maxBytes) throw tooLarge(`more than ${maxBytes.toLocaleString("en-US")}`);
      chunks.push(chunk.subarray(0, count));
    }
  } finally {
    closeSync(fd);
  }
}

/** Creates or replaces a file, and makes the folders above it that are missing. */
export function writeRealFile(path: string, data: string | Uint8Array): void {
  makeRealFolder(dirname(path));
  const fd = openReal(path, fs.O_WRONLY | fs.O_CREAT | fs.O_TRUNC | fs.O_NONBLOCK);
  try {
    writeFileSync(fd, data);
  } finally {
    closeSync(fd);
  }
}

export function deleteRealFile(path: string): void {
  const folder = openReal(dirname(path), fs.O_RDONLY | fs.O_DIRECTORY);
  try {
    unlinkAt(folder, basename(path));
  } finally {
    closeSync(folder);
  }
}

function makeRealFolder(path: string): void {
  try {
    return closeSync(openReal(path, fs.O_RDONLY | fs.O_DIRECTORY));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  makeRealFolder(dirname(path));
  const parent = openReal(dirname(path), fs.O_RDONLY | fs.O_DIRECTORY);
  try {
    mkdirAt(parent, basename(path), 0o777);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    closeSync(parent);
  }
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
