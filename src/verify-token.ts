import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { AUTH_BASE_PATH } from './env';

// Deliberately NOT read from `./env`'s eagerly-computed `env.BASE_URL`: that
// singleton is frozen at first import of `./env` anywhere in the process,
// which makes it impossible to point this verifier at a throwaway JWKS
// endpoint from a test after another module has already imported `./env`
// with the real one. Reading `process.env.BASE_URL` fresh here (and
// memoizing the resulting `JWKSet` per URL) keeps production behavior
// identical while staying testable.
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function currentBaseUrl(): string {
	return (process.env.BASE_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
}

function getJwks(baseUrl: string): ReturnType<typeof createRemoteJWKSet> {
	const url = `${baseUrl}${AUTH_BASE_PATH}/jwks`;
	let jwks = jwksCache.get(url);
	if (!jwks) {
		jwks = createRemoteJWKSet(new URL(url));
		jwksCache.set(url, jwks);
	}
	return jwks;
}

/**
 * `OAuthTokenVerifier` (from `@modelcontextprotocol/server`) backing our
 * `/mcp` bearer gate: verifies the access token better-auth's `jwt()` +
 * `mcp()` plugins issued, against the hub's own JWKS, and maps the JWT
 * claims onto the SDK's `AuthInfo` shape.
 *
 * - `iss` must equal better-auth's resolved issuer (`${BASE_URL}${AUTH_BASE_PATH}`,
 *   confirmed empirically via `auth.api.getOAuthServerConfig()` -- NOT bare
 *   `BASE_URL`).
 * - `aud` must include this MCP server's resource URL (`${BASE_URL}/mcp`),
 *   per RFC 8707 resource indicators -- this is what `mcp({ resource })`
 *   binds issued tokens to.
 * - `exp` is enforced by `jwtVerify` itself; `requireBearerAuth` additionally
 *   rejects tokens whose mapped `AuthInfo.expiresAt` is unset.
 */
export async function verifyAccessToken(token: string): Promise<AuthInfo> {
	const baseUrl = currentBaseUrl();
	const issuer = `${baseUrl}${AUTH_BASE_PATH}`;
	const resource = `${baseUrl}/mcp`;

	const { payload } = await jwtVerify(token, getJwks(baseUrl), {
		issuer,
		audience: resource,
	});

	const clientId = typeof payload.client_id === 'string' ? payload.client_id : (payload.aud as string) || 'unknown';
	const scopeClaim = typeof payload.scope === 'string' ? payload.scope : '';
	const scopes = scopeClaim.length > 0 ? scopeClaim.split(' ') : [];

	return {
		token,
		clientId,
		scopes,
		expiresAt: payload.exp,
		resource: new URL(resource),
		extra: {
			userId: payload.sub,
		},
	};
}
