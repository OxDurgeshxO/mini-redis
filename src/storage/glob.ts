/** Redis glob match: * ? [abc] [a-z] [^a] and backslash escapes. Never backtracks exponentially. */
export function globMatch(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let starP = -1;
  let starT = 0;
  while (t < text.length) {
    if (pattern[p] === "*") {
      starP = ++p;
      starT = t;
      continue;
    }
    const next = p < pattern.length ? matchOne(pattern, p, text[t]) : -1;
    if (next !== -1) {
      p = next;
      t++;
    } else if (starP !== -1) {
      p = starP;
      t = ++starT;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p >= pattern.length;
}

/** Returns the pattern position after a match, or -1. */
function matchOne(pattern: string, p: number, ch: string): number {
  if (pattern[p] === "?") return p + 1;
  if (pattern[p] === "\\" && p + 1 < pattern.length) return pattern[p + 1] === ch ? p + 2 : -1;
  if (pattern[p] !== "[") return pattern[p] === ch ? p + 1 : -1;
  p++;
  const negate = pattern[p] === "^";
  if (negate) p++;
  let hit = false;
  while (p < pattern.length && pattern[p] !== "]") {
    if (pattern[p] === "\\" && p + 1 < pattern.length) p++;
    let low = pattern[p];
    let high = low;
    if (pattern[p + 1] === "-" && p + 2 < pattern.length && pattern[p + 2] !== "]") {
      high = pattern[p + 2];
      p += 2;
    }
    if (low > high) [low, high] = [high, low];
    if (ch >= low && ch <= high) hit = true;
    p++;
  }
  return hit !== negate ? p + 1 : -1;
}
