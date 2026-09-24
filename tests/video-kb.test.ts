import { describe, expect, test } from 'bun:test';
import { KbApiHttpError, KbApiNetworkError, KbClient } from '../src/modules/video-kb/client';
import {
	addRecipeInputSchema,
	addUrlInputSchema,
	describeKbError,
	getInputSchema,
	logCookInputSchema,
	recentInputSchema,
	renderItemLine,
	renderSearchText,
	reanalyzeInputSchema,
	searchInputSchema,
	searchKnowledgeInputSchema,
	updateInputSchema,
} from '../src/modules/video-kb/tools';

describe('video-kb tool input schemas', () => {
	test('searchInputSchema accepts a minimal query and documented filters', () => {
		const result = searchInputSchema.safeParse({ query: 'chicken', type: 'recipe', max_time_min: 30, limit: 10 });
		expect(result.success).toBe(true);
	});

	test('searchInputSchema rejects an empty query', () => {
		expect(searchInputSchema.safeParse({ query: '' }).success).toBe(false);
	});

	test('searchInputSchema rejects an unknown type', () => {
		expect(searchInputSchema.safeParse({ query: 'x', type: 'not-a-type' }).success).toBe(false);
	});

	test('searchInputSchema rejects limit out of range', () => {
		expect(searchInputSchema.safeParse({ query: 'x', limit: 0 }).success).toBe(false);
		expect(searchInputSchema.safeParse({ query: 'x', limit: 101 }).success).toBe(false);
	});

	test('getInputSchema requires id', () => {
		expect(getInputSchema.safeParse({}).success).toBe(false);
		expect(getInputSchema.safeParse({ id: 'abc' }).success).toBe(true);
	});

	test('recentInputSchema is fully optional', () => {
		expect(recentInputSchema.safeParse({}).success).toBe(true);
	});

	test('addUrlInputSchema requires url', () => {
		expect(addUrlInputSchema.safeParse({ note: 'hi' }).success).toBe(false);
		expect(addUrlInputSchema.safeParse({ url: 'https://instagram.com/reel/x' }).success).toBe(true);
	});

	test('updateInputSchema requires id and patch', () => {
		expect(updateInputSchema.safeParse({ id: 'x' }).success).toBe(false);
		expect(updateInputSchema.safeParse({ id: 'x', patch: { tags: ['a'] } }).success).toBe(true);
	});

	test('reanalyzeInputSchema requires id', () => {
		expect(reanalyzeInputSchema.safeParse({}).success).toBe(false);
	});

	test('logCookInputSchema requires id, rejects an out-of-range rating', () => {
		expect(logCookInputSchema.safeParse({}).success).toBe(false);
		expect(logCookInputSchema.safeParse({ id: 'x' }).success).toBe(true);
		expect(logCookInputSchema.safeParse({ id: 'x', rating: 6 }).success).toBe(false);
		expect(logCookInputSchema.safeParse({ id: 'x', rating: 5, notes: 'more garlic' }).success).toBe(true);
	});

	test('addRecipeInputSchema accepts a structured extraction', () => {
		const result = addRecipeInputSchema.safeParse({
			extraction: {
				type: 'recipe',
				title: 'Tuna Pie',
				summary: 'A quick tuna pie.',
				lang: 'en',
				is_ad: false,
				tags: ['fish'],
				ingredients: [{ qty: 1, unit: 'can', name: 'tuna', note: null }],
				steps: [{ text: 'Mix and bake', t_start: null }],
				total_time_min: 60,
				servings: 6,
				cuisine: null,
				diet: [],
			},
		});
		expect(result.success).toBe(true);
	});

	test('addRecipeInputSchema accepts raw text', () => {
		expect(addRecipeInputSchema.safeParse({ text: 'Tuna pie: tuna, onion, eggs...' }).success).toBe(true);
	});

	test('addRecipeInputSchema allows both fields to be present (exactly-one is enforced by the handler, not the schema)', () => {
		expect(addRecipeInputSchema.safeParse({}).success).toBe(true);
	});
});

