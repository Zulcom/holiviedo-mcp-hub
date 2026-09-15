import type { Extraction } from '@inst/schema';
import { env } from '../../env';

/** Summary shape shared by `/items/search` and `/items/recent`, per `../../inst/docs/API.md`. */
export interface KbItemSummary {
	id: string;
	type: string;
	title: string;
	summary: string;
	tags: string[];
	lang: string;
	author: string | null;
	source_url: string;
	created_at: number;
	poster_url: string | null;
	recipe?: {
		total_time_min: number | null;
		servings: number | null;
		cuisine: string | null;
		ingredient_names: string[];
	};
	score?: number;
}

export interface KbSearchResult {
	items: KbItemSummary[];
	total: number;
}

export interface KbItemDetail extends KbItemSummary {
	extraction: Extraction | null;
	version?: number;
	transcript?: { start: number; end: number; text: string }[];
	ocr_text?: string | null;
	frames?: { t: number; is_primary: boolean }[];
	history?: { version: number; edited_by: string; created_at: number }[];
}

export interface KbApiError {
	error: { code: string; message: string };
}

export class KbApiHttpError extends Error {
	constructor(
		public status: number,
		public body: unknown,
	) {
		super(`KB API error ${status}: ${JSON.stringify(body)}`);
	}
}

/** Thrown when the request to the `inst` API never gets an HTTP response at all (timeout, DNS, connection refused, etc). */
export class KbApiNetworkError extends Error {
	constructor(
		message: string,
		public readonly cause: unknown,
	) {
		super(message);
	}
}

export interface KbClientOptions {
	baseUrl: string;
	token: string;
	fetchImpl?: typeof fetch;
	/** Per-request timeout in ms; defaults to `env.KB_TIMEOUT_MS` (itself `KB_TIMEOUT_MS` env var or 10000). */
	timeoutMs?: number;
}

/** Thin typed client for the `inst` app's internal `/api/v1/*` (see `../../inst/docs/API.md`). */
export class KbClient {
	private readonly baseUrl: string;
	private readonly token: string;
	private readonly fetchImpl: typeof fetch;
	private readonly timeoutMs: number;

	constructor(options: KbClientOptions) {
		this.baseUrl = options.baseUrl.replace(/\/+$/, '');
		this.token = options.token;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.timeoutMs = options.timeoutMs ?? env.KB_TIMEOUT_MS;
	}

	private async request<T>(path: string, init?: RequestInit): Promise<T> {
		let res: Response;
		try {
			res = await this.fetchImpl(`${this.baseUrl}${path}`, {
				...init,
				signal: AbortSignal.timeout(this.timeoutMs),
				headers: {
					Authorization: `Bearer ${this.token}`,
					...(init?.body ? { 'Content-Type': 'application/json' } : {}),
					...init?.headers,
				},
			});
		} catch (err) {
			// `AbortSignal.timeout` firing surfaces as a `DOMException` named
			// `TimeoutError` (or `AbortError` on older runtimes); anything else
			// here is a connection-level failure (refused, DNS, TLS). Neither
			// carries an HTTP status, so neither is a `KbApiHttpError`.
			const timedOut = err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
			const message = timedOut ? `KB API request to ${path} timed out after ${this.timeoutMs}ms` : `KB API request to ${path} failed: ${err instanceof Error ? err.message : String(err)}`;
			throw new KbApiNetworkError(message, err);
		}
		const body = await res.json().catch(() => undefined);
		if (!res.ok) {
			throw new KbApiHttpError(res.status, body);
		}
		return body as T;
	}

	search(params: {
		q?: string;
		type?: string;
		tags?: string[];
		ingredients_include?: string[];
		ingredients_exclude?: string[];
		max_time_min?: number;
		lang?: string;
		limit?: number;
		offset?: number;
		semantic_ratio?: number;
	}): Promise<KbSearchResult> {
		const query = new URLSearchParams();
		if (params.q) query.set('q', params.q);
		if (params.type) query.set('type', params.type);
		if (params.tags?.length) query.set('tags', params.tags.join(','));
		if (params.ingredients_include?.length) query.set('ingredients_include', params.ingredients_include.join(','));
		if (params.ingredients_exclude?.length) query.set('ingredients_exclude', params.ingredients_exclude.join(','));
		if (params.max_time_min !== undefined) query.set('max_time_min', String(params.max_time_min));
		if (params.lang) query.set('lang', params.lang);
		if (params.limit !== undefined) query.set('limit', String(params.limit));
		if (params.offset !== undefined) query.set('offset', String(params.offset));
		if (params.semantic_ratio !== undefined) query.set('semantic_ratio', String(params.semantic_ratio));
		return this.request(`/api/v1/items/search?${query.toString()}`);
	}

	getItem(id: string, includeTranscript?: boolean): Promise<KbItemDetail> {
		const query = includeTranscript ? '?include_transcript=1' : '';
		return this.request(`/api/v1/items/${encodeURIComponent(id)}${query}`);
	}

	recent(params: { type?: string; limit?: number }): Promise<{ items: KbItemSummary[] }> {
		const query = new URLSearchParams();
		if (params.type) query.set('type', params.type);
		if (params.limit !== undefined) query.set('limit', String(params.limit));
		return this.request(`/api/v1/items/recent?${query.toString()}`);
	}

	addUrl(url: string, note?: string): Promise<{ id: string; created: boolean; status: string }> {
		return this.request('/api/v1/items', {
			method: 'POST',
			body: JSON.stringify({ url, note }),
		});
	}

	addManual(params: {
		extraction?: Extraction;
		text?: string;
		title?: string;
		note?: string;
		origin: 'mcp' | 'web';
		client?: string;
	}): Promise<{ id: string; status: string; url: string }> {
		return this.request('/api/v1/items/manual', {
			method: 'POST',
			body: JSON.stringify(params),
		});
	}

	patchExtraction(id: string, patch: Record<string, unknown>): Promise<{ extraction: Extraction; version: number }> {
		return this.request(`/api/v1/items/${encodeURIComponent(id)}/extraction`, {
			method: 'PATCH',
			body: JSON.stringify(patch),
		});
	}

	reanalyze(id: string): Promise<{ queued: boolean }> {
		return this.request(`/api/v1/items/${encodeURIComponent(id)}/reanalyze`, { method: 'POST' });
	}

	health(): Promise<{ ok: boolean; db: boolean; meili: boolean; items: number }> {
		return this.request('/api/v1/health');
	}
}

export function createDefaultKbClient(): KbClient {
	return new KbClient({ baseUrl: env.KB_URL, token: env.KB_INTERNAL_TOKEN });
}
