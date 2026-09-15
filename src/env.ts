/**
 * Central env parsing. Bun loads `.env` automatically; this module just
 * validates/normalizes what we need and documents defaults in one place
 * (mirrors `.env.example`).
 */

function required(name: string, fallback?: string): string {
	const value = process.env[name] ?? fallback;
	if (value === undefined || value === '') {
		throw new Error(`Missing required env var: ${name}`);
	}
	return value;
}

const rawBaseUrl = required('BASE_URL', 'http://localhost:8787');
// Normalize away a trailing slash so string concatenation (`${BASE_URL}/mcp`)
// never produces a double slash.
const BASE_URL = rawBaseUrl.replace(/\/+$/, '');

export const env = {
	BASE_URL,
	PORT: Number(process.env.PORT ?? 8787),
	HOST: process.env.HOST ?? '0.0.0.0',
	DATA_DIR: process.env.DATA_DIR ?? './data',
	KB_URL: process.env.KB_URL ?? 'http://127.0.0.1:5199',
	KB_INTERNAL_TOKEN: process.env.KB_INTERNAL_TOKEN ?? '',
	KB_TIMEOUT_MS: Number(process.env.KB_TIMEOUT_MS) || 10_000,
	// Publicly reachable URL of the `inst` web UI (tailnet `tailscale serve`
	// domain in prod), used only to build a clickable link in tool results
	// (e.g. `kb_add_recipe`'s "Saved: <title> -> <url>"). `KB_URL` itself is
	// the internal API base, not necessarily browser-reachable. Leave unset to
	// fall back to returning just the item id.
	KB_PUBLIC_URL: process.env.KB_PUBLIC_URL ? process.env.KB_PUBLIC_URL.replace(/\/+$/, '') : '',
	HUB_ADMIN_EMAIL: process.env.HUB_ADMIN_EMAIL ?? '',
	HUB_ADMIN_PASSWORD: process.env.HUB_ADMIN_PASSWORD ?? '',
	BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? 'dev-only-insecure-secret-change-me',
};

export const MCP_RESOURCE_URL = `${env.BASE_URL}/mcp`;
export const AUTH_BASE_PATH = '/api/auth';
export const DB_PATH = `${env.DATA_DIR}/hub.db`;
// better-auth's resolved issuer is `${baseURL}${basePath}`, not bare
// `BASE_URL` -- verified by calling `auth.api.getOAuthServerConfig()` and
// reading its `issuer` field. The JWT verifier and the AS metadata we mirror
// must agree with this exact value.
export const AUTH_ISSUER = `${env.BASE_URL}${AUTH_BASE_PATH}`;
