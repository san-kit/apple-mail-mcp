// Unit tests for dist/markdown.js: Markdown → plain text + style runs (1-based, inclusive, UTF-16).
// Run: node --test test/unit/markdown.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  encodeRuns,
  markdownToRich,
  parseInline,
} from "../../dist/markdown.js";

const GRAY = [26214, 26214, 26214];
const RULE = "─".repeat(20);

/** The text each run styles, with its style. */
const styled = (r) =>
  r.runs.map((x) => ({
    text: r.text.slice(x.start - 1, x.end),
    ...(x.font ? { font: x.font } : {}),
    ...(x.size ? { size: x.size } : {}),
    ...(x.color ? { color: x.color } : {}),
  }));

/** Runs must index the plain text: inside it, ordered, non-overlapping, non-empty. */
function assertRunsValid(r) {
  let prevEnd = 0;
  for (const x of r.runs) {
    assert.ok(
      Number.isInteger(x.start) && Number.isInteger(x.end),
      "integer offsets",
    );
    assert.ok(x.start >= 1, `start ${x.start} >= 1`);
    assert.ok(x.end >= x.start, `end ${x.end} >= start ${x.start}`);
    assert.ok(
      x.end <= r.text.length,
      `end ${x.end} <= length ${r.text.length}`,
    );
    assert.ok(
      x.start > prevEnd,
      `run ${x.start}-${x.end} overlaps the previous one (ended ${prevEnd})`,
    );
    assert.ok(x.font || x.size || x.color, "every run styles something");
    prevEnd = x.end;
  }
}

// ---------------------------------------------------------------- headings

for (const [level, size] of [
  [1, 22],
  [2, 18],
  [3, 15],
  [4, 13],
  [5, 13],
  [6, 13],
])
  test(`heading h${level}: bold, size ${size}, marks removed`, () => {
    const r = markdownToRich(`${"#".repeat(level)} Heading text`);
    assert.equal(r.text, "Heading text");
    assert.deepEqual(styled(r), [
      { text: "Heading text", font: "Helvetica-Bold", size },
    ]);
  });

test("heading: closing #s are removed", () => {
  assert.equal(markdownToRich("## Title ##").text, "Title");
});

test("heading: no space after # is not a heading", () => {
  const r = markdownToRich("#hashtag");
  assert.equal(r.text, "#hashtag");
  assert.equal(r.runs.length, 0);
});

test("heading: seven #s is not a heading", () => {
  const r = markdownToRich("####### seven");
  assert.equal(r.text, "####### seven");
  assert.equal(r.runs.length, 0);
});

test("heading: inline italic inside a heading becomes bold-oblique at heading size", () => {
  assert.deepEqual(styled(markdownToRich("## A *b*")), [
    { text: "A ", font: "Helvetica-Bold", size: 18 },
    { text: "b", font: "Helvetica-BoldOblique", size: 18 },
  ]);
});

test("heading: same-style pieces are merged into one run", () => {
  const r = markdownToRich("# **A** B");
  assert.equal(r.text, "A B");
  assert.deepEqual(r.runs, [
    { start: 1, end: 3, font: "Helvetica-Bold", size: 22, color: undefined },
  ]);
});

// ---------------------------------------------------------------- inline styles

