import { closeSync, readSync, writeSync } from "node:fs";

/**
 * A small reader and writer for the POSIX tar format, which backups use so that any `tar` can
 * list or unpack them. It writes regular files and folders only, with PAX headers for long
 * paths and large sizes, and no owner names or IDs. The reader accepts only what the writer
 * produces, and reads from a file descriptor, so it never holds a whole archive in memory.
 */

const BLOCK = 512;
const CHUNK = 1 << 20;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export type TarEntryType = "file" | "dir";

export interface TarHeader {
  path: string;
  type: TarEntryType;
  /** Permission bits, such as 0o644. */
  mode: number;
  size: number;
  /** Modification time in milliseconds. */
  mtimeMs: number;
}

export class TarError extends Error {}

/** Writes an archive to an open file descriptor, and passes every byte that it writes to `onBytes`. */
export class TarWriter {
  private offset = 0;

  constructor(private readonly fd: number, private readonly onBytes: (bytes: Uint8Array) => void = () => {}) {}

  /** Writes a folder entry. */
  dir(path: string, mode: number, mtimeMs: number): void {
    this.header({ path: path.endsWith("/") ? path : `${path}/`, type: "dir", mode, size: 0, mtimeMs });
  }

  /**
   * Writes a file entry. `read` fills the buffer from the start of the file at `position` and
   * returns how many bytes it read. A file that ends early or that grew fails the backup.
   */
  file(header: Omit<TarHeader, "type">, read: (buffer: Uint8Array, position: number) => number): void {
    this.header({ ...header, type: "file" });
    const buffer = new Uint8Array(Math.min(CHUNK, Math.max(header.size, 1)));
    let done = 0;
    while (done < header.size) {
      const want = Math.min(buffer.length, header.size - done);
      const got = read(buffer.subarray(0, want), done);
      if (got <= 0) throw new TarError(`${header.path} got shorter while Skishes was reading it.`);
      this.write(buffer.subarray(0, got));
      done += got;
    }
    if (read(buffer.subarray(0, 1), done) > 0) throw new TarError(`${header.path} grew while Skishes was reading it.`);
    this.pad();
  }

  /** Writes a file entry from bytes in memory. */
  bytes(path: string, bytes: Uint8Array, mode = 0o600, mtimeMs = Date.now()): void {
    this.file({ path, mode, size: bytes.length, mtimeMs }, (buffer, position) => {
      const slice = bytes.subarray(position, position + buffer.length);
      buffer.set(slice);
      return slice.length;
    });
  }

  /** Writes the two empty blocks that end an archive. */
  end(): void {
    this.write(new Uint8Array(BLOCK * 2));
  }

  private header(entry: TarHeader): void {
    const name = encoder.encode(entry.path);
    const pax: string[] = [];
    // ustar fits a 100-byte name, and 11 octal digits of size. Longer values go in a PAX header.
    if (name.length > 100 || !/^[\x20-\x7e]*$/.test(entry.path)) pax.push(paxRecord("path", entry.path));
    if (entry.size > 0o77777777777) pax.push(paxRecord("size", String(entry.size)));
    if (pax.length > 0) {
      const body = encoder.encode(pax.join(""));
      this.write(ustarHeader({ name: "PaxHeader", type: "x", mode: 0o600, size: body.length, mtimeMs: entry.mtimeMs }));
      this.write(body);
      this.pad();
    }
    this.write(ustarHeader({
      name: asciiName(entry.path),
      type: entry.type === "dir" ? "5" : "0",
      mode: entry.mode,
      size: Math.min(entry.size, 0o77777777777),
      mtimeMs: entry.mtimeMs,
    }));
  }

  private pad(): void {
    const rest = this.offset % BLOCK;
    if (rest) this.write(new Uint8Array(BLOCK - rest));
  }

  private write(bytes: Uint8Array): void {
    let done = 0;
    while (done < bytes.length) done += writeSync(this.fd, bytes, done, bytes.length - done);
    this.offset += bytes.length;
    this.onBytes(bytes);
  }
}

function paxRecord(key: string, value: string): string {
  // Each record starts with its own length in bytes, including the digits of that length.
  const rest = ` ${key}=${value}\n`;
  const restLength = encoder.encode(rest).length;
  let length = restLength + 1;
  while (String(length).length + restLength !== length) length++;
  return `${length}${rest}`;
}

/** The ustar name field: the path when it fits, or a placeholder that the PAX path replaces. */
function asciiName(path: string): string {
  const fits = encoder.encode(path).length <= 100 && /^[\x20-\x7e]*$/.test(path);
  return fits ? path : path.replace(/[^\x20-\x7e]/g, "_").slice(-99);
}

function ustarHeader(input: { name: string; type: string; mode: number; size: number; mtimeMs: number }): Uint8Array {
  const block = new Uint8Array(BLOCK);
  const put = (offset: number, length: number, text: string) => block.set(encoder.encode(text).subarray(0, length), offset);
  const octal = (offset: number, length: number, value: number) => put(offset, length, `${value.toString(8).padStart(length - 1, "0")}\0`);
  put(0, 100, input.name);
  octal(100, 8, input.mode & 0o777);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, input.size);
  octal(136, 12, Math.max(0, Math.floor(input.mtimeMs / 1000)));
  put(148, 8, "        ");
  put(156, 1, input.type);
  put(257, 6, "ustar\0");
  put(263, 2, "00");
  let sum = 0;
  for (const byte of block) sum += byte;
  put(148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
  return block;
}

