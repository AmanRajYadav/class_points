# Roz ka Practice: the question bank

One file per chapter: `ch0.json` (Basics), `ch1.json` ... `ch14.json`. The
number in the file name decides which chapter the file is downloaded for; each
file is its own small download, fetched the first time its chapter is opened.
Every item's `chapter` must match its file's number (the validator checks).

These files are the full bank (13 Dec 2026): 1,390 items, Basics and all 14
chapters, copied as they are from `F:/fluence-practice-content/bank` after
every item was solved again by hand (reports `verify_ch*.md` there). To update
them, copy that folder's `ch*.json` over these and run the check below. Do not
run the bank's generators again (`_src/gen_ch*.mjs`, `_gen_ch*/`): they hold
the text from before the checks and would undo the fixes. Do not add a second
file for a chapter (`ch08.json` beside `ch8.json`): both would be loaded, and
their lessons would sit side by side.

A chapter appears on the practice path as soon as its file is here; a chapter
without a file shows "Jald aa raha hai".

A file is a JSON list of items (or `{ "items": [...] }`) in the shared contract
(`src/lib/practice/types.ts`, the same one the live quiz Worker uses):

- `mcq`: `options` (4), `answer` 0-3
- `tf`: `answer` true / false
- `match`: `pairs` (4 or 5 `[left, right]`, no two cards alike)
- `fill`: one blank `____` in the prompt; `answer` plus `accept` (other spellings).
  Numbers are marked by value: for `\frac{3}{4}` the game also takes 3/4, 0.75
  and 6/8, and for `14` it also takes √196. So a fill item cannot ask for "the
  fraction in lowest terms" or "the unsimplified form": use an mcq for those.
- `error`: `steps` (4-6), `wrongStep`, `fix`
- `order`: `steps` in the right order (the game shuffles them)

Maths goes between `$...$` (KaTeX); fractions are `\frac{a}{b}`, never ÷ or a/b.
In JSON every backslash is doubled: `"$\\frac{1}{2}$"`.

How lessons are made: items are grouped by `unit` (in the order units first
appear), sorted by `difficulty`, cut into lessons as close to 8-10 items as
whole lessons allow (11 or 12 stay one lesson, 14 is 7 + 7, 24 is 8 + 8 + 8),
and dealt so the types alternate. A lesson's id is `ch<chapter>-<unit slug>-<n>`, and progress on
the phone is kept by that id, so renaming a unit starts its lessons afresh.

Before shipping: `npm run check:practice` (contract, KaTeX, single backslashes,
duplicate ids). Pass a daily quiz file as an argument to check it too, and set
`PRACTICE_DIR` to check a bank folder before copying it in.