for (const [md, text, pieces] of [
  ["**bold**", "bold", [{ text: "bold", font: "Helvetica-Bold" }]],
  ["__bold__", "bold", [{ text: "bold", font: "Helvetica-Bold" }]],
  ["*it*", "it", [{ text: "it", font: "Helvetica-Oblique" }]],
  ["_it_", "it", [{ text: "it", font: "Helvetica-Oblique" }]],
  ["***both***", "both", [{ text: "both", font: "Helvetica-BoldOblique" }]],
  ["___both___", "both", [{ text: "both", font: "Helvetica-BoldOblique" }]],
  [
    "**a *b***",
    "a b",
    [
      { text: "a ", font: "Helvetica-Bold" },
      { text: "b", font: "Helvetica-BoldOblique" },
    ],
  ],
  ["x **y** z", "x y z", [{ text: "y", font: "Helvetica-Bold" }]],
  [
    "**a**, *b*",
    "a, b",
    [
      { text: "a", font: "Helvetica-Bold" },
      { text: "b", font: "Helvetica-Oblique" },
    ],
  ],
  ["`code`", "code", [{ text: "code", font: "Menlo-Regular" }]],
  ["**`x`**", "x", [{ text: "x", font: "Menlo-Bold" }]],
  [
    "`*not italic*`",
    "*not italic*",
    [{ text: "*not italic*", font: "Menlo-Regular" }],
  ],
  ["`unclosed code", "`unclosed code", []],
  ["a * b*", "a * b*", []],
  ["file_name_v2.txt", "file_name_v2.txt", []],
  ["_no closing", "_no closing", []],
  ["*a", "*a", []],
  ["~~gone~~ stays", "gone stays", []],
])
  test(`inline ${JSON.stringify(md)} → ${JSON.stringify(text)}`, () => {
    const r = markdownToRich(md);
    assert.equal(r.text, text);
    assert.deepEqual(styled(r), pieces);
  });

test("parseInline returns styled segments in order", () => {
  assert.deepEqual(parseInline("a **b** c"), [
    { text: "a ", bold: false, italic: false },
    { text: "b", bold: true, italic: false },
    { text: " c", bold: false, italic: false },
  ]);
});

test("parseInline marks code segments", () => {
  assert.deepEqual(parseInline("`x`"), [
    { text: "x", bold: false, italic: false, code: true },
  ]);
});

test("parseInline of empty text is empty", () => {
  assert.deepEqual(parseInline(""), []);
});

// ---------------------------------------------------------------- links

for (const [md, text] of [
  ["[site](https://a.example)", "site (https://a.example)"],
  ['[site](https://a.example "Title")', "site (https://a.example)"],
  ["[https://a.example](https://a.example)", "https://a.example"],
  ["<https://a.example/x?y=1>", "https://a.example/x?y=1"],
  ["<mailto:pat@example.com>", "mailto:pat@example.com"],
  [
    "see [docs](https://a.example/docs) now",
    "see docs (https://a.example/docs) now",
  ],
  ["[not a link] (https://a.example)", "[not a link] (https://a.example)"],
])
  test(`link ${JSON.stringify(md)} → ${JSON.stringify(text)}`, () => {
    assert.equal(markdownToRich(md).text, text);
  });

test("link inside bold: label and url are both bold (one merged run)", () => {
  const r = markdownToRich("**[bold link](https://a.example)**");
  assert.equal(r.text, "bold link (https://a.example)");
  assert.deepEqual(styled(r), [
    { text: "bold link (https://a.example)", font: "Helvetica-Bold" },
  ]);
});

// ---------------------------------------------------------------- escapes

for (const [md, text] of [
  ["\\*a\\* \\_b\\_", "*a* _b_"],
  ["\\[c\\] \\(d\\)", "[c] (d)"],
  ["\\`e\\`", "`e`"],
  ["\\# not heading", "# not heading"],
  ["\\- not a list", "- not a list"],
  ["a \\\\ b", "a \\ b"],
  ["C:\\Users\\pat", "C:\\Users\\pat"],
  ["50\\% off", "50\\% off"],
])
  test(`escape ${JSON.stringify(md)} → ${JSON.stringify(text)} (no styling)`, () => {
    const r = markdownToRich(md);
    assert.equal(r.text, text);
    assert.equal(r.runs.length, 0);
  });

// ---------------------------------------------------------------- code blocks

test("fenced code block: content is Menlo, fences removed, markup kept literally", () => {
  const r = markdownToRich("```js\nconst a = *b*;\n```\nafter");
  assert.equal(r.text, "const a = *b*;\nafter");
  assert.deepEqual(styled(r), [
    { text: "const a = *b*;", font: "Menlo-Regular" },
  ]);
});

test("fenced code block: headings and lists inside are not interpreted", () => {
  const r = markdownToRich("```\n# not heading\n- not list\n```");
  assert.equal(r.text, "# not heading\n- not list\n");
  assert.deepEqual(
    styled(r).map((x) => x.font),
    ["Menlo-Regular", "Menlo-Regular"],
  );
});

