/**
 * Bounded, read-only web retrieval. GET only — this module never sends
 * any other HTTP method, so there is no code path here capable of
 * triggering a side effect on the remote server, let alone an
 * irreversible one.
 *
 * Known, deliberately accepted limitation: hostname-pattern checks below
 * catch the obvious private/internal-looking names (localhost, RFC1918
 * ranges, link-local/cloud-metadata) but do not resolve DNS and check
 * the resulting IP — a DNS-rebinding attack (an allowlisted hostname
 * that resolves to a private IP) is not defended against. Full SSRF
 * hardening needs a resolve-then-connect-to-that-IP implementation,
 * which is a bigger change than this milestone's scope. The primary
 * control is still the explicit `allowedHosts` allowlist — this is
 * defense in depth on top of it, not the only safeguard.
 */

const MAX_WEB_BYTES = 1_000_000;
const TIMEOUT_MS = 10_000;

const PRIVATE_HOSTNAME_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^169\.254\./, // link-local, includes cloud metadata (169.254.169.254)
  /^\[?::1\]?$/,
  /^\[?f[cd][0-9a-f]{0,2}:/i, // IPv6 unique local addresses (fc00::/7)
];

export class DisallowedHostError extends Error {
  constructor(
    public readonly hostname: string,
    public readonly reason: string,
  ) {
    super(`Refusing to fetch host "${hostname}": ${reason}`);
    this.name = "DisallowedHostError";
  }
}

export class WebRetrievalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebRetrievalError";
  }
}

function assertHostAllowed(hostname: string, allowedHosts: readonly string[]): void {
  const normalized = hostname.toLowerCase();

  if (PRIVATE_HOSTNAME_PATTERNS.some((pattern) => pattern.test(normalized))) {
    throw new DisallowedHostError(hostname, "private/internal-looking hostname");
  }

  const allowed = allowedHosts.some(
    (host) => normalized === host.toLowerCase() || normalized.endsWith(`.${host.toLowerCase()}`),
  );
  if (!allowed) {
    throw new DisallowedHostError(hostname, "not in the authorized host allowlist");
  }
}

export interface WebRetrievalResult {
  url: string;
  status: number;
  contentType: string | null;
  content: string;
  truncated: boolean;
}

export async function retrieveWebResource(
  url: string,
  allowedHosts: readonly string[],
  fetchImpl: typeof fetch = fetch,
): Promise<WebRetrievalResult> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new WebRetrievalError(`Invalid URL: ${url}`);
  }

  if (parsed.protocol !== "https:") {
    throw new WebRetrievalError(`Only https: URLs are allowed, got "${parsed.protocol}"`);
  }
  assertHostAllowed(parsed.hostname, allowedHosts);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetchImpl(parsed.toString(), {
      method: "GET",
      // Never follow redirects automatically: an allowlisted host
      // redirecting to a private/internal address is a classic SSRF
      // bypass. A caller that wants the redirect target must issue a
      // new, separately-authorized request to it.
      redirect: "manual",
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      throw new WebRetrievalError(
        `Refusing to follow redirect (status ${response.status}) from ${parsed.toString()}`,
      );
    }

    const contentType = response.headers.get("content-type");
    if (contentType && !/^text\/|json|xml/i.test(contentType)) {
      throw new WebRetrievalError(`Refusing non-text content-type: ${contentType}`);
    }

    const buffer = await response.arrayBuffer();
    const truncated = buffer.byteLength > MAX_WEB_BYTES;
    const content = Buffer.from(buffer.slice(0, MAX_WEB_BYTES)).toString("utf-8");

    return { url: parsed.toString(), status: response.status, contentType, content, truncated };
  } finally {
    clearTimeout(timeout);
  }
}
