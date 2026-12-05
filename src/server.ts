import { createMcpHonoApp } from '@modelcontextprotocol/hono';
import { createMcpHandler, requireBearerAuth, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/server';
import { auth } from './auth';
import { env, MCP_RESOURCE_URL } from './env';
import { wellKnownResponse } from './well-known';
import { verifyAccessToken } from './verify-token';
import { buildMcpServer } from './modules';
import { renderLoginPage } from './pages/login';
import { renderConsentPage } from './pages/consent';
import { handleSetup } from './setup';
import { createDefaultKbClient } from './modules/video-kb/client';
import { createDeepHealth, deepHealthResponse, DEEP_HEALTH_PATH } from './health';

const app = createMcpHonoApp({
	host: env.HOST,
	allowedHosts: [new URL(env.BASE_URL).hostname, 'localhost', '127.0.0.1'],
});

// OAuth discovery documents (RFC 8414 + RFC 9728) -- better-auth's own
// `getOAuthServerConfig` is server-only (never served over HTTP by
// better-auth itself), so we mirror it here. See `src/well-known.ts`.
app.get('/.well-known/oauth-authorization-server', async (c) => {
	const res = await wellKnownResponse(c.req.raw);
	return res ?? c.notFound();
});
app.get('/.well-known/oauth-protected-resource', async (c) => {
	const res = await wellKnownResponse(c.req.raw);
	return res ?? c.notFound();
});
app.get('/.well-known/oauth-protected-resource/mcp', async (c) => {
	const res = await wellKnownResponse(c.req.raw);
	return res ?? c.notFound();
});

// better-auth's own routes: sign-in/sign-up, OAuth authorize/token/register/
// consent/jwks, etc. -- all under AUTH_BASE_PATH ("/api/auth").
app.use('/api/auth/*', async (c, next) => {
	let path = c.req.path;
	try {
		path = decodeURIComponent(path);
	} catch {
		return c.notFound();
	}
	if (/\/sign-up(\/|$)/i.test(path)) return c.notFound();
	return next();
});
app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw));

app.post('/api/setup', (c) => handleSetup(c.req.raw));

app.get('/login', () => renderLoginPage());
app.get('/consent', () => renderConsentPage());

const APP_VERSION = process.env.APP_VERSION ?? 'dev';
const BUILD_DATE = process.env.BUILD_DATE ?? 'unknown';

app.get('/health', (c) => c.json({ ok: true, version: APP_VERSION, buildDate: BUILD_DATE }));

const deepHealth = createDeepHealth({ client: createDefaultKbClient(5000), version: APP_VERSION });
app.get(DEEP_HEALTH_PATH, () => deepHealthResponse(deepHealth));

const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(MCP_RESOURCE_URL));

const bearerGate = requireBearerAuth({
	verifier: { verifyAccessToken },
	resourceMetadataUrl,
});

const mcpHandler = createMcpHandler((ctx) => buildMcpServer({ authInfo: ctx.authInfo }));

app.all('/mcp', async (c) => {
	const authResult = await bearerGate(c.req.raw);
	if (authResult instanceof Response) return authResult;
	// `createMcpHonoApp`'s body-parsing middleware stashes the parsed JSON
	// body under `parsedBody`, but the app it returns is a plain untyped
	// `Hono` (no `Variables` generic), so `c.get` isn't statically aware of
	// the key.
	const parsedBody = (c.var as Record<string, unknown>).parsedBody;
	return mcpHandler.fetch(c.req.raw, {
		authInfo: authResult,
		parsedBody,
	});
});

console.log(
	`mcp-hub listening on http://${env.HOST}:${env.PORT} (BASE_URL=${env.BASE_URL}) version=${APP_VERSION} build_date=${BUILD_DATE}`
);

export default {
	port: env.PORT,
	hostname: env.HOST,
	fetch: app.fetch,
};
