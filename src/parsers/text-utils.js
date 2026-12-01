// Small helpers shared by parsers that need to tolerate noisy OCR output.

export function lettersOnly(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return prev[b.length];
}

// Strip OCR junk (stray symbols, dangling separators) from a captured value.
export function cleanValue(value) {
  let v = String(value || "")
    .replace(/[=~—–_|«»<>"“”`^*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const isNoise = (token) => !/[A-Za-z0-9]/.test(token);
  let tokens = v.split(" ").filter((t) => t !== "");
  while (tokens.length && isNoise(tokens[0])) tokens.shift();
  while (tokens.length && isNoise(tokens[tokens.length - 1])) tokens.pop();
  v = tokens.join(" ");

  return v.replace(/^[:;.\-\s]+/, "").replace(/[:;\s]+$/, "").trim();
}

// Compare `value` against `candidates` (all strings are reduced to letters only).
// With `prefix: true` only the start of the value is compared, so trailing junk or
// neighbouring columns on the same OCR line do not hurt the match.
export function snapToCandidate(value, candidates, { maxRatio = 0.25, prefix = false } = {}) {
  const v = lettersOnly(value);
  if (!v) return null;

  let best = null;
  for (const candidate of candidates) {
    const c = lettersOnly(candidate);
    if (!c) continue;

    const slices = prefix
      ? [c.length - 1, c.length, c.length + 1].filter((n) => n > 0).map((n) => v.slice(0, n))
      : [v];

    for (const s of slices) {
      const ratio = levenshtein(s, c) / c.length;
      if (ratio > maxRatio) continue;
      if (!best || ratio < best.ratio || (ratio === best.ratio && c.length > best.length)) {
        best = { candidate, ratio, length: c.length };
      }
    }
  }
  return best ? best.candidate : null;
}
