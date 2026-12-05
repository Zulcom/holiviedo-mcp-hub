import { lookup } from 'node:dns/promises';
import type { ClientMetadataResourceFetch } from '@better-auth/oauth-provider';

const MAX_BODY_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

/**
 * Is this IPv4 address in a private/special-use range? (RFC 1918, loopback,
 * link-local, CGNAT, "this network", multicast, reserved, broadcast.)
 */
function isPrivateOrSpecialIPv4(ip: string): boolean {
	const parts = ip.split('.').map(Number);
	if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return true;
	const [a, b] = parts;
	if (a === 0) return true; // 0.0.0.0/8
	if (a === 10) return true; // 10.0.0.0/8
	if (a === 127) return true; // loopback
	if (a === 169 && b === 254) return true; // link-local
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
	if (a === 192 && b === 168) return true; // 192.168.0.0/16
	if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
	if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
	if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
	if (a === 198 && b === 51 && parts[2] === 100) return true; // TEST-NET-2
	if (a === 203 && b === 0 && parts[2] === 113) return true; // TEST-NET-3
	if (a >= 224) return true; // multicast (224-239) + reserved (240-255) + broadcast
	return false;
}

/** Is this IPv6 address in a private/special-use range (ULA, link-local, loopback, mapped-v4, etc.)? */
function isPrivateOrSpecialIPv6(ip: string): boolean {
	const normalized = ip.toLowerCase();
	if (normalized === '::1' || normalized === '::') return true;
	if (normalized.startsWith('fe80:') || normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true; // link-local fe80::/10
	if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
	// IPv4-mapped (::ffff:a.b.c.d) — validate the embedded v4 address instead.
	const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
	if (mapped) return isPrivateOrSpecialIPv4(mapped[1]);
	return false;
}

function isPrivateOrSpecialIP(address: string, family: number): boolean {
	return family === 4 ? isPrivateOrSpecialIPv4(address) : isPrivateOrSpecialIPv6(address);
}

/**
 * A Bun-safe fetcher for `@better-auth/cimd`'s `fetchClientMetadataResource`:
 * HTTPS only, resolves the host via `dns.lookup` and rejects private/
 * loopback/link-local/special-use ranges, follows no redirects, GET only,
 * caps the response body at 64 KB, and times out after 5s.
 *
 * Caveat: this validates the resolved address before connecting, but
 * `fetch()` itself re-resolves DNS when it opens the socket, so a DNS
 * response that changes between our lookup and fetch's own connect (a
 * "time-of-check to time-of-use" rebind) is not fully closed here — Bun's
 * `fetch` has no public API to pin a resolved IP for the actual connection.
 * Good enough for a single self-hosted hub fetching a handful of trusted-ish
 * client metadata URLs; a hardened deployment would proxy through a raw
 * socket with the pinned IP instead.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
	const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url);

	if (url.protocol !== 'https:') {
		throw new Error(`fetchClientMetadataResource: only https is allowed, got ${url.protocol}`);
	}

	const resolved = await lookup(url.hostname, { all: true, verbatim: true });
	if (resolved.length === 0) {
		throw new Error(`fetchClientMetadataResource: could not resolve host ${url.hostname}`);
	}
	for (const { address, family } of resolved) {
		if (isPrivateOrSpecialIP(address, family)) {
			throw new Error(`fetchClientMetadataResource: host ${url.hostname} resolves to a disallowed address ${address}`);
		}
	}

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
	try {
		const response = await fetch(url, {
			method: 'GET',
			redirect: 'manual',
			signal: controller.signal,
			headers: init?.headers,
		});

		// 304 Not Modified is not a redirect: `@better-auth/cimd` revalidates its
		// cached metadata with If-None-Match/If-Modified-Since and expects a 304
		// back. Treating it as a redirect made every re-auth after the first
		// fail with `invalid_client`. A null-body status can't carry a body.
		if (response.status === 304) {
			await response.body?.cancel();
			return new Response(null, { status: 304, headers: response.headers });
		}
		if (response.status >= 300 && response.status < 400) {
			throw new Error(`fetchClientMetadataResource: refusing redirect (status ${response.status})`);
		}

		const body = response.body;
		if (!body) return response;

		// Cap the body at MAX_BODY_BYTES by teeing through a reader instead of
		// trusting Content-Length (which can lie).
		const reader = body.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > MAX_BODY_BYTES) {
				await reader.cancel();
				throw new Error(`fetchClientMetadataResource: response exceeded ${MAX_BODY_BYTES} bytes`);
			}
			chunks.push(value);
		}
		const combined = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) {
			combined.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return new Response(combined, { status: response.status, headers: response.headers });
	} finally {
		clearTimeout(timeout);
	}
};