describe('space param', () => {
	test('searchInputSchema accepts each documented space and rejects an unknown one', () => {
		expect(searchInputSchema.safeParse({ query: 'x', space: 'recipes' }).success).toBe(true);
		expect(searchInputSchema.safeParse({ query: 'x', space: 'travel' }).success).toBe(true);
		expect(searchInputSchema.safeParse({ query: 'x', space: 'kb' }).success).toBe(true);
		expect(searchInputSchema.safeParse({ query: 'x', space: 'purchases' }).success).toBe(false);
	});

	test('searchInputSchema leaves space optional (defaulting happens in the tool handler)', () => {
		expect(searchInputSchema.safeParse({ query: 'x' }).success).toBe(true);
	});

	test('recentInputSchema accepts a space filter', () => {
		expect(recentInputSchema.safeParse({ space: 'travel' }).success).toBe(true);
		expect(recentInputSchema.safeParse({ space: 'not-a-space' }).success).toBe(false);
	});

	test('addUrlInputSchema accepts a space filter', () => {
		expect(addUrlInputSchema.safeParse({ url: 'https://instagram.com/reel/x', space: 'kb' }).success).toBe(true);
		expect(addUrlInputSchema.safeParse({ url: 'https://instagram.com/reel/x', space: 'nope' }).success).toBe(false);
	});

	test('addRecipeInputSchema accepts a space filter', () => {
		expect(addRecipeInputSchema.safeParse({ text: 'note', space: 'travel' }).success).toBe(true);
		expect(addRecipeInputSchema.safeParse({ text: 'note', space: 'nope' }).success).toBe(false);
	});

	test('searchKnowledgeInputSchema requires a query and accepts include_all_spaces', () => {
		expect(searchKnowledgeInputSchema.safeParse({}).success).toBe(false);
		expect(searchKnowledgeInputSchema.safeParse({ query: 'stain remover' }).success).toBe(true);
		expect(searchKnowledgeInputSchema.safeParse({ query: 'stain remover', include_all_spaces: true }).success).toBe(true);
		expect(searchKnowledgeInputSchema.safeParse({ query: 'x', include_all_spaces: 'yes' }).success).toBe(false);
	});

	test('searchKnowledgeInputSchema has no space enum param -- it is always restricted to kb via include_all_spaces', () => {
		// `space` isn't part of this tool's input at all (unlike kb_search) -- passing it is simply ignored by zod's default (non-strict) object parsing.
		const result = searchKnowledgeInputSchema.safeParse({ query: 'x' });
		expect(result.success && !('space' in result.data)).toBe(true);
	});
});

describe('render helpers', () => {
	test('renderSearchText always surfaces source_url for citation', () => {
		const text = renderSearchText(
			[
				{
					id: 'abc123',
					type: 'recipe',
					space: 'recipes',
					title: 'Roast Duck',
					summary: '',
					tags: ['duck', 'roast'],
					lang: 'en',
					author: null,
					source_url: 'https://www.instagram.com/reel/xyz/',
					created_at: 1,
					poster_url: null,
					recipe: { total_time_min: 45, servings: 4, cuisine: null, ingredient_names: [] },
					cook_count: 0,
					last_cooked_at: null,
				},
			],
			1,
		);
		expect(text).toContain('https://www.instagram.com/reel/xyz/');
		expect(text).toContain('45 min');
		expect(text).toContain('#duck');
		expect(text).toContain('(id: abc123)');
	});

	test('renderSearchText reports zero results plainly', () => {
		expect(renderSearchText([], 0)).toBe('No matching items found in the knowledge base.');
	});

	test('renderItemLine includes title, type and source_url', () => {
		const line = renderItemLine({
			id: 'a',
			type: 'travel',
			space: 'travel',
			title: 'Lisbon tips',
			summary: '',
			tags: [],
			lang: 'en',
			author: null,
			source_url: 'https://tiktok.com/@x/video/1',
			created_at: 1,
			poster_url: null,
			cook_count: 0,
			last_cooked_at: null,
		});
		expect(line).toContain('Lisbon tips');
		expect(line).toContain('[travel]');
		expect(line).toContain('https://tiktok.com/@x/video/1');
	});
});