test("fenced code block: an unclosed fence makes the rest code", () => {
  const r = markdownToRich("before\n```\na\n**b**");
  assert.equal(r.text, "before\na\n**b**");
  assert.deepEqual(styled(r), [
    { text: "a", font: "Menlo-Regular" },
    { text: "**b**", font: "Menlo-Regular" },
  ]);
});

test("fenced code block: an indented fence also counts", () => {
  assert.equal(markdownToRich("  ```\nx\n  ```").text, "x\n");
});

// ---------------------------------------------------------------- quotes

test("quote: gray text without the >", () => {
  assert.deepEqual(styled(markdownToRich("> quoted text")), [
    { text: "quoted text", color: GRAY },
  ]);
});

test("quote: works without a space and when indented", () => {
  assert.equal(markdownToRich(">tight").text, "tight");
  assert.equal(markdownToRich("  > indented").text, "indented");
});

test("quote: inline bold keeps the gray colour", () => {
  assert.deepEqual(styled(markdownToRich("> **bold** rest")), [
    { text: "bold", font: "Helvetica-Bold", color: GRAY },
    { text: " rest", color: GRAY },
  ]);
});

// ---------------------------------------------------------------- lists

test("unordered lists: -, * and + become bullets", () => {
  const r = markdownToRich("- a\n* b\n+ c");
  assert.equal(r.text, "• a\n• b\n• c");
  assert.equal(r.runs.length, 0, "bullets are not styled");
});

test("nested list keeps its indentation", () => {
  assert.equal(
    markdownToRich("- top\n  - nested\n    - deeper").text,
    "• top\n  • nested\n    • deeper",
  );
});

test("list indentation is capped at 8 spaces", () => {
  assert.equal(
    markdownToRich(`${" ".repeat(12)}- deep`).text,
    `${" ".repeat(8)}• deep`,
  );
});

test("list item with bold: offsets account for the bullet", () => {
  const r = markdownToRich("- **bold** item");
  assert.equal(r.text, "• bold item");
  assert.deepEqual(r.runs, [
    {
      start: 3,
      end: 6,
      font: "Helvetica-Bold",
      size: undefined,
      color: undefined,
    },
  ]);
});

test("ordered lists are kept as written", () => {
  const r = markdownToRich("1. one\n2. two\n10. ten");
  assert.equal(r.text, "1. one\n2. two\n10. ten");
  assert.equal(r.runs.length, 0);
});

test("a dash without a space is not a list", () => {
  assert.equal(markdownToRich("-not a list").text, "-not a list");
});

// ---------------------------------------------------------------- rules

for (const md of ["---", "***", "___", "- - -", " * * * ", "-----"])
  test(`horizontal rule ${JSON.stringify(md)}`, () => {
    assert.deepEqual(styled(markdownToRich(md)), [{ text: RULE, color: GRAY }]);
  });

test("two dashes are not a rule", () => {
  const r = markdownToRich("--");
  assert.equal(r.text, "--");
  assert.equal(r.runs.length, 0);
});

// ---------------------------------------------------------------- whole documents

test("mixed document: exact text and styles", () => {
  const md = [
    "# Weekly update",
    "",
    "Hi **team**, quick *notes*:",
    "- shipped `v2`",
    "- see [the plan](https://a.example/plan)",
    "> please review",
    "---",
    "Thanks",
  ].join("\n");
  const r = markdownToRich(md);
  assert.equal(
    r.text,
    [
      "Weekly update",
      "",
      "Hi team, quick notes:",
      "• shipped v2",
      "• see the plan (https://a.example/plan)",
      "please review",
      RULE,
      "Thanks",
    ].join("\n"),
  );
  assert.deepEqual(styled(r), [
    { text: "Weekly update", font: "Helvetica-Bold", size: 22 },
    { text: "team", font: "Helvetica-Bold" },
    { text: "notes", font: "Helvetica-Oblique" },
    { text: "v2", font: "Menlo-Regular" },
    { text: "please review", color: GRAY },
    { text: RULE, color: GRAY },
  ]);
  assertRunsValid(r);
});

