export function computeStats(values) {
  if (!Array.isArray(values) || values.some((value) => !Number.isFinite(value))) {
    throw new TypeError("values must be an array of finite numbers");
  }

  if (values.length === 0) {
    return { count: 0, sum: 0, min: null, max: null, avg: 0 };
  }

  const sum = values.reduce((total, value) => total + value, 0);
  const count = values.length;

  return {
    count,
    sum,
    min: Math.min(...values),
    max: Math.max(...values),
    avg: Math.round((sum / count) * 100) / 100,
  };
}