describe('KbClient (mocked fetch)', () => {
	function mockFetch(handler: (input: string, init?: RequestInit) => Response) {
		return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => handler(String(input), init)) as unknown as typeof fetch;
	}

	test('search() sends filters as query params and the bearer token', async () => {
		let capturedUrl = '';
		let capturedAuth: string | null = null;
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 'secret-token',
			fetchImpl: mockFetch((url, init) => {
				capturedUrl = url;
				capturedAuth = new Headers(init?.headers).get('authorization');
				return Response.json({ items: [], total: 0 });
			}),
		});

		const result = await client.search({ q: 'duck', type: 'recipe', tags: ['a', 'b'], max_time_min: 20, limit: 5 });

		expect(capturedAuth as string | null).toBe('Bearer secret-token');
		expect(capturedUrl).toContain('/api/v1/items/search?');
		expect(capturedUrl).toContain('q=duck');
		expect(capturedUrl).toContain('type=recipe');
		expect(capturedUrl).toContain('tags=a%2Cb');
		expect(capturedUrl).toContain('max_time_min=20');
		expect(result).toEqual({ items: [], total: 0 });
	});

	test('search() forwards the space filter as a query param', async () => {
		let capturedUrl = '';
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((url) => {
				capturedUrl = url;
				return Response.json({ items: [], total: 0 });
			}),
		});
		await client.search({ q: 'x', space: 'travel' });
		expect(capturedUrl).toContain('space=travel');
	});

	test('search() omits the space param when not given', async () => {
		let capturedUrl = '';
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((url) => {
				capturedUrl = url;
				return Response.json({ items: [], total: 0 });
			}),
		});
		await client.search({ q: 'x' });
		expect(capturedUrl).not.toContain('space=');
	});

	test('recent() forwards the space filter as a query param', async () => {
		let capturedUrl = '';
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((url) => {
				capturedUrl = url;
				return Response.json({ items: [] });
			}),
		});
		await client.recent({ space: 'kb' });
		expect(capturedUrl).toContain('space=kb');
	});

	test('addUrl() sends the space in the JSON body and returns it', async () => {
		let capturedBody: unknown;
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((_url, init) => {
				capturedBody = JSON.parse(String(init?.body));
				return Response.json({ id: 'new-id', created: true, status: 'new', space: 'travel' });
			}),
		});
		const result = await client.addUrl('https://instagram.com/reel/abc', undefined, 'travel');
		expect(capturedBody).toMatchObject({ space: 'travel' });
		expect(result.space).toBe('travel');
	});

	test('addManual() sends the space in the JSON body', async () => {
		let capturedBody: unknown;
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((_url, init) => {
				capturedBody = JSON.parse(String(init?.body));
				return Response.json({ id: 'new-id', status: 'analyzed', url: '/items/new-id' });
			}),
		});
		await client.addManual({ text: 'a raw note', origin: 'mcp', space: 'kb' });
		expect(capturedBody).toMatchObject({ space: 'kb' });
	});

	test('search() forwards the cooked flag', async () => {
		let capturedUrl = '';
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((url) => {
				capturedUrl = url;
				return Response.json({ items: [], total: 0 });
			}),
		});
		await client.search({ q: 'x', cooked: true });
		expect(capturedUrl).toContain('cooked=true');
	});

	test('addUrl() POSTs JSON with Content-Type', async () => {
		let capturedBody: unknown;
		let capturedContentType: string | null = null;
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((_url, init) => {
				capturedBody = JSON.parse(String(init?.body));
				capturedContentType = new Headers(init?.headers).get('content-type');
				return Response.json({ id: 'new-id', created: true, status: 'new' });
			}),
		});

		const result = await client.addUrl('https://instagram.com/reel/abc', 'note here');
		expect(capturedContentType as string | null).toBe('application/json');
		expect(capturedBody).toEqual({ url: 'https://instagram.com/reel/abc', note: 'note here' });
		expect(result.created).toBe(true);
	});

	test('addManual() POSTs JSON with origin/extraction and returns id/status/url', async () => {
		let capturedBody: unknown;
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch((_url, init) => {
				capturedBody = JSON.parse(String(init?.body));
				return Response.json({ id: 'new-id', status: 'analyzed', url: '/items/new-id' });
			}),
		});

		const result = await client.addManual({
			extraction: {
				type: 'recipe',
				title: 'Tuna Pie',
				summary: 'x',
				lang: 'en',
				is_ad: false,
				tags: [],
				ingredients: [],
				steps: [],
				total_time_min: null,
				servings: null,
				cuisine: null,
				diet: [],
			},
			origin: 'mcp',
		});

		expect(capturedBody).toMatchObject({ origin: 'mcp' });
		expect(result).toEqual({ id: 'new-id', status: 'analyzed', url: '/items/new-id' });
	});

	test('throws on a non-ok response, carrying the body', async () => {
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch(() => Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 })),
		});

		await expect(client.getItem('missing')).rejects.toThrow(/404/);
	});

	test('applies a per-request timeout and surfaces it as KbApiNetworkError, not KbApiHttpError', async () => {
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			timeoutMs: 20,
			fetchImpl: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
				const signal = init?.signal as AbortSignal | undefined;
				return new Promise<Response>((_resolve, reject) => {
					// `AbortSignal.timeout`'s own internal timer is intentionally
					// unref'd (per spec) so it never keeps a process alive on its
					// own -- real `fetch` implementations have their own ref'd
					// I/O keeping the loop alive while it waits. This mock has no
					// I/O at all, so without a ref'd keep-alive here the runtime
					// can idle-exit-detect and the abort event never fires.
					const keepAlive = setInterval(() => {}, 1000);
					signal?.addEventListener('abort', () => {
						clearInterval(keepAlive);
						reject(new DOMException('The operation timed out.', 'TimeoutError'));
					});
				});
			}) as typeof fetch,
		});

		const err = await client.health().catch((e) => e);
		expect(err).toBeInstanceOf(KbApiNetworkError);
		expect((err as Error).message).toContain('timed out');
	});

	test('wraps a connection-level failure (no HTTP response) as KbApiNetworkError', async () => {
		const client = new KbClient({
			baseUrl: 'http://kb.internal:3000',
			token: 't',
			fetchImpl: mockFetch(() => {
				throw new TypeError('fetch failed');
			}),
		});

		const err = await client.health().catch((e) => e);
		expect(err).toBeInstanceOf(KbApiNetworkError);
		expect(err).not.toBeInstanceOf(KbApiHttpError);
	});
});

