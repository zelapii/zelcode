import { describe, expect, test } from "bun:test";
import { SseParser } from "../src/api/sse.ts";

describe("SseParser", () => {
  test("parses events split across arbitrary chunk boundaries", () => {
    const parser = new SseParser();
    const events = [
      ...parser.push('data: {"a":'),
      ...parser.push('1}\n\ndata: {"b":2}\n\n'),
    ];
    expect(events.map((e) => e.data)).toEqual(['{"a":1}', '{"b":2}']);
  });

  test("joins multi-line data fields and keeps the event name", () => {
    const parser = new SseParser();
    const events = parser.push("event: message\ndata: line one\ndata: line two\n\n");
    expect(events).toEqual([{ event: "message", data: "line one\nline two", id: undefined }]);
  });

  test("accepts CRLF line endings", () => {
    const parser = new SseParser();
    const events = parser.push("data: hello\r\n\r\n");
    expect(events.map((e) => e.data)).toEqual(["hello"]);
  });

  test("ignores comments and blank fields", () => {
    const parser = new SseParser();
    const events = parser.push(": keep-alive\ndata: ok\n\n");
    expect(events.map((e) => e.data)).toEqual(["ok"]);
  });

  test("flushes a trailing event without a final blank line", () => {
    const parser = new SseParser();
    expect(parser.push("data: tail")).toEqual([]);
    expect(parser.end().map((e) => e.data)).toEqual(["tail"]);
  });
});
