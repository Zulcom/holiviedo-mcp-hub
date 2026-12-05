import type { Extraction } from '@inst/schema';
import { env } from '../../env';

/**
 * Routing bucket every item belongs to (`inst`'s `ItemSpace`, see
 * `../../inst/docs/API.md`) -- independent of `type` (recipe/travel/
 * purchase/other, filled in by `analyze`). `recipes` and `travel` are
 * domain-specific; `kb` is the catch-all general knowledge base.
 */
export type ItemSpace = 'recipes' | 'travel' | 'kb';

export interface KbActorRef {
	id: string;
	name: string;
}

/** Hub user on whose behalf a request is made; sent as `X-Actor-Id`/`X-Actor-Name`. */
export interface KbActor {
	id: string;
	name?: string;
}

export type KbActorSource = KbActor | (() => Promise<KbActor | undefined>);

/** Summary shape shared by `/items/search` and `/items/recent`, per `../../inst/docs/API.md`. */
export interface KbItemSummary {
	id: string;
	/** `null` before `analyze` has run (see `apps/kb`'s `ItemSummary`). */
	type: string | null;
	space: ItemSpace;
	title: string;
	summary: string;
	tags: string[];
	/** `null` before `analyze` has run. */
	lang: string | null;
	author: string | null;
	/** `null` for `platform:'manual'` items (no video, saved via `kb_add_recipe`/the web UI's "Текстом" form). */
	source_url: string | null;
	created_at: number;
	poster_url: string | null;
	recipe?: {
		total_time_min: number | null;
		servings: number | null;
		cuisine: string | null;
		ingredient_names: string[];
	};
	score?: number;
	/** How many times `kb_log_cook`/the web UI's "Приготовил(а)" form logged this item. Always present, 0 if never. */
	cook_count: number;
	/** `cooked_at` of the most recent cook log entry, or `null` if never cooked. */
	last_cooked_at: number | null;
	added_by?: KbActorRef | null;
}

export interface KbSearchResult {
	items: KbItemSummary[];
	total: number;
}

/**
 * Shape of `GET /api/v1/items/:id` (see `../../../inst/docs/API.md`) --
 * deliberately does NOT extend `KbItemSummary`: that endpoint has no
 * top-level `title`/`summary`/`tags`/`created_at` (those only exist inside
 * `extraction`, if any) and uses different field names throughout
 * (`platform`, `status`, `duration`, `updated_at`, `video_url`, ...).
 * Reusing `KbItemSummary` here was the bug behind `kb_get`'s
 * `"undefined [recipe] — null"` output (see `tools.ts`'s `describeItemDetail`).
 */
export interface KbItemDetail {
	id: string;
	platform: string;
	source_url: string | null;
	author: string | null;
	caption: string | null;
	status: string;
	type: string | null;
	lang: string | null;
	duration: number | null;
	created_at: number;
	updated_at: number;
	poster_url: string;
	video_url: string;
	extraction: Extraction | null;
	cook_count: number;
	last_cooked_at: number | null;
	added_by?: KbActorRef | null;
	transcript?: {
		provider: string;
		lang: string | null;
		segments: { start: number; end: number; text: string }[];
		ocr_text: string | null;
	} | null;
	frames: { t_ms: number; is_primary: boolean }[];
	versions: { id: string; version: number; edited_by: string; is_current: boolean; created_at: number }[];
}

export interface KbCookLogEntry {
	id: string;
	cooked_at: number;
	notes: string | null;
	rating: number | null;
	created_at: number;
	cooked_by?: KbActorRef | null;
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
	actor?: KbActorSource;
}

/** Thin typed client for the `inst` app's internal `/api/v1/*` (see `../../inst/docs/API.md`). */
export class KbClient {
	private readonly baseUrl: string;
	private readonly token: string;
	private readonly fetchImpl: typeof fetch;
	private readonly timeoutMs: number;
	private readonly actor?: KbActorSource;

	constructor(private readonly options: KbClientOptions) {
		this.baseUrl = options.baseUrl.replace(/\/+$/, '');
		this.token = options.token;
		this.fetchImpl = options.fetchImpl ?? fetch;
		this.timeoutMs = options.timeoutMs ?? env.KB_TIMEOUT_MS;
		this.actor = options.actor;
	}

