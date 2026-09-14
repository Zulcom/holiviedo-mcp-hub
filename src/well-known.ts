import { oauthMetadataResponse } from '@modelcontextprotocol/server';
import type { OAuthMetadata } from '@modelcontextprotocol/server';
import { auth } from './auth';
import { MCP_RESOURCE_URL, env } from './env';

/**
 * better-auth's `mcp()`/`oauth-provider` plugin never serves
 * `/.well-known/oauth-authorization-server` or
 * `/.well-known/oauth-protected-resource` over HTTP itself -- its matching
 * `getOAuthServerConfig` endpoint is marked `SERVER_ONLY` (verified by
 * inspecting the compiled plugin; it only builds the URL better-auth puts in
 * a 401's `WWW-Authenticate: resource_metadata=...` challenge). So this hub
 * fetches the AS metadata from better-auth in-process and re-serves both
 * discovery documents itself via the MCP SDK's `oauthMetadataResponse`,
 * which also builds the RFC 9728 Protected Resource Metadata document from
 * `resourceServerUrl` -- keeping `issuer`/`resource` consistent by
 * construction instead of by convention.
 */
async function loadOAuthMetadata(): Promise<OAuthMetadata> {
	const config = await auth.api.getOAuthServerConfig({});
	return config as unknown as OAuthMetadata;
}

let cached: { metadata: OAuthMetadata; loadedAt: number } | undefined;
const CACHE_TTL_MS = 60_000;

async function getCachedOAuthMetadata(): Promise<OAuthMetadata> {
	if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
		return cached.metadata;
	}
	const metadata = await loadOAuthMetadata();
	cached = { metadata, loadedAt: Date.now() };
	return metadata;
}

const isLoopbackDev = new URL(env.BASE_URL).hostname === 'localhost' || new URL(env.BASE_URL).hostname === '127.0.0.1';

const BARE_PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';

/**
 * Serves `/.well-known/oauth-authorization-server` and
 * `/.well-known/oauth-protected-resource[/mcp]` (RFC 8414 + RFC 9728).
 * Returns `undefined` for any other path so callers can fall through to
 * their own routing.
 *
 * The SDK's `oauthMetadataResponse` only recognizes the RFC 9728 path
 * *reflecting the resource URL's own path segment* -- since our resource is
 * `${BASE_URL}/mcp`, that's `/.well-known/oauth-protected-resource/mcp`, not
 * the bare `/.well-known/oauth-protected-resource`. RFC 9728 §3.1 allows
 * serving PRM from either the bare well-known path or the path-suffixed one,
 * and some clients (including Claude, as a fallback) probe the bare path, so
 * we rewrite the request's URL to the `/mcp`-suffixed form before delegating
 * -- same document, just reached via two paths.
 */
export async function wellKnownResponse(request: Request): Promise<Response | undefined> {
	const oauthMetadata = await getCachedOAuthMetadata();
	const url = new URL(request.url);
	const effectiveRequest =
		url.pathname === BARE_PROTECTED_RESOURCE_PATH
			? new Request(new URL(`${BARE_PROTECTED_RESOURCE_PATH}/mcp${url.search}`, url).href, { method: request.method, headers: request.headers })
			: request;
	return oauthMetadataResponse(effectiveRequest, {
		oauthMetadata,
		resourceServerUrl: new URL(MCP_RESOURCE_URL),
		resourceName: 'personal-hub video-kb',
		dangerouslyAllowInsecureIssuerUrl: isLoopbackDev,
	});
}
