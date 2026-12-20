import { expect, test } from "bun:test";
import { SseParser } from "../src/client.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

test("SseParser joins events that arrive in pieces and skips comments", () => {
  const parser = new SseParser();
  expect(parser.push(bytes('data: {"a":'))).toEqual([]);
  expect(parser.push(bytes("1}\n\n: ping\n\ndata: 2\r\n\r\n"))).toEqual(['{"a":1}', "2"]);
});

test("SseParser keeps multi-byte characters that are split across chunks", () => {
  const parser = new SseParser();
  const encoded = bytes('data: "é"\n\n');
  expect(parser.push(encoded.slice(0, 8))).toEqual([]);
  expect(parser.push(encoded.slice(8))).toEqual(['"é"']);
});

test("SseParser keeps events apart when a chunk ends inside a line ending", () => {
  const encoded = bytes('data: {"a":1}\r\n\r\ndata: {"b":2}\r\n\r\n');
  for (let size = 1; size < encoded.length; size++) {
    const parser = new SseParser();
    const out: string[] = [];
    for (let at = 0; at < encoded.length; at += size) out.push(...parser.push(encoded.slice(at, at + size)));
    expect(out).toEqual(['{"a":1}', '{"b":2}']);
  }
});