	withActor(actor: KbActorSource | undefined): KbClient {
		return new KbClient({ ...this.options, actor });
	}

	private async actorHeaders(): Promise<Record<string, string>> {
		const actor = typeof this.actor === 'function' ? await this.actor() : this.actor;
		if (!actor?.id) return {};
		return {
			'X-Actor-Id': actor.id,
			...(actor.name ? { 'X-Actor-Name': encodeURIComponent(actor.name) } : {}),
		};
	}

	private async request<T>(path: string, init?: RequestInit): Promise<T> {
		let res: Response;
		const actorHeaders = await this.actorHeaders();
		try {
			res = await this.fetchImpl(`${this.baseUrl}${path}`, {
				...init,
				signal: AbortSignal.timeout(this.timeoutMs),
				headers: {
					...actorHeaders,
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
		space?: ItemSpace;
		tags?: string[];
		ingredients_include?: string[];
		ingredients_exclude?: string[];
		max_time_min?: number;
		lang?: string;
		cooked?: boolean;
		added_by?: string;
		limit?: number;
		offset?: number;
		semantic_ratio?: number;
	}): Promise<KbSearchResult> {
		const query = new URLSearchParams();
		if (params.q) query.set('q', params.q);
		if (params.type) query.set('type', params.type);
		if (params.space) query.set('space', params.space);
		if (params.tags?.length) query.set('tags', params.tags.join(','));
		if (params.ingredients_include?.length) query.set('ingredients_include', params.ingredients_include.join(','));
		if (params.ingredients_exclude?.length) query.set('ingredients_exclude', params.ingredients_exclude.join(','));
		if (params.max_time_min !== undefined) query.set('max_time_min', String(params.max_time_min));
		if (params.lang) query.set('lang', params.lang);
		if (params.cooked !== undefined) query.set('cooked', String(params.cooked));
		if (params.added_by) query.set('added_by', params.added_by);
		if (params.limit !== undefined) query.set('limit', String(params.limit));
		if (params.offset !== undefined) query.set('offset', String(params.offset));
		if (params.semantic_ratio !== undefined) query.set('semantic_ratio', String(params.semantic_ratio));
		return this.request(`/api/v1/items/search?${query.toString()}`);
	}

	getItem(id: string, includeTranscript?: boolean): Promise<KbItemDetail> {
		const query = includeTranscript ? '?include_transcript=1' : '';
		return this.request(`/api/v1/items/${encodeURIComponent(id)}${query}`);
	}

	recent(params: { type?: string; space?: ItemSpace; added_by?: string; limit?: number }): Promise<{ items: KbItemSummary[] }> {
		const query = new URLSearchParams();
		if (params.type) query.set('type', params.type);
		if (params.space) query.set('space', params.space);
		if (params.added_by) query.set('added_by', params.added_by);
		if (params.limit !== undefined) query.set('limit', String(params.limit));
		return this.request(`/api/v1/items/recent?${query.toString()}`);
	}

	addUrl(url: string, note?: string, space?: ItemSpace): Promise<{ id: string; created: boolean; status: string; space: ItemSpace }> {
		return this.request('/api/v1/items', {
			method: 'POST',
			body: JSON.stringify({ url, note, space }),
		});
	}

	addManual(params: {
		extraction?: Extraction;
		text?: string;
		title?: string;
		note?: string;
		space?: ItemSpace;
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

	logCook(id: string, params: { cooked_at?: number; notes?: string; rating?: number }): Promise<KbCookLogEntry> {
		return this.request(`/api/v1/items/${encodeURIComponent(id)}/cook`, {
			method: 'POST',
			body: JSON.stringify(params),
		});
	}

	health(): Promise<{ ok: boolean; db: boolean; meili: boolean; items: number }> {
		return this.request('/api/v1/health');
	}
}

export function createDefaultKbClient(timeoutMs?: number): KbClient {
	return new KbClient({ baseUrl: env.KB_URL, token: env.KB_INTERNAL_TOKEN, timeoutMs });
}
