import { describe, expect, test } from 'bun:test';
import { createDeepHealth, deepHealthResponse } from '../src/health';
import { KbClient } from '../src/modules/video-kb/client';

const TITLE = 'Секретный пирог с тунцом и сыром для всей большой семьи на выходные';
const ID = 'item-secret-id-1';

function summary(overrides: Record<string, unknown> = {}) {
	return { id: ID, title: TITLE, ...overrides };
}

function fakeClient(overrides: Record<string, unknown> = {}) {
	const calls: { method: string; args: unknown[] }[] = [];
	const client = {
		recent: async (...args: unknown[]) => {
			calls.push({ method: 'recent', args });
			return { items: [summary()] };
		},
		getItem: async (...args: unknown[]) => {
			calls.push({ method: 'getItem', args });
			return { id: ID, caption: null, extraction: { title: TITLE } };
		},
		search: async (...args: unknown[]) => {
			calls.push({ method: 'search', args });
			return { items: [summary()], total: 1 };
		},
		...overrides,
	};
	return { calls, client: client as never };
}

const never = () => new Promise<never>(() => {});

async function run(overrides: Record<string, unknown> = {}, timeoutMs = 5000) {
	const { client } = fakeClient(overrides);
	const res = await deepHealthResponse(createDeepHealth({ client, version: 'v1', timeoutMs }));
	const text = await res.text();
	return { res, text, json: JSON.parse(text) };
}

describe('deep health', () => {
	test('all checks pass: 200, keyword, counts and timings only', async () => {
		const { res, text, json } = await run();
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		expect(text).toContain('"ok":true');
		expect(json.version).toBe('v1');
		expect(json.checks.recent).toMatchObject({ ok: true, count: 1 });
		expect(json.checks.item.ok).toBe(true);
		expect(json.checks.search).toMatchObject({ ok: true, count: 1 });
		expect(typeof json.checks.recent.ms).toBe('number');
		expect(Number.isNaN(Date.parse(json.checked_at))).toBe(false);
	});

	test('the checks go through recent(recipe, 3), getItem(first id) and search(title prefix)', async () => {
		const { calls, client } = fakeClient();
		await createDeepHealth({ client, version: 'v1' })();
		expect(calls.map((c) => c.method)).toEqual(['recent', 'getItem', 'search']);
		expect(calls[0]!.args[0]).toEqual({ type: 'recipe', limit: 3 });
		expect(calls[1]!.args[0]).toBe(ID);
		expect((calls[2]!.args[0] as { q: string }).q).toBe(TITLE.slice(0, 40));
	});

	test('recent empty: 503 failing on recent, no ok:true in the body', async () => {
		const { res, text, json } = await run({ recent: async () => ({ items: [] }) });
		expect(res.status).toBe(503);
		expect(json).toMatchObject({ ok: false, failed: 'recent', checks: { recent: { ok: false, error: 'empty' } } });
		expect(text).not.toContain('"ok":true');
	});

	test('item without a title in recent: 503 on recent', async () => {
		const { res, json } = await run({ recent: async () => ({ items: [summary({ title: '  ' })] }) });
		expect(res.status).toBe(503);
		expect(json.failed).toBe('recent');
	});

	test('item id mismatch: 503 on item', async () => {
		const { res, text, json } = await run({ getItem: async () => ({ id: 'other', extraction: { title: TITLE } }) });
		expect(res.status).toBe(503);
		expect(json).toMatchObject({ ok: false, failed: 'item', checks: { item: { ok: false, error: 'mismatch' } } });
		expect(text).not.toContain('"ok":true');
	});

	test('item without a title: 503 on item', async () => {
		const { res, json } = await run({ getItem: async () => ({ id: ID, caption: null, extraction: null }) });
		expect(res.status).toBe(503);
		expect(json.failed).toBe('item');
	});

	test('search with zero hits: 503 on search', async () => {
		const { res, text, json } = await run({ search: async () => ({ items: [], total: 0 }) });
		expect(res.status).toBe(503);
		expect(json).toMatchObject({ ok: false, failed: 'search', checks: { search: { ok: false, error: 'empty' } } });
		expect(text).not.toContain('"ok":true');
	});

	test('a kb that never answers fails with timeout within the per-check budget', async () => {
		const started = performance.now();
		const { res, json } = await run({ recent: never }, 50);
		expect(res.status).toBe(503);
		expect(json.checks.recent).toMatchObject({ ok: false, error: 'timeout' });
		expect(performance.now() - started).toBeLessThan(2000);
	});

	test('a real KbClient timeout and an HTTP error map to short codes', async () => {
		const failing = (fetchImpl: typeof fetch) => new KbClient({ baseUrl: 'http://kb.test', token: 'tok-secret', fetchImpl, timeoutMs: 5000 });
		const timeout = failing((async () => {
			throw new DOMException('t', 'TimeoutError');
		}) as unknown as typeof fetch);
		const timeoutRes = await createDeepHealth({ client: timeout, version: 'v1' })();
		expect(JSON.parse(timeoutRes.body).checks.recent.error).toBe('timeout');

		const http = failing((async () => Response.json({ error: { code: 'x', message: 'http://kb.test tok-secret' } }, { status: 500 })) as unknown as typeof fetch);
		const httpRes = await createDeepHealth({ client: http, version: 'v1' })();
		expect(JSON.parse(httpRes.body).checks.recent.error).toBe('http_500');
		expect(httpRes.body).not.toContain('kb.test');
		expect(httpRes.body).not.toContain('tok-secret');
	});

	test('the body never carries item titles or ids', async () => {
		for (const overrides of [{}, { search: async () => ({ items: [], total: 0 }) }, { getItem: async () => ({ id: 'x', extraction: null }) }]) {
			const { text } = await run(overrides);
			expect(text).not.toContain(ID);
			expect(text).not.toContain('пирог');
			expect(text).not.toContain(TITLE.slice(0, 10));
		}
	});

	test('the result is cached for 30 s, then re-checked; concurrent calls share one run', async () => {
		const { calls, client } = fakeClient();
		let clock = 1_000_000;
		const check = createDeepHealth({ client, version: 'v1', now: () => clock });

		const [a, b] = await Promise.all([check(), check()]);
		expect(a).toBe(b);
		expect(calls.filter((c) => c.method === 'recent')).toHaveLength(1);

		clock += 29_000;
		const c = await check();
		expect(c.body).toBe(a.body);
		expect(calls.filter((x) => x.method === 'recent')).toHaveLength(1);

		clock += 2_000;
		const d = await check();
		expect(d.body).not.toBe(a.body);
		expect(calls.filter((x) => x.method === 'recent')).toHaveLength(2);
	});
});
