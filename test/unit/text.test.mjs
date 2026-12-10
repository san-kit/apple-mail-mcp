// Email text from the raw source (the server never asks Mail to render a message's text).
import assert from "node:assert/strict";
import { test } from "node:test";
import { splitBody, textOfSource } from "../../dist/tools/text.js";

const mime = (parts) => {
  const b = "b1";
  return [
    "From: a@example.com",
    "To: b@example.com",
    "Subject: s",
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${b}"`,
    "",
    ...parts.flatMap(([type, body]) => [
      `--${b}`,
      `Content-Type: ${type}; charset=utf-8`,
      "",
      body,
    ]),
    `--${b}--`,
    "",
  ].join("\r\n");
};

test("text part is used as is (CRLF normalized, trimmed)", async () => {
  assert.equal(
    await textOfSource(
      mime([
        ["text/plain", "Hello\r\n\r\nPat"],
        ["text/html", "<p>other</p>"],
      ]),
    ),
    "Hello\n\nPat",
  );
});

test("HTML-only mail is converted to text", async () => {
  const src = [
    "From: a@example.com",
    "Subject: s",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Hello <b>Pat</b>, can you reply?</p>",
  ].join("\r\n");
  assert.equal(await textOfSource(src), "Hello Pat, can you reply?");
});

test("a blank text part (as in drafts Mail saves) falls back to the HTML part", async () => {
  assert.equal(
    await textOfSource(
      mime([
        ["text/plain", "\n"],
        ["text/html", "<div>Draft text</div><div>second line</div>"],
      ]),
    ),
    "Draft text\nsecond line",
  );
});

test("Mail's draft wrapper (whole body in one quote block) is unwrapped once", async () => {
  const html =
    '<div><blockquote type="cite"><div>My note</div><div><br></div><div>Original line</div></blockquote></div>';
  assert.equal(
    await textOfSource(
      mime([
        ["text/plain", ""],
        ["text/html", html],
      ]),
    ),
    "My note\n\nOriginal line",
  );
});

test("a real quote inside a normal mail is kept", async () => {
  const text = "Sounds good.\n\nOn Mon, Ann wrote:\n> Can we meet?\n> Thanks";
  assert.equal(await textOfSource(mime([["text/plain", text]])), text);
});

test("splitBody: Mail matches the rest of the filter, the server matches the text", () => {
  assert.deepEqual(splitBody({ body: "x", unread: true }), {
    base: { unread: true },
    body: { body: "x" },
  });
  assert.deepEqual(
    splitBody({ query: "q", query_in_body: true, since: "2026-01-01" }),
    {
      base: { since: "2026-01-01" },
      body: { query: "q" },
    },
  );
  assert.deepEqual(
    splitBody({ query: "q" }),
    { base: { query: "q" }, body: null },
    "query alone stays with Mail",
  );
});
