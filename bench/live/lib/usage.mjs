// Usage accounting: raw keys exactly as the provider reports them, mapped to three guard
// buckets by case-insensitive substring. Keys that match no bucket are reported, never dropped.
import { TOKEN_CEILINGS } from './config.mjs';

// Order matters: cache-read is tested before input so "cachedInputTokens" is not also read as input.
export const BUCKET_RULES = [
  ['cacheRead', /cacheRead|cache_read|cached/i],
  ['input', /input|prompt/i],
  ['output', /output|completion/i],
];
export const bucketFor = (key) => BUCKET_RULES.find(([, re]) => re.test(key))?.[0] ?? null;

// Sum numeric fields only; non-numeric values are ignored (never stringified into totals).
export function addUsage(total, usage) {
  for (const [k, v] of Object.entries(usage ?? {})) {
    if (typeof v === 'number' && Number.isFinite(v)) total[k] = (total[k] ?? 0) + v;
  }
  return total;
}

export function bucketTotals(raw) {
  const buckets = { input: 0, cacheRead: 0, output: 0 };
  const mapping = {}, unmapped = {}, keysPerBucket = { input: [], cacheRead: [], output: [] };
  for (const [k, v] of Object.entries(raw)) {
    const b = bucketFor(k);
    if (!b) { unmapped[k] = v; continue; }
    mapping[k] = b; keysPerBucket[b].push(k); buckets[b] += v;
  }
  // A bucket whose key was never observed is unknown, not zero: say so instead of zero-filling.
  const unobservedBuckets = Object.keys(buckets).filter((b) => keysPerBucket[b].length === 0);
  return { buckets, mapping, keysPerBucket, unmapped, unobservedBuckets };
}

// Spend guard: main and compaction usage both cost real tokens, so both count against the ceilings.
export function sumRunUsage(records) {
  const main = {}, compaction = {};
  for (const r of records) { addUsage(main, r.usage); addUsage(compaction, r.compactionUsage); }
  const m = bucketTotals(main), c = bucketTotals(compaction);
  const buckets = Object.fromEntries(Object.keys(m.buckets).map((b) => [b, m.buckets[b] + c.buckets[b]]));
  // Unobserved = no key mapped to the bucket from either source (a compaction-only cacheRead is still observed).
  const unobservedBuckets = Object.keys(buckets).filter((b) => m.keysPerBucket[b].length + c.keysPerBucket[b].length === 0);
  return { raw: main, compactionRaw: compaction, buckets, mapping: m.mapping, compactionMapping: c.mapping, unmapped: { ...m.unmapped, ...c.unmapped }, unobservedBuckets };
}

export function checkCeilings(buckets, ceilings = TOKEN_CEILINGS) {
  const exceeded = Object.keys(ceilings).filter((b) => (buckets[b] ?? 0) > ceilings[b]);
  const headroom = Object.fromEntries(Object.keys(ceilings).map((b) => [b, ceilings[b] - (buckets[b] ?? 0)]));
  return { ok: exceeded.length === 0, exceeded, headroom };
}