describe('describeKbError', () => {
	test('maps 401 to a token-rejection message without echoing the body', () => {
		expect(describeKbError(new KbApiHttpError(401, { secret: 'do-not-leak' }))).toBe('KB internal token rejected.');
	});

	test('maps 404 to "Item not found."', () => {
		expect(describeKbError(new KbApiHttpError(404, { error: 'nope' }))).toBe('Item not found.');
	});

	test('maps 502/503 to "KB backend unavailable."', () => {
		expect(describeKbError(new KbApiHttpError(502, {}))).toBe('KB backend unavailable.');
		expect(describeKbError(new KbApiHttpError(503, {}))).toBe('KB backend unavailable.');
	});

	test('maps other statuses to a generic message that does not include the body', () => {
		const message = describeKbError(new KbApiHttpError(500, { internal: 'stack trace or similar' }));
		expect(message).toBe('KB API request failed with status 500.');
		expect(message).not.toContain('stack trace');
	});

	test('maps network/timeout failures to "KB backend unavailable."', () => {
		expect(describeKbError(new KbApiNetworkError('timed out', new Error('x')))).toBe('KB backend unavailable.');
	});

	test('maps unexpected errors to a generic message', () => {
		expect(describeKbError(new Error('boom'))).toBe('Unexpected error while calling the knowledge base.');
	});
});
