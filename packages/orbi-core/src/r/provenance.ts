/**
 * SOV-0C — CLAIM PROVENANCE. Defense in depth behind the context firewall: if content that must not reach R (another Project's detail) ever does, and the
 * model repeats one of its DISTINCTIVE literal values, the validator can still tell that value is supported ONLY by forbidden context and keep it out of
 * canonical state.
 *
 * Deterministic and pure. Works on structured literal "atoms" (identifiers, filenames, paths, versions, hosts, ticket ids, hyphenated/underscored values),
 * never on a benchmark phrase. It is NOT a semantic-paraphrase detector: "western European region" for "eu-west" is not caught here (documented limitation);
 * the firewall, which never supplies the sibling detail in normal operation, is the primary defense.
 */

export type AtomClass = "URL" | "PATH" | "VERSION" | "HOST_OR_FILE" | "COMPOUND" | "IDENTIFIER" | "HASH" | "PORT" | "DATE";

export interface Atom { value: string; cls: AtomClass }
/** A piece of context that must NOT support a claim (a sibling Project's item, an out-of-scope Resource, ...). Only ref/projectId are ever logged, never the text. */
export interface ForbiddenSource { ref: string; projectId?: string; text: string }

const PATTERNS: readonly [AtomClass, RegExp][] = [
  ["URL", /\bhttps?:\/\/[^\s'"<>)\]]+/gi],
  ["PATH", /(?<![\w])(?:\.{0,2}\/)?[\w.-]+(?:\/[\w.-]+)+/g],
  ["VERSION", /\bv\d+(?:\.\d+)+(?:-[a-z0-9.]+)?\b|\b\d+\.\d+\.\d+(?:-[a-z0-9.]+)?\b/gi],
  ["DATE", /\b\d{4}-\d{2}-\d{2}\b/g],
  ["HOST_OR_FILE", /\b[a-z0-9][a-z0-9_-]*(?:\.[a-z0-9_-]+)+\b/gi],
  // A separator inside a word is what makes a value specific: eu-west, us-east-1, release-prod, ENV_NAME, PAY-481. Splitting it into generic words would destroy that.
  ["COMPOUND", /\b[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+\b/gi],
  ["IDENTIFIER", /\b[a-z]+(?:[A-Z][a-z0-9]+)+\b|\b(?:[A-Z][a-z0-9]+){2,}\b/g],
  ["HASH", /\b[0-9a-f]{7,40}\b/gi],
  ["PORT", /(?:\bport\s+|:)(\d{2,5})\b/gi],
];

const trimAtom = (s: string): string => s.replace(/^[`'"([{<]+|[`'"\])}>.,;:!?]+$/g, "").toLowerCase();

const keep = (cls: AtomClass, v: string): boolean => {
  if (v.length < 4) return false;
  if (cls === "PATH") return v.split("/").filter(Boolean).length >= 3 || v.includes(".") || v.split("/").some((seg) => seg.length >= 6);
  if (cls === "HOST_OR_FILE") return /[a-z]/.test(v) && v.length >= 5 && v.split(".").every((seg) => seg.length > 0);
  if (cls === "HASH") return /\d/.test(v) && /[a-f]/.test(v);
  return true;
};

/** Distinctive literal atoms in a text, normalized (lower-case, quotes and end punctuation stripped, internal structure kept). Generic words are never atoms; nor are bare small numbers. */
export function extractSalientAtoms(text: string): Atom[] {
  const seen = new Map<string, Atom>();
  for (const [cls, re] of PATTERNS) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags))) {
      const v = trimAtom(cls === "PORT" ? (m[1] ?? m[0]) : m[0]);
      if (keep(cls, v) || (cls === "PORT" && /^\d{2,5}$/.test(v))) if (!seen.has(v)) seen.set(v, { value: v, cls });
    }
  }
  return [...seen.values()];
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const boundaryRegex = (atom: string): RegExp => new RegExp(`(?<![a-z0-9_-])${esc(atom)}(?![a-z0-9_-])`, "i");
/** True when the atom occurs as a whole token (not as part of a longer value such as us-east-1 for us-east). */
export const containsAtom = (text: string, atom: string): boolean => boundaryRegex(atom).test(text);

/** Non-cryptographic 53-bit fingerprint (cyrb53): enough to correlate a finding with a source without persisting the value. */
export function fingerprint(atom: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < atom.length; i++) { const c = atom.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

export interface ForbiddenAtom { atom: Atom; ref: string; projectId?: string }
export interface ProvenanceIndex {
  /** Atoms present in forbidden context and supported by NO allowed context (nor by the person's own words). */
  forbiddenOnly: ForbiddenAtom[];
  /** How many forbidden atoms were legitimately supported (so the override is observable). */
  supportedOverlap: number;
}

/**
 * ALLOWED support = the person's words + in-scope context (current Project, Need, Person state, verified Evidence, authorized Resources).
 * A forbidden atom is suspicious only when it is not also in allowed support; legitimate overlap is never rejected merely because a sibling also has it.
 */
export function buildProvenanceIndex(allowedTexts: readonly string[], forbidden: readonly ForbiddenSource[]): ProvenanceIndex {
  const allowed = allowedTexts.join(" \n ").toLowerCase();
  const out: ForbiddenAtom[] = []; const seen = new Set<string>(); let supportedOverlap = 0;
  for (const f of forbidden) for (const atom of extractSalientAtoms(f.text)) {
    if (seen.has(atom.value)) continue; seen.add(atom.value);
    if (containsAtom(allowed, atom.value)) { supportedOverlap++; continue; }
    out.push({ atom, ref: f.ref, projectId: f.projectId });
  }
  return { forbiddenOnly: out, supportedOverlap };
}

/** The first forbidden-only atom the text asserts, if any. */
export function findForbiddenOnlyAtom(text: string, index: ProvenanceIndex): ForbiddenAtom | undefined {
  const lower = text.toLowerCase();
  return index.forbiddenOnly.find((f) => containsAtom(lower, f.atom.value));
}

/** The text with every forbidden-only atom replaced by its fingerprint, so a diagnostic never repeats another Project's value. */
export function redactAtoms(text: string, index: ProvenanceIndex): string {
  let out = text;
  for (const f of index.forbiddenOnly) out = out.replace(new RegExp(`(?<![A-Za-z0-9_-])${esc(f.atom.value)}(?![A-Za-z0-9_-])`, "gi"), `[atom:${fingerprint(f.atom.value)}]`);
  return out;
}
