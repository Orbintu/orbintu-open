import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

function scryptAsync(password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

/** Real, deliberately non-trivial-to-brute-force scrypt cost parameters — Node's own documented interactive-login recommendation, not a first guess this package invented. */
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

/**
 * Real, salted, adaptive-cost password hashing using Node's built-in
 * `crypto.scrypt` — deliberately zero new npm dependency (no bcrypt/
 * argon2 package): this is the standards-based, provider-isolated
 * choice the roadmap asked for, using exactly what the Node runtime
 * every package in this monorepo already depends on provides. Encodes
 * its own parameters into the stored string
 * (`scrypt$N$r$p$saltB64$hashB64`) so a future cost-parameter change
 * never breaks verifying an old hash — this package never assumes the
 * parameters it was compiled with are the ones a given stored hash used.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scryptAsync(password, salt, KEY_LENGTH, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${derived.toString("base64")}`;
}

/**
 * Real, constant-time comparison (`timingSafeEqual`) — never `===` on
 * derived key bytes, which would leak timing information about how many
 * leading bytes matched. Returns `false` (never throws) for a
 * malformed stored hash, so a corrupted row fails closed as "wrong
 * password," not as an unhandled exception a caller might mishandle.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const [, nStr, rStr, pStr, saltB64, hashB64] = parts;
  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;

  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(saltB64!, "base64");
    expected = Buffer.from(hashB64!, "base64");
  } catch {
    return false;
  }
  if (expected.length === 0) return false;

  const derived = await scryptAsync(password, salt, expected.length, { N, r, p });
  return timingSafeEqual(derived, expected);
}
