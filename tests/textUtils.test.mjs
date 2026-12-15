import test from "node:test";
import assert from "node:assert/strict";
import { slugify, wordFrequency } from "../src/textUtils.mjs";

test("slugify normalizes accents, punctuation, and whitespace", () => {
  assert.equal(slugify("Olá, Mundo 2026!"), "ola-mundo-2026");
  assert.equal(slugify("  ---Ação & Reação---  "), "acao-reacao");
  assert.equal(slugify(""), "");
});

test("wordFrequency counts normalized words", () => {
  assert.deepEqual(wordFrequency("Ação, ação! Teste 123 teste."), {
    acao: 2,
    teste: 2,
    123: 1,
  });
  assert.deepEqual(wordFrequency("   !!!   "), {});
});

test("textUtils throws TypeError for non-string input", () => {
  assert.throws(() => slugify(123), TypeError);
  assert.throws(() => wordFrequency(null), TypeError);
});
