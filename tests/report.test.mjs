import test from "node:test";
import assert from "node:assert/strict";
import { buildSummaryReport } from "../src/report.mjs";

test("buildSummaryReport integrates mathUtils and textUtils", () => {
  const report = buildSummaryReport({
    title: "Relatório Final: Swarm 2026!",
    body: "Agente rápido, agente seguro. Swarm agente!",
    scores: [8, 9, 10],
  });

  assert.deepEqual(report, {
    slug: "relatorio-final-swarm-2026",
    totalWords: 6,
    topWord: "agente",
    stats: {
      count: 3,
      sum: 27,
      min: 8,
      max: 10,
      avg: 9,
    },
  });
});

test("buildSummaryReport breaks ties alphabetically and handles empty body/scores", () => {
  const tied = buildSummaryReport({
    title: "Empate",
    body: "zebra alfa zebra alfa",
    scores: [],
  });
  assert.equal(tied.topWord, "alfa");
  assert.equal(tied.totalWords, 4);
  assert.equal(tied.stats.count, 0);

  const empty = buildSummaryReport({
    title: "Vazio",
    body: "   ",
    scores: [5],
  });
  assert.equal(empty.topWord, null);
  assert.equal(empty.totalWords, 0);
});
