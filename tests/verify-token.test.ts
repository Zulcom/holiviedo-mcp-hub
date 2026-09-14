import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';

/**
 * Exercises `verifyAccessToken` against a locally generated EdDSA key pair
 * served from a throwaway JWKS endpoint -- no real better-auth instance
 * needed. `BASE_URL` is set *before* importing `../src/verify-token` (via a
 * dynamic import) because `src/env.ts` reads `process.env` once at import
 * time.
 */
describe('verifyAccessToken', () => {
	let server: ReturnType<typeof Bun.serve>;
	let privateKey: CryptoKey;
	let baseUrl: string;
	let verifyAccessToken: (typeof import('../src/verify-token'))['verifyAccessToken'];

	beforeAll(async () => {
		const { publicKey, privateKey: priv } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
		privateKey = priv;
		const jwk = await exportJWK(publicKey);
		const kid = 'test-key-1';

		server = Bun.serve({
			port: 0,
			fetch(request) {
				const url = new URL(request.url);
				if (url.pathname === '/api/auth/jwks') {
					return Response.json({ keys: [{ ...jwk, kid, alg: 'EdDSA', use: 'sig' }] });
				}
				return new Response('not found', { status: 404 });
			},
		});
		baseUrl = `http://127.0.0.1:${server.port}`;

		process.env.BASE_URL = baseUrl;
		process.env.KB_URL = 'http://127.0.0.1:1'; // unused by this test
		process.env.KB_INTERNAL_TOKEN = 'unused';
		({ verifyAccessToken } = await import('../src/verify-token'));
	});

	afterAll(() => {
		server.stop(true);
	});

	async function sign(overrides: Partial<{ issuer: string; audience: string | string[]; expiresIn: string; scope: string; clientId: string }> = {}) {
		return new SignJWT({
			scope: overrides.scope ?? 'openid offline_access',
			client_id: overrides.clientId ?? 'test-client-id',
		})
			.setProtectedHeader({ alg: 'EdDSA', kid: 'test-key-1' })
			.setSubject('test-user-id')
			.setIssuer(overrides.issuer ?? `${baseUrl}/api/auth`)
			.setAudience(overrides.audience ?? `${baseUrl}/mcp`)
			.setIssuedAt()
			.setExpirationTime(overrides.expiresIn ?? '1h')
			.sign(privateKey);
	}

	test('accepts a validly signed, in-audience token and maps AuthInfo', async () => {
		const token = await sign();
		const authInfo = await verifyAccessToken(token);
		expect(authInfo.token).toBe(token);
		expect(authInfo.clientId).toBe('test-client-id');
		expect(authInfo.scopes).toEqual(['openid', 'offline_access']);
		expect(authInfo.expiresAt).toBeGreaterThan(Date.now() / 1000);
		expect(authInfo.extra?.userId).toBe('test-user-id');
		expect(authInfo.resource?.toString()).toBe(`${baseUrl}/mcp`);
	});

	test('rejects a token with the wrong issuer', async () => {
		const token = await sign({ issuer: 'http://evil.example/api/auth' });
		const err = await verifyAccessToken(token).catch((e) => e);
		expect(err).toBeInstanceOf(OAuthError);
		expect((err as OAuthError).code).toBe(OAuthErrorCode.InvalidToken);
	});

	test('rejects a token with the wrong audience', async () => {
		const token = await sign({ audience: 'http://127.0.0.1:9/other-resource' });
		const err = await verifyAccessToken(token).catch((e) => e);
		expect(err).toBeInstanceOf(OAuthError);
		expect((err as OAuthError).code).toBe(OAuthErrorCode.InvalidToken);
	});

	test('rejects an expired token', async () => {
		const token = await sign({ expiresIn: '-10s' });
		const err = await verifyAccessToken(token).catch((e) => e);
		expect(err).toBeInstanceOf(OAuthError);
		expect((err as OAuthError).code).toBe(OAuthErrorCode.InvalidToken);
	});

	test('rejects a garbage string token as invalid_token, not a 500', async () => {
		const err = await verifyAccessToken('not.a.jwt').catch((e) => e);
		expect(err).toBeInstanceOf(OAuthError);
		expect((err as OAuthError).code).toBe(OAuthErrorCode.InvalidToken);
	});

	test('rejects a token signed by an unknown key as invalid_token', async () => {
		const { privateKey: otherKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
		const token = await new SignJWT({ scope: 'openid', client_id: 'test-client-id' })
			.setProtectedHeader({ alg: 'EdDSA', kid: 'unknown-key' })
			.setSubject('test-user-id')
			.setIssuer(`${baseUrl}/api/auth`)
			.setAudience(`${baseUrl}/mcp`)
			.setIssuedAt()
			.setExpirationTime('1h')
			.sign(otherKey);
		const err = await verifyAccessToken(token).catch((e) => e);
		expect(err).toBeInstanceOf(OAuthError);
		expect((err as OAuthError).code).toBe(OAuthErrorCode.InvalidToken);
	});
});