/**
 * Reads the entries of an archive in order. For each entry, `onEntry` returns a function that
 * receives the entry's bytes in chunks, or null to skip them. The reader checks each header's
 * checksum and fails on anything that is cut short, on entry types other than files and
 * folders, and on anything but empty blocks after the end.
 */
export function readTar(
  fd: number,
  onEntry: (header: TarHeader) => ((chunk: Uint8Array) => void) | null,
): void {
  let position = 0;
  const readExactly = (buffer: Uint8Array): void => {
    let done = 0;
    while (done < buffer.length) {
      const got = readSync(fd, buffer, done, buffer.length - done, position + done);
      if (got <= 0) throw new TarError("The archive ends too early. It may be cut short.");
      done += got;
    }
    position += buffer.length;
  };
  const header = new Uint8Array(BLOCK);
  let pax: Record<string, string> = {};
  for (;;) {
    readExactly(header);
    if (header.every((byte) => byte === 0)) {
      readExactly(header);
      if (!header.every((byte) => byte === 0)) throw new TarError("The archive has a damaged end.");
      // Anything after the end must be padding.
      const rest = new Uint8Array(CHUNK);
      for (;;) {
        const got = readSync(fd, rest, 0, rest.length, position);
        if (got <= 0) return;
        if (!rest.subarray(0, got).every((byte) => byte === 0)) throw new TarError("The archive has data after its end.");
        position += got;
      }
    }
    const fields = parseHeader(header);
    const size = pax.size !== undefined ? Number(pax.size) : fields.size;
    if (!Number.isSafeInteger(size) || size < 0) throw new TarError("The archive has an entry with a damaged size.");
    if (fields.type === "x") {
      if (size > 1 << 20) throw new TarError("The archive has a header that is too large.");
      const body = new Uint8Array(size);
      readExactly(body);
      skipPadding(size);
      pax = parsePax(body);
      continue;
    }
    if (fields.type !== "0" && fields.type !== "\0" && fields.type !== "5") {
      throw new TarError(`The archive holds an entry of a kind that Skishes does not write (${JSON.stringify(fields.type)}).`);
    }
    const type: TarEntryType = fields.type === "5" ? "dir" : "file";
    let path = pax.path ?? fields.name;
    if (type === "dir") path = path.replace(/\/+$/, "");
    pax = {};
    const sink = onEntry({ path, type, mode: fields.mode, size: type === "dir" ? 0 : size, mtimeMs: fields.mtime * 1000 });
    if (type === "dir") continue;
    const buffer = new Uint8Array(Math.min(CHUNK, Math.max(size, 1)));
    let done = 0;
    while (done < size) {
      const chunk = buffer.subarray(0, Math.min(buffer.length, size - done));
      readExactly(chunk);
      sink?.(chunk);
      done += chunk.length;
    }
    skipPadding(size);
  }

  function skipPadding(size: number): void {
    const rest = size % BLOCK;
    if (rest) readExactly(new Uint8Array(BLOCK - rest));
  }
}

function parseHeader(block: Uint8Array): { name: string; type: string; mode: number; size: number; mtime: number } {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : block[i]!;
  const text = (offset: number, length: number) => {
    const slice = block.subarray(offset, offset + length);
    const end = slice.indexOf(0);
    try {
      return decoder.decode(end === -1 ? slice : slice.subarray(0, end));
    } catch {
      throw new TarError("The archive has a header with damaged text.");
    }
  };
  const octal = (offset: number, length: number) => {
    const value = text(offset, length).trim();
    if (!/^[0-7]*$/.test(value)) throw new TarError("The archive has a damaged header.");
    return value ? Number.parseInt(value, 8) : 0;
  };
  if (octal(148, 8) !== sum) throw new TarError("The archive has a header whose checksum does not match. It may be damaged.");
  if (text(257, 6) !== "ustar") throw new TarError("The file is not a Skishes backup.");
  const prefix = text(345, 155);
  const name = text(0, 100);
  return {
    name: prefix ? `${prefix}/${name}` : name,
    type: String.fromCharCode(block[156]!),
    mode: octal(100, 8),
    size: octal(124, 12),
    mtime: octal(136, 12),
  };
}

function parsePax(body: Uint8Array): Record<string, string> {
  let text: string;
  try {
    text = decoder.decode(body);
  } catch {
    throw new TarError("The archive has a header with damaged text.");
  }
  const records: Record<string, string> = {};
  let rest = text;
  while (rest.length > 0) {
    const space = rest.indexOf(" ");
    const length = Number(rest.slice(0, space));
    if (space <= 0 || !Number.isInteger(length) || length <= space) throw new TarError("The archive has a damaged header.");
    const recordBytes = encoder.encode(rest).subarray(0, length);
    const record = decoder.decode(recordBytes);
    if (!record.endsWith("\n")) throw new TarError("The archive has a damaged header.");
    const pair = record.slice(space + 1, -1);
    const equals = pair.indexOf("=");
    if (equals <= 0) throw new TarError("The archive has a damaged header.");
    records[pair.slice(0, equals)] = pair.slice(equals + 1);
    rest = rest.slice(record.length);
  }
  return records;
}

/** Closes a file descriptor and ignores a second close. */
export function closeQuietly(fd: number | null): void {
  if (fd === null) return;
  try {
    closeSync(fd);
  } catch {
    // Already closed.
  }
}
