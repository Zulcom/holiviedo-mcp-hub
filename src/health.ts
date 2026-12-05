import { KbApiHttpError, KbApiNetworkError, type KbClient } from './modules/video-kb/client';

export const DEEP_HEALTH_PATH = '/.well-known/holiviedo-health';

type CheckName = 'recent' | 'item' | 'search';

interface CheckOk {
	ok: true;
	ms: number;
	count?: number;
}

interface CheckFail {
	ok: false;
	ms: number;
	error: string;
}

export interface DeepHealthResult {
	status: 200 | 503;
	body: string;
}

export interface DeepHealthOptions {
	client: Pick<KbClient, 'recent' | 'getItem' | 'search'>;
	version: string;
	timeoutMs?: number;
	ttlMs?: number;
	now?: () => number;
}

class CheckError extends Error {
	constructor(public readonly code: string) {
		super(code);
	}
}

function errorCode(err: unknown): string {
	if (err instanceof CheckError) return err.code;
	if (err instanceof KbApiHttpError) return `http_${err.status}`;
	if (err instanceof KbApiNetworkError) {
		const cause = err.cause;
		return cause instanceof DOMException && (cause.name === 'TimeoutError' || cause.name === 'AbortError') ? 'timeout' : 'network';
	}
	return 'error';
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new CheckError('timeout')), timeoutMs);
	});
	return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

async function timed<T>(name: CheckName, timeoutMs: number, run: () => Promise<T>, verify: (value: T) => { count?: number }) {
	const started = performance.now();
	try {
		const value = await withTimeout(run(), timeoutMs);
		const extra = verify(value);
		return { name, value, check: { ok: true, ms: Math.round(performance.now() - started), ...extra } as CheckOk };
	} catch (err) {
		throw { name, check: { ok: false, ms: Math.round(performance.now() - started), error: errorCode(err) } as CheckFail };
	}
}

async function runChecks(options: DeepHealthOptions, checkedAt: string): Promise<DeepHealthResult> {
	const { client, version, timeoutMs = 5000 } = options;
	try {
		const recent = await timed(
			'recent',
			timeoutMs,
			() => client.recent({ type: 'recipe', limit: 3 }),
			(res) => {
				const items = res?.items;
				const first = items?.[0];
				if (!first || typeof first.id !== 'string' || !first.id || typeof first.title !== 'string' || !first.title.trim()) {
					throw new CheckError('empty');
				}
				return { count: items.length };
			},
		);
		const first = recent.value.items[0]!;

		const item = await timed(
			'item',
			timeoutMs,
			() => client.getItem(first.id),
			(detail) => {
				const title = detail?.extraction?.title || detail?.caption;
				if (detail?.id !== first.id || typeof title !== 'string' || !title.trim()) throw new CheckError('mismatch');
				return {};
			},
		);

		const search = await timed(
			'search',
			timeoutMs,
			() => client.search({ q: first.title.trim().slice(0, 40), limit: 3 }),
			(res) => {
				const count = res?.items?.length ?? 0;
				if (count < 1) throw new CheckError('empty');
				return { count };
			},
		);

		return {
			status: 200,
			body: JSON.stringify({
				ok: true,
				version,
				checks: { recent: recent.check, item: item.check, search: search.check },
				checked_at: checkedAt,
			}),
		};
	} catch (failure) {
		const { name, check } = failure as { name: CheckName; check: CheckFail };
		return {
			status: 503,
			body: JSON.stringify({ ok: false, version, failed: name, checks: { [name]: check }, checked_at: checkedAt }),
		};
	}
}

/** Runs the read-path checks, caching the last result for `ttlMs` and sharing one in-flight run between concurrent callers. */
export function createDeepHealth(options: DeepHealthOptions): () => Promise<DeepHealthResult> {
	const ttlMs = options.ttlMs ?? 30_000;
	const now = options.now ?? Date.now;
	let cached: { at: number; result: DeepHealthResult } | undefined;
	let inflight: Promise<DeepHealthResult> | undefined;

	return () => {
		if (cached && now() - cached.at < ttlMs) return Promise.resolve(cached.result);
		inflight ??= runChecks(options, new Date(now()).toISOString())
			.then((result) => {
				cached = { at: now(), result };
				return result;
			})
			.finally(() => {
				inflight = undefined;
			});
		return inflight;
	};
}

export async function deepHealthResponse(check: () => Promise<DeepHealthResult>): Promise<Response> {
	const { status, body } = await check();
	return new Response(body, {
		status,
		headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
	});
}
