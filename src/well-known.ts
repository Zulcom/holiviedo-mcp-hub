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

/**
 * Serves `/.well-known/oauth-authorization-server` and
 * `/.well-known/oauth-protected-resource[/mcp]` (RFC 8414 + RFC 9728).
 * Returns `undefined` for any other path so callers can fall through to
 * their own routing.
 */
export async function wellKnownResponse(request: Request): Promise<Response | undefined> {
	const oauthMetadata = await getCachedOAuthMetadata();
	return oauthMetadataResponse(request, {
		oauthMetadata,
		resourceServerUrl: new URL(MCP_RESOURCE_URL),
		resourceName: 'personal-hub video-kb',
		dangerouslyAllowInsecureIssuerUrl: isLoopbackDev,
	});
}
