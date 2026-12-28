export function normalizeGlob(pattern: string): string {
  let normalized = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (normalized.endsWith("/")) normalized = `${normalized}**`;
  return normalized;
}

function escapeRegex(char: string): string {
  return /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

export function globToRegExp(pattern: string): RegExp {
  const glob = normalizeGlob(pattern);
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i] ?? "";
    if (char === "*") {
      if (glob[i + 1] === "*") {
        i += 1;
        if (glob[i + 1] === "/") {
          i += 1;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (char === "?") {
      out += "[^/]";
    } else {
      out += escapeRegex(char);
    }
  }
  return new RegExp(`^${out}$`);
}

export function pathMatchesTouches(path: string, touches: readonly string[]): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  return touches.some((touch) => globToRegExp(touch).test(normalized));
}

export function staticPrefix(pattern: string): string {
  const glob = normalizeGlob(pattern);
  const wildcard = glob.search(/[*?[{]/);
  if (wildcard < 0) return glob;
  return glob.slice(0, wildcard);
}

export function prefixOverlap(a: string, b: string): boolean {
  if (a === "" || b === "") return true;
  if (a === b) return true;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (!long.startsWith(short)) return false;
  if (short.endsWith("/")) return true;
  return long[short.length] === "/";
}

export function touchesOverlap(a: readonly string[], b: readonly string[]): boolean {
  for (const left of a) {
    for (const right of b) {
      if (prefixOverlap(staticPrefix(left), staticPrefix(right))) return true;
    }
  }
  return false;
}

export function findOverlap(
  touches: readonly string[],
  others: readonly { readonly id: string; readonly touches: readonly string[] }[],
): { readonly id: string; readonly a: string; readonly b: string } | null {
  for (const other of others) {
    for (const left of touches) {
      for (const right of other.touches) {
        if (prefixOverlap(staticPrefix(left), staticPrefix(right))) {
          return { id: other.id, a: left, b: right };
        }
      }
    }
  }
  return null;
}

/**
 * Extract a spec file path from a --spec string like "docs/PRD.md — section Auth".
 * Returns null for free-text specs (ad-hoc bug reports like "user error report: ..."):
 * only a path-like first segment (contains a separator or a file extension) counts,
 * or an explicit "file:" prefix. An explicit "text:" prefix forces free text.
 */
export function splitSpec(spec: string): { readonly path: string | null } {
  const trimmed = spec.trim();
  if (trimmed === "") return { path: null };
  const filePrefix = /^file:\s*(\S+)/i.exec(trimmed);
  if (filePrefix) return { path: (filePrefix[1] ?? "").replace(/^["'`]|["'`]$/g, "") || null };
  if (/^text:\s*/i.test(trimmed)) return { path: null };
  const first = (trimmed.split(/\s+[—–]\s+/)[0] ?? "").trim();
  const cleaned = first.replace(/^["'`]|["'`]$/g, "");
  if (cleaned === "" || /\s/.test(cleaned)) return { path: null };
  const pathLike = /[\\/]/.test(cleaned) || /\.[A-Za-z0-9]{1,10}$/.test(cleaned);
  return { path: pathLike ? cleaned : null };
}
