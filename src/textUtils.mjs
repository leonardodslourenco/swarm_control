function normalizeText(text) {
  if (typeof text !== "string") {
    throw new TypeError("text must be a string");
  }

  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

export function slugify(text) {
  return normalizeText(text)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function wordFrequency(text) {
  const frequencies = {};
  const tokens = normalizeText(text).match(/[a-z0-9]+/g) || [];

  for (const token of tokens) {
    frequencies[token] = Object.prototype.hasOwnProperty.call(frequencies, token)
      ? frequencies[token] + 1
      : 1;
  }

  return frequencies;
}