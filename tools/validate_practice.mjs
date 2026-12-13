#!/usr/bin/env node
// Checks the Roz ka Practice bank before it ships: node tools/validate_practice.mjs
//
// Every file in src/data/practice/*.json (and the daily sample) must follow the
// shared item contract, and every string must draw in KaTeX without an error.
// The usual way to break a file: one backslash instead of two in JSON. "\frac"
// arrives as a form feed + "rac", "\tan" as a tab + "an", "\times" as a tab +
// "imes". Those are caught here as control characters.
//
// Exit code 1 if anything is wrong, with one line per problem.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import katex from "katex";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// PRACTICE_DIR checks a bank before it is copied in, e.g. PRACTICE_DIR=F:/fluence-practice-content/bank
const dir = process.env.PRACTICE_DIR ? path.resolve(process.env.PRACTICE_DIR) : path.join(root, "src/data/practice");
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => path.join(dir, f)) : [];
const sample = path.join(root, "src/data/practice_daily_sample.json");
const extra = process.argv.slice(2).map((f) => path.resolve(f));

const problems = [];
const ids = new Map();
let count = 0;

const bad = (where, what) => problems.push(`${where}: ${what}`);

function checkText(where, s) {
  if (typeof s !== "string" || !s.trim()) return bad(where, "empty or not text");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(s)) bad(where, `control character (a single backslash in JSON?): ${JSON.stringify(s)}`);
  if (/÷/.test(s)) bad(where, "uses ÷: write a fraction \\frac{a}{b}");
  const parts = s.split("$");
  if (parts.length % 2 === 0) bad(where, `odd number of $ signs: ${s}`);
  for (let i = 1; i < parts.length; i += 2) {
    const tex = parts[i];
    if (/\d\s*\/\s*\d/.test(tex)) bad(where, `a/b inside maths: use \\frac{a}{b}: $${tex}$`);
    try {
      katex.renderToString(tex, { throwOnError: true, strict: "ignore" });
    } catch (e) {
      bad(where, `KaTeX cannot draw $${tex}$: ${String(e.message).split("\n")[0]}`);
    }
  }
  for (let i = 0; i < parts.length; i += 2) {
    if (/\\(frac|sqrt|times|sin|cos|tan|circ|theta)/.test(parts[i])) bad(where, `maths outside $...$: ${parts[i].trim()}`);
  }
}

