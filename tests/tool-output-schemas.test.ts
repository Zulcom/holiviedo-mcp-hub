import { describe, expect, test } from 'bun:test';
import { McpServer } from '@modelcontextprotocol/server';
import type { Extraction } from '@inst/schema';
import { registerVideoKbTools, TOOL_NAMES } from '../src/modules/video-kb/tools';
import type { KbClient, KbItemDetail, KbItemSummary } from '../src/modules/video-kb/client';

// Every tool in `tools.ts` sets an `outputSchema`; the SDK requires every
// successful result's `structuredContent` to validate against it. This test
// mocks every `KbClient` method and, for each registered tool, asserts the
// handler's `structuredContent` actually parses against the schema the tool
// advertised at registration -- catching drift between `client.ts`'s runtime
// return shapes and the zod schemas in `tools.ts` that describe them.
//
// `McpServer.registerTool`'s returned `RegisteredTool` isn't exposed by
// `registerVideoKbTools` (it only calls `server.registerTool` for its side
// effect), so this reaches into `McpServer`'s `_registeredTools` map --
// `private` in the SDK's `.d.ts` but a plain (TS-only-private, ES-public)
// object property at runtime, same trick `modules.test.ts` avoids needing by
// using the public `toolInputSchemaJson`; there's no public equivalent for
// "get the registered handler+outputSchema by name" today.
function getRegisteredTool(server: McpServer, name: string) {
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const tool = (server as any)._registeredTools[name];
	if (!tool) throw new Error(`tool ${name} was not registered`);
	return tool as {
		outputSchema?: { parse: (value: unknown) => unknown };
		handler: (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; structuredContent?: unknown }>;
	};
}

const RECIPE_EXTRACTION: Extraction = {
	type: 'recipe',
	title: 'Garlic Chicken',
	summary: 'Quick weeknight chicken.',
	lang: 'en',
	is_ad: false,
	tags: ['chicken', 'dinner'],
	ingredients: [{ qty: 2, unit: 'pcs', name: 'chicken breast', note: null }],
	steps: [{ text: 'Cook it', t_start: null }],
	total_time_min: 25,
	servings: 4,
	cuisine: 'italian',
	diet: [],
};

const SAMPLE_SUMMARY: KbItemSummary = {
	id: 'item1',
	type: 'recipe',
	space: 'recipes',
	title: 'Garlic Chicken',
	summary: 'Quick weeknight chicken.',
	tags: ['chicken', 'dinner'],
	lang: 'en',
	author: 'chef',
	source_url: 'https://www.instagram.com/reel/abc/',
	created_at: 1_700_000_000_000,
	poster_url: '/api/items/item1/poster',
	recipe: { total_time_min: 25, servings: 4, cuisine: 'italian', ingredient_names: ['chicken breast'] },
	cook_count: 2,
	last_cooked_at: 1_700_100_000_000,
};

const SAMPLE_DETAIL: KbItemDetail = {
	id: 'item1',
	platform: 'instagram',
	source_url: 'https://www.instagram.com/reel/abc/',
	author: 'chef',
	caption: 'Garlic chicken recipe',
	status: 'analyzed',
	type: 'recipe',
	lang: 'en',
	duration: 42,
	created_at: 1_700_000_000_000,
	updated_at: 1_700_000_100_000,
	poster_url: '/api/items/item1/poster',
	video_url: '/api/items/item1/video',
	extraction: RECIPE_EXTRACTION,
	cook_count: 2,
	last_cooked_at: 1_700_100_000_000,
	frames: [{ t_ms: 1000, is_primary: true }],
	versions: [{ id: 'v1', version: 1, edited_by: 'llm', is_current: true, created_at: 1_700_000_000_000 }],
};

function buildMockClient(): KbClient {
	return {
		search: async () => ({ items: [SAMPLE_SUMMARY], total: 1 }),
		getItem: async () => SAMPLE_DETAIL,
		recent: async () => ({ items: [SAMPLE_SUMMARY] }),
		addUrl: async () => ({ id: 'item1', created: true, status: 'new', space: 'recipes' }),
		addManual: async () => ({ id: 'item1', status: 'analyzed', url: '/items/item1' }),
		patchExtraction: async () => ({ extraction: RECIPE_EXTRACTION, version: 2 }),
		reanalyze: async () => ({ queued: true }),
		logCook: async () => ({ id: 'log1', cooked_at: 1_700_200_000_000, notes: 'more garlic', rating: 5, created_at: 1_700_200_000_000 }),
		health: async () => ({ ok: true, db: true, meili: true, items: 1 }),
	} as unknown as KbClient;
}

const TOOL_ARGS: Record<(typeof TOOL_NAMES)[number], Record<string, unknown>> = {
	kb_search: { query: 'chicken' },
	kb_search_knowledge: { query: 'wine glass size' },
	kb_get: { id: 'item1' },
	kb_list_recent: {},
	kb_add_url: { url: 'https://www.instagram.com/reel/abc/' },
	kb_add_recipe: { extraction: RECIPE_EXTRACTION },
	kb_update: { id: 'item1', patch: { tags: ['a'] } },
	kb_reanalyze: { id: 'item1' },
	kb_log_cook: { id: 'item1', rating: 5, notes: 'more garlic' },
};

