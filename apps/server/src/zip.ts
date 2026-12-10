import { inflateRawSync } from "node:zlib";

/** One file read from a zip archive. */
export interface ZipEntry {
  path: string;
  bytes: Uint8Array;
}

/**
 * Reads the files in a zip archive, such as a skill that ClawHub serves. It handles stored and
 * deflated entries, which is what registries produce, and skips folders. It stops with an error
 * when the archive holds more than `maxFiles` files or `maxBytes` bytes once unpacked, so a
 * small archive cannot expand into a large one.
 */
export function readZip(data: Uint8Array, limits: { maxFiles: number; maxBytes: number }): ZipEntry[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  // The end-of-central-directory record sits in the last 22 bytes, plus a comment of up to 64 KB.
  let end = -1;
  for (let i = data.byteLength - 22; i >= Math.max(0, data.byteLength - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("The download is not a zip archive.");
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  if (count > limits.maxFiles) throw new Error(`The archive holds more than ${limits.maxFiles} files.`);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > data.byteLength || view.getUint32(offset, true) !== 0x02014b50) throw new Error("The zip archive is damaged.");
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const path = decoder.decode(data.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
    if (path.endsWith("/")) continue;
    if (flags & 0x1) throw new Error("The zip archive is encrypted.");
    total += size;
    if (total > limits.maxBytes) throw new Error(`The archive unpacks to more than ${limits.maxBytes / 1024 / 1024} MB.`);
    if (local + 30 > data.byteLength || view.getUint32(local, true) !== 0x04034b50) throw new Error("The zip archive is damaged.");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const packed = data.subarray(start, start + compressedSize);
    let bytes: Uint8Array;
    if (method === 0) bytes = packed;
    else if (method === 8) bytes = inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) });
    else throw new Error(`The zip archive uses an unsupported compression method (${method}).`);
    if (bytes.byteLength !== size) throw new Error("The zip archive is damaged.");
    entries.push({ path, bytes: new Uint8Array(bytes) });
  }
  return entries;
}