test("empty input → empty text, no runs", () => {
  assert.deepEqual(markdownToRich(""), { text: "", runs: [] });
});

test("plain text is untouched (no runs)", () => {
  const plain =
    "Hello Pat,\n\nThanks for the update. Prices are 5 * 3 = 15.\nBest,\nAlex";
  assert.deepEqual(markdownToRich(plain), { text: plain, runs: [] });
});

test("CRLF and CR line endings become \\n", () => {
  assert.equal(markdownToRich("a\r\nb\rc").text, "a\nb\nc");
});

test("a trailing newline is kept", () => {
  assert.equal(markdownToRich("a\n").text, "a\n");
});

// ---------------------------------------------------------------- UTF-16 offsets

test("emoji before styles: runs index the exact words (UTF-16 code units)", () => {
  const r = markdownToRich("👋🏽 **hi** 🇩🇪 *ok* `x` 😀");
  assert.equal(r.text, "👋🏽 hi 🇩🇪 ok x 😀");
  assert.deepEqual(styled(r), [
    { text: "hi", font: "Helvetica-Bold" },
    { text: "ok", font: "Helvetica-Oblique" },
    { text: "x", font: "Menlo-Regular" },
  ]);
  assert.equal(r.runs[0].start, 6, "👋🏽 is 4 code units, then a space");
});

test("emoji inside a styled run are covered completely", () => {
  const r = markdownToRich("# 🎉 Party");
  assert.deepEqual(
    r.runs.map((x) => [x.start, x.end]),
    [[1, 8]],
  );
  assert.equal(r.text.slice(r.runs[0].start - 1, r.runs[0].end), "🎉 Party");
});

test("CJK and accents styled correctly", () => {
  assert.deepEqual(styled(markdownToRich("Résumé **日本語** ok")), [
    { text: "日本語", font: "Helvetica-Bold" },
  ]);
});

for (const [name, md] of [
  ["emoji-heavy", "😀 **a** 😀 *b* 😀 `c` 😀\n> 🧪 quote\n- 🍕 **pizza**"],
  [
    "many lines",
    Array.from({ length: 30 }, (_, i) => `- item **${i}** with *x*`).join("\n"),
  ],
  ["code + headings", "# A\n```\ncode\n```\n## B *c*\n---"],
  ["unbalanced markup", "**a *b `c ~~d [e](f"],
  ["escapes everywhere", "\\*\\*x\\*\\* **y** \\_z\\_"],
])
  test(`runs stay inside the text and never overlap: ${name}`, () => {
    assertRunsValid(markdownToRich(md));
  });

// ---------------------------------------------------------------- encodeRuns

test("encodeRuns: font + size, empty colour fields", () => {
  assert.deepEqual(
    encodeRuns([{ start: 1, end: 5, font: "Helvetica-Bold", size: 22 }]),
    ["1|5|Helvetica-Bold|22|||"],
  );
});

test("encodeRuns: colour only", () => {
  assert.deepEqual(encodeRuns([{ start: 3, end: 9, color: GRAY }]), [
    "3|9|||26214|26214|26214",
  ]);
});

test("encodeRuns: offset shifts start and end (e.g. after a greeting already in the body)", () => {
  assert.deepEqual(
    encodeRuns([{ start: 1, end: 2, font: "Menlo-Regular" }], 10),
    ["11|12|Menlo-Regular||||"],
  );
});

test("encodeRuns: empty list → empty list; order preserved", () => {
  assert.deepEqual(encodeRuns([]), []);
  assert.deepEqual(encodeRuns(markdownToRich("**a** *b*").runs), [
    "1|1|Helvetica-Bold||||",
    "3|3|Helvetica-Oblique||||",
  ]);
});

test("encodeRuns: every encoded run has 7 fields", () => {
  for (const s of encodeRuns(markdownToRich("# H\n> q\n`c` **b**").runs))
    assert.equal(s.split("|").length, 7, s);
});