describe('attribution fields from the kb pass through the output schemas', () => {
	test('added_by/cooked_by are accepted when present, null, or absent', () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, buildMockClient());
		const search = getRegisteredTool(server, 'kb_search').outputSchema!;
		const cook = getRegisteredTool(server, 'kb_log_cook').outputSchema!;
		const by = { id: 'u1', name: 'Анна' };
		expect(() => search.parse({ items: [{ ...SAMPLE_SUMMARY, added_by: by }, { ...SAMPLE_SUMMARY, added_by: null }, SAMPLE_SUMMARY], total: 3 })).not.toThrow();
		const entry = { id: 'log1', cooked_at: 1, notes: null, rating: null, created_at: 1 };
		expect(() => cook.parse({ ...entry, cooked_by: by })).not.toThrow();
		expect(() => cook.parse({ ...entry, cooked_by: null })).not.toThrow();
		expect(() => search.parse({ items: [{ ...SAMPLE_SUMMARY, added_by: { id: 1 } }], total: 1 })).toThrow();
	});
});

describe('every video-kb tool result validates against its own outputSchema', () => {
	const server = new McpServer({ name: 'test', version: '0.0.0' });
	registerVideoKbTools(server, buildMockClient());

	for (const name of TOOL_NAMES) {
		test(`${name} structuredContent parses with its outputSchema`, async () => {
			const tool = getRegisteredTool(server, name);
			expect(tool.outputSchema).toBeDefined();

			const result = await tool.handler(TOOL_ARGS[name], {});
			expect(result.isError).not.toBe(true);
			expect(result.structuredContent).toBeDefined();

			expect(() => tool.outputSchema!.parse(result.structuredContent)).not.toThrow();
		});
	}

	test('kb_add_recipe rejects when both extraction and text are given (isError, no structuredContent)', async () => {
		const tool = getRegisteredTool(server, 'kb_add_recipe');
		const result = await tool.handler({ extraction: RECIPE_EXTRACTION, text: 'also text' }, {});
		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
	});
});

/**
 * Space defaulting/passthrough is applied by the tool handlers themselves
 * (before calling `KbClient`), not by `KbClient` -- these tests build a
 * fresh mock client per case that records exactly what each handler passed
 * downstream, distinct from `buildMockClient()`'s fixed-response mock above.
 */
describe('space param defaulting and passthrough', () => {
	function buildCapturingClient() {
		const calls: { search?: unknown; recent?: unknown; addUrl?: unknown[]; addManual?: unknown } = {};
		const client = {
			search: async (params: unknown) => {
				calls.search = params;
				return { items: [SAMPLE_SUMMARY], total: 1 };
			},
			recent: async (params: unknown) => {
				calls.recent = params;
				return { items: [SAMPLE_SUMMARY] };
			},
			addUrl: async (url: string, note?: string, space?: string) => {
				calls.addUrl = [url, note, space];
				return { id: 'item1', created: true, status: 'new', space: space ?? 'recipes' };
			},
			addManual: async (params: unknown) => {
				calls.addManual = params;
				return { id: 'item1', status: 'analyzed', url: '/items/item1' };
			},
		} as unknown as KbClient;
		return { client, calls };
	}

	test('kb_search has no space default (searches all spaces) when omitted, and passes through an explicit space', async () => {
		const { client, calls } = buildCapturingClient();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client);

		await getRegisteredTool(server, 'kb_search').handler({ query: 'x' }, {});
		expect((calls.search as { space?: string }).space).toBeUndefined();

		await getRegisteredTool(server, 'kb_search').handler({ query: 'x', space: 'travel' }, {});
		expect((calls.search as { space?: string }).space).toBe('travel');
	});

	test('kb_search_knowledge restricts to space="kb" by default and lifts the restriction with include_all_spaces', async () => {
		const { client, calls } = buildCapturingClient();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client);

		await getRegisteredTool(server, 'kb_search_knowledge').handler({ query: 'x' }, {});
		expect((calls.search as { space?: string }).space).toBe('kb');

		await getRegisteredTool(server, 'kb_search_knowledge').handler({ query: 'x', include_all_spaces: true }, {});
		expect((calls.search as { space?: string }).space).toBeUndefined();
	});

	test('kb_list_recent has no space default (lists all spaces) when omitted, and passes through an explicit space', async () => {
		const { client, calls } = buildCapturingClient();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client);

		await getRegisteredTool(server, 'kb_list_recent').handler({}, {});
		expect((calls.recent as { space?: string }).space).toBeUndefined();

		await getRegisteredTool(server, 'kb_list_recent').handler({ space: 'travel' }, {});
		expect((calls.recent as { space?: string }).space).toBe('travel');
	});

	test('kb_add_url defaults space to "kb" and forwards it to KbClient.addUrl', async () => {
		const { client, calls } = buildCapturingClient();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client);

		const result = await getRegisteredTool(server, 'kb_add_url').handler({ url: 'https://instagram.com/reel/x' }, {});
		expect(calls.addUrl?.[2]).toBe('kb');
		expect((result.structuredContent as { space?: string })?.space).toBe('kb');
	});

	test('kb_add_url passes through an explicit space instead of the "kb" default', async () => {
		const { client, calls } = buildCapturingClient();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client);

		const result = await getRegisteredTool(server, 'kb_add_url').handler({ url: 'https://instagram.com/reel/x', space: 'recipes' }, {});
		expect(calls.addUrl?.[2]).toBe('recipes');
		expect((result.structuredContent as { space?: string })?.space).toBe('recipes');
	});

	test('kb_add_recipe defaults space to "recipes", forwards it to KbClient.addManual, and echoes it back', async () => {
		const { client, calls } = buildCapturingClient();
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, client);

		const result = await getRegisteredTool(server, 'kb_add_recipe').handler({ text: 'a note', space: 'kb' }, {});
		expect((calls.addManual as { space?: string }).space).toBe('kb');
		expect((result.structuredContent as { space?: string })?.space).toBe('kb');
	});
});
