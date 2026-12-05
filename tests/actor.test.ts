import { describe, expect, test } from 'bun:test';
import { McpServer } from '@modelcontextprotocol/server';
import { KbClient } from '../src/modules/video-kb/client';
import { clientForContext } from '../src/modules/video-kb';
import { registerVideoKbTools } from '../src/modules/video-kb/tools';

interface Seen {
	url: URL;
	headers: Headers;
}

function mockFetch() {
	const seen: Seen[] = [];
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		seen.push({ url: new URL(String(input)), headers: new Headers(init?.headers) });
		return Response.json({
			items: [],
			total: 0,
			id: 'item1',
			created: true,
			status: 'new',
			space: 'kb',
			queued: true,
			version: 2,
			extraction: { type: 'other', title: 't', summary: 's', lang: 'en', is_ad: false, tags: [], key_points: [] },
			cooked_at: 1,
			notes: null,
			rating: null,
			created_at: 1,
		});
	}) as unknown as typeof fetch;
	return { seen, base: new KbClient({ baseUrl: 'http://kb.test', token: 'secret', fetchImpl, timeoutMs: 5000 }) };
}

function getHandler(server: McpServer, name: string) {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	return ((server as any)._registeredTools[name] as { handler: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean }> }).handler;
}

const TOOL_CALLS: [string, Record<string, unknown>][] = [
	['kb_search', { query: 'x' }],
	['kb_search_knowledge', { query: 'x' }],
	['kb_get', { id: 'item1' }],
	['kb_list_recent', {}],
	['kb_add_url', { url: 'https://www.instagram.com/reel/abc/' }],
	['kb_add_recipe', { text: 'a note' }],
	['kb_update', { id: 'item1', patch: { tags: ['a'] } }],
	['kb_reanalyze', { id: 'item1' }],
	['kb_log_cook', { id: 'item1', rating: 5 }],
];

const authInfo = (userId?: string) => ({ token: 't', clientId: 'c', scopes: [], extra: userId ? { userId } : {} });

describe('KbClient actor headers', () => {
	test('an actor sends X-Actor-Id and a URI-encoded X-Actor-Name next to the bearer', async () => {
		const { seen, base } = mockFetch();
		await base.withActor({ id: 'u1', name: 'Семён Муравьёв' }).health();
		const headers = seen[0]!.headers;
		expect(headers.get('x-actor-id')).toBe('u1');
		expect(headers.get('x-actor-name')).toBe(encodeURIComponent('Семён Муравьёв'));
		expect(headers.get('authorization')).toBe('Bearer secret');
	});

	test('no actor means no actor headers, and the client still works', async () => {
		const { seen, base } = mockFetch();
		await base.health();
		expect(seen[0]!.headers.has('x-actor-id')).toBe(false);
		expect(seen[0]!.headers.has('x-actor-name')).toBe(false);
		expect(seen[0]!.headers.get('authorization')).toBe('Bearer secret');
	});
});

describe('actor identity through the MCP tools', () => {
	test.each(TOOL_CALLS)('%s sends the actor headers when authInfo has a user', async (tool, args) => {
		const { seen, base } = mockFetch();
		const { client, actorId } = clientForContext(base, { authInfo: authInfo('user-1') }, async () => 'Анна');
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client, { actorId });

		const result = await getHandler(server, tool)(args, {});
		expect(result.isError).not.toBe(true);
		expect(seen).toHaveLength(1);
		expect(seen[0]!.headers.get('x-actor-id')).toBe('user-1');
		expect(seen[0]!.headers.get('x-actor-name')).toBe(encodeURIComponent('Анна'));
	});

	test.each(TOOL_CALLS)('%s sends no actor headers without an authenticated user', async (tool, args) => {
		const { seen, base } = mockFetch();
		let lookups = 0;
		const { client, actorId } = clientForContext(base, { authInfo: authInfo() }, async () => {
			lookups++;
			return 'nobody';
		});
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client, { actorId });

		await getHandler(server, tool)(args, {});
		expect(seen).toHaveLength(1);
		expect(seen[0]!.headers.has('x-actor-id')).toBe(false);
		expect(seen[0]!.headers.has('x-actor-name')).toBe(false);
		expect(lookups).toBe(0);
	});

	test('the name is looked up once per request context and a failed lookup still sends the id', async () => {
		const { seen, base } = mockFetch();
		let lookups = 0;
		const { client } = clientForContext(base, { authInfo: authInfo('user-2') }, async () => {
			lookups++;
			throw new Error('db gone');
		});
		await client.health();
		await client.health();
		expect(lookups).toBe(1);
		expect(seen.map((s) => s.headers.get('x-actor-id'))).toEqual(['user-2', 'user-2']);
		expect(seen[0]!.headers.has('x-actor-name')).toBe(false);
	});
});

describe('mine filter', () => {
	test.each([
		['kb_search', { query: 'x', mine: true }, '/api/v1/items/search'],
		['kb_list_recent', { mine: true }, '/api/v1/items/recent'],
	])('%s with mine:true adds added_by=<actor id>', async (tool, args, path) => {
		const { seen, base } = mockFetch();
		const { client, actorId } = clientForContext(base, { authInfo: authInfo('user-1') }, async () => 'Анна');
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client, { actorId });

		await getHandler(server, tool)(args, {});
		expect(seen[0]!.url.pathname).toBe(path);
		expect(seen[0]!.url.searchParams.get('added_by')).toBe('user-1');
		expect(seen[0]!.url.searchParams.has('mine')).toBe(false);
	});

	test.each([
		['kb_search', { query: 'x' }],
		['kb_search', { query: 'x', mine: false }],
		['kb_list_recent', {}],
	])('%s without mine:true sends no added_by', async (tool, args) => {
		const { seen, base } = mockFetch();
		const { client, actorId } = clientForContext(base, { authInfo: authInfo('user-1') }, async () => 'Анна');
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client, { actorId });

		await getHandler(server, tool)(args, {});
		expect(seen[0]!.url.searchParams.has('added_by')).toBe(false);
	});

	test('mine:true without an authenticated user is an error and makes no kb request', async () => {
		const { seen, base } = mockFetch();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, base);

		const result = await getHandler(server, 'kb_search')({ query: 'x', mine: true }, {});
		expect(result.isError).toBe(true);
		expect(seen).toHaveLength(0);
	});
});
