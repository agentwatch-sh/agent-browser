// C13, the calls: a request body is strict UTF-8 with no byte order mark and no key twice; the repeat of a submit
// compares the canonical JSON of its params.

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** A body of 16 KiB can nest about 8000 levels, and canonicalJson and structuredClone recurse. */
export const MAX_DEPTH = 32;

export function strictJson(bytes: Uint8Array): unknown | null {
  let text: string;
  try { text = utf8.decode(bytes); } catch { return null; }
  if (text.charCodeAt(0) === 0xfeff) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  return shapeFits(text) ? value : null;
}

/** JSON.parse keeps the last of two equal keys and says nothing. Only for a text that JSON.parse took. */
function shapeFits(text: string): boolean {
  const stack: (Set<string> | null)[] = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const top = stack[stack.length - 1];
      if (expectKey && top) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (top.has(key)) return false;
        top.add(key);
      }
      expectKey = false;
      i = j;
    } else if (c === "{" || c === "[") {
      stack.push(c === "{" ? new Set() : null);
      if (stack.length > MAX_DEPTH) return false;
      expectKey = c === "{";
    }
    else if (c === "}" || c === "]") { stack.pop(); expectKey = false; }
    else if (c === ",") expectKey = stack[stack.length - 1] !== null && stack.length > 0;
    else if (c === ":") expectKey = false;
  }
  return true;
}

/** The keys sort by UTF-16 code units: the stored digests depend on this order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}
