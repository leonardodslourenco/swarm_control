import { computeStats } from "./mathUtils.mjs";
import { slugify, wordFrequency } from "./textUtils.mjs";

export function buildSummaryReport({ title, body, scores }) {
  const slug = slugify(title);
  const freq = wordFrequency(body);
  const totalWords = Object.values(freq).reduce((sum, count) => sum + count, 0);

  let topWord = null;
  if (totalWords > 0) {
    const entries = Object.entries(freq);
    entries.sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0].localeCompare(b[0]);
    });
    topWord = entries[0][0];
  }

  const stats = computeStats(scores);

  return {
    slug,
    totalWords,
    topWord,
    stats,
  };
}