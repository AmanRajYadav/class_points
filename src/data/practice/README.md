# Roz ka Practice: the question bank

One file per chapter: `ch00.json` (Basics), `ch01.json` ... `ch14.json`. The
number in the file name decides which chapter the file is downloaded for; each
file is its own small download, fetched the first time its chapter is opened.

A file is a JSON list of items (or `{ "items": [...] }`) in the shared contract
(`src/lib/practice/types.ts`, the same one the live quiz Worker uses):

- `mcq`: `options` (4), `answer` 0-3
- `tf`: `answer` true / false
- `match`: `pairs` (4 or 5 `[left, right]`, no two cards alike)
- `fill`: one blank `____` in the prompt; `answer` plus `accept` (other spellings).
  Numbers are marked by value too, so `\frac{1}{2}` also takes 1/2, 0.5 and 2/4.
- `error`: `steps` (4-6), `wrongStep`, `fix`
- `order`: `steps` in the right order (the game shuffles them)

Maths goes between `$...$` (KaTeX); fractions are `\frac{a}{b}`, never ÷ or a/b.
In JSON every backslash is doubled: `"$\\frac{1}{2}$"`.

How lessons are made: items are grouped by `unit` (in the order units first
appear), sorted by `difficulty`, cut into lessons of 8 to 10, and dealt so the
types alternate. A lesson's id is `ch<chapter>-<unit slug>-<n>`, and progress on
the phone is kept by that id, so renaming a unit starts its lessons afresh.

Before shipping: `npm run check:practice` (contract, KaTeX, single backslashes,
duplicate ids). Pass a daily quiz file as an argument to check it too.