function checkItem(where, it, { dailyOnly = false } = {}) {
  count++;
  const w = `${where} ${it?.id ?? "(no id)"}`;
  if (!it || typeof it !== "object") return bad(where, "not an object");
  for (const k of ["id", "chapterName", "unit", "concept", "type", "prompt", "explain"]) {
    if (typeof it[k] !== "string" || !it[k].trim()) bad(w, `missing "${k}"`);
  }
  if (!Number.isInteger(it.chapter) || it.chapter < 0 || it.chapter > 14) bad(w, "chapter must be 0 to 14");
  if (![1, 2, 3].includes(it.difficulty)) bad(w, "difficulty must be 1, 2 or 3");
  if (ids.has(it.id)) bad(w, `id also used in ${ids.get(it.id)}`);
  ids.set(it.id, where);
  checkText(`${w} prompt`, it.prompt);
  checkText(`${w} explain`, it.explain);
  if (dailyOnly && !["mcq", "tf"].includes(it.type)) bad(w, "daily quiz items must be mcq or tf");

  switch (it.type) {
    case "mcq":
      if (!Array.isArray(it.options) || it.options.length !== 4) bad(w, "mcq needs exactly 4 options");
      else {
        it.options.forEach((o, i) => checkText(`${w} option ${i}`, o));
        if (new Set(it.options.map((o) => o.trim())).size !== it.options.length) bad(w, "two options are the same");
      }
      if (!Number.isInteger(it.answer) || it.answer < 0 || it.answer > 3) bad(w, "mcq answer must be 0 to 3");
      break;
    case "tf":
      if (typeof it.answer !== "boolean") bad(w, "tf answer must be true or false");
      break;
    case "match":
      if (!Array.isArray(it.pairs) || it.pairs.length < 4 || it.pairs.length > 5) bad(w, "match needs 4 or 5 pairs");
      else {
        it.pairs.forEach((p, i) => {
          if (!Array.isArray(p) || p.length !== 2) return bad(w, `pair ${i} is not [left, right]`);
          checkText(`${w} pair ${i} left`, p[0]);
          checkText(`${w} pair ${i} right`, p[1]);
        });
        if (new Set(it.pairs.map((p) => String(p[0]).trim())).size !== it.pairs.length) bad(w, "two left cards are the same");
        if (new Set(it.pairs.map((p) => String(p[1]).trim())).size !== it.pairs.length) bad(w, "two right cards are the same");
      }
      break;
    case "fill":
      if ((it.prompt.match(/_{3,}/g) ?? []).length !== 1) bad(w, "fill prompt needs exactly one blank ____");
      if (typeof it.answer !== "string" || !it.answer.trim()) bad(w, "fill needs an answer");
      if (it.accept !== undefined && !(Array.isArray(it.accept) && it.accept.every((a) => typeof a === "string"))) bad(w, "accept must be a list of strings");
      break;
    case "error":
      if (!Array.isArray(it.steps) || it.steps.length < 4 || it.steps.length > 6) bad(w, "error needs 4 to 6 steps");
      else it.steps.forEach((s, i) => checkText(`${w} step ${i}`, s));
      if (!Number.isInteger(it.wrongStep) || it.wrongStep < 0 || it.wrongStep >= (it.steps?.length ?? 0)) bad(w, "wrongStep out of range");
      checkText(`${w} fix`, it.fix);
      break;
    case "order":
      if (!Array.isArray(it.steps) || it.steps.length < 3 || it.steps.length > 7) bad(w, "order needs 3 to 7 steps");
      else {
        it.steps.forEach((s, i) => checkText(`${w} step ${i}`, s));
        if (new Set(it.steps.map((s) => s.trim())).size !== it.steps.length) bad(w, "two steps are the same");
      }
      break;
    default:
      bad(w, `unknown type "${it.type}"`);
  }
}

const read = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    bad(path.relative(root, file), `not valid JSON: ${e.message}`);
    return null;
  }
};

for (const file of files) {
  const data = read(file);
  if (data === null) continue;
  const items = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(items)) {
    bad(path.relative(root, file), "must be a list of items or { items: [...] }");
    continue;
  }
  const fileChapter = /ch(?:apter)?[\s_-]*(\d{1,2})[^/\\]*\.json$/i.exec(path.basename(file));
  items.forEach((it) => {
    checkItem(path.basename(file), it);
    // The app opens a file for the chapter in its name and keeps only that chapter's items.
    if (fileChapter && it && Number.isInteger(it.chapter) && it.chapter !== Number(fileChapter[1])) {
      bad(`${path.basename(file)} ${it.id}`, `chapter ${it.chapter} in a file for chapter ${Number(fileChapter[1])}: it would never be shown`);
    }
  });
}

for (const file of [sample, ...extra].filter((f) => fs.existsSync(f))) {
  const q = read(file);
  if (!q) continue;
  const where = path.basename(file);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.date ?? "")) bad(where, "date must be YYYY-MM-DD");
  if (!["Sarkanda", "Mangla", "Aarna", "all"].includes(q.centre)) bad(where, "centre must be Sarkanda, Mangla, Aarna or all");
  if (!["class", "revision"].includes(q.source)) bad(where, "source must be class or revision");
  checkText(`${where} title`, q.title);
  if (q.taught) checkText(`${where} taught`, q.taught);
  if (!Array.isArray(q.items) || q.items.length !== 10) bad(where, "a daily quiz has 10 items");
  (q.items ?? []).forEach((it) => checkItem(where, it, { dailyOnly: true }));
}

if (problems.length) {
  console.log(problems.join("\n"));
  console.log(`\n${problems.length} problem(s) in ${count} items.`);
  process.exit(1);
}
console.log(`OK: ${count} items in ${files.length} bank file(s) and the daily sample.`);
