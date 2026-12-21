// The network transport Better Auth's CIMD plugin uses to fetch a Client ID Metadata
// Document (for example https://chatgpt.com/oauth/client.json) and any jwks_uri it names.
//
// Better Auth ships a Node-only transport (@better-auth/cimd/node) that resolves DNS once,
// refuses private addresses and pins the connection. A Worker can't do that: fetch() gives
// no control over DNS or the connected address. What we can do, and what this does:
//   - only HTTPS, with no credentials in the URL;
//   - refuse hostnames that are obviously local or private (localhost, .local, .internal,
//     and private or special-use IP literals);
//   - never follow a redirect (301, 302, 303, 307, 308), so a public URL can't bounce the
//     request somewhere else, while letting 304 Not Modified through, because the plugin
//     revalidates a cached document with If-None-Match.
// The plugin adds its own timeout, size limits and media-type checks on top.
// The remaining gap (DNS rebinding to a private address) is narrowed by Cloudflare itself,
// whose network does not route Workers' fetches to private address space. NOTES.md records
// this trade-off.

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export class CimdFetchRefused extends Error {}

export async function fetchClientMetadataResource(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:") throw new CimdFetchRefused(`Only https URLs are fetched, not ${url.protocol}`);
  if (url.username || url.password) throw new CimdFetchRefused("URLs with credentials are refused");
  if (isLocalOrPrivateHost(url.hostname)) throw new CimdFetchRefused(`${url.hostname} is a local or private address`);

  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers: init?.headers,
    signal: init?.signal ?? null,
    // "manual" hands us the redirect response instead of following it.
    redirect: "manual",
  });
  if (REDIRECTS.has(response.status)) {
    throw new CimdFetchRefused(`${url.href} answered with a redirect (${response.status}), which is refused`);
  }
  return response;
}

// True for names and IP literals that must never be fetched. Exported for the tests.
export function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 || // this network, private, loopback, multicast and reserved
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) || // link-local (cloud metadata services live here)
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) || // IETF protocol assignments and documentation
      (a === 198 && (b === 18 || b === 19)) // benchmarking
    );
  }
  if (host.includes(":")) {
    // IPv6 literal: loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10)
    // and IPv4-mapped addresses are all refused.
    return host === "::1" || host === "::" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("::ffff:");
  }
  return false;
}
