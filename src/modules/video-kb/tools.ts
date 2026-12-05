import * as z from 'zod/v4';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { Extraction } from '@inst/schema';
import { env } from '../../env';
import type { ItemSpace, KbClient, KbCookLogEntry, KbItemDetail, KbItemSummary } from './client';
import { KbApiHttpError, KbApiNetworkError } from './client';

/**
 * The three routing buckets every item belongs to (`ItemSpace` in
 * `client.ts`). `recipes`/`travel` are domain-specific; `kb` is the
 * catch-all general knowledge base (see `kb_search_knowledge`).
 */
export const SPACES = ['recipes', 'travel', 'kb'] as const satisfies readonly ItemSpace[];
const spaceSchema = z.enum(SPACES);

/**
 * Default space used by `kb_add_recipe` when `space` is omitted. `kb_search`/
 * `kb_list_recent` deliberately have NO default (omitting `space` searches/
 * lists every space -- defaulting to `recipes` there would silently hide
 * travel/kb results whenever the model forgets to pass `space`).
 * `kb_add_url` defaults to `'kb'` instead (see its own constant below) since
 * misfiling a save is cheaper to fix than a search that appears to find
 * nothing.
 */
const DEFAULT_SPACE: ItemSpace = 'recipes';

/** Default space used by `kb_add_url` when `space` is omitted. */
const DEFAULT_ADD_URL_SPACE: ItemSpace = 'kb';

/**
 * Maps a failed `KbClient` call to a short, status-specific message for the
 * calling LLM -- never the raw response body (which could echo back internal
 * details) and never the bearer token used to reach the `inst` API.
 */
function describeKbError(err: unknown): string {
	if (err instanceof KbApiHttpError) {
		switch (err.status) {
			case 401:
				return 'KB internal token rejected.';
			case 404:
				return 'Item not found.';
			case 502:
			case 503:
				return 'KB backend unavailable.';
			default:
				return `KB API request failed with status ${err.status}.`;
		}
	}
	if (err instanceof KbApiNetworkError) {
		return 'KB backend unavailable.';
	}
	return 'Unexpected error while calling the knowledge base.';
}

function kbErrorResult(err: unknown): CallToolResult {
	return { isError: true, content: [{ type: 'text', text: describeKbError(err) }] };
}

// ---------------------------------------------------------------------------
// KB_PUBLIC_URL enrichment -- `inst`'s own `/api/v1/*` responses only know
// about their relative `/api/items/:id/poster` convention URL and never know
// their own public base URL, so the hub (which does, via `KB_PUBLIC_URL`) is
// responsible for turning that into something a remote chat client can
// actually load/link, or omitting it rather than handing back a URL that
// only resolves on the tailnet.
// ---------------------------------------------------------------------------

/** `KB_PUBLIC_URL/items/:id`, or `undefined` when `KB_PUBLIC_URL` isn't configured. */
function publicItemUrl(id: string): string | undefined {
	return env.KB_PUBLIC_URL ? `${env.KB_PUBLIC_URL}/items/${id}` : undefined;
}

/** Absolutizes a `poster_url` relative path (e.g. `/api/items/x/poster`) against `KB_PUBLIC_URL`, or omits it. */
function publicPosterUrl(relativePosterUrl: string | null | undefined): string | undefined {
	if (!relativePosterUrl || !env.KB_PUBLIC_URL) return undefined;
	return `${env.KB_PUBLIC_URL}${relativePosterUrl}`;
}

type EnrichedSummary = Omit<KbItemSummary, 'poster_url'> & { poster_url?: string; url?: string };

/** Adds an absolute `url` (item page link) and rewrites `poster_url` to absolute, per the module doc comment above. */
function enrichSummary(item: KbItemSummary): EnrichedSummary {
	const { poster_url, ...rest } = item;
	return {
		...rest,
		...(publicPosterUrl(poster_url) !== undefined ? { poster_url: publicPosterUrl(poster_url) } : {}),
		...(publicItemUrl(item.id) !== undefined ? { url: publicItemUrl(item.id) } : {}),
	};
}

type EnrichedDetail = Omit<KbItemDetail, 'poster_url'> & { poster_url?: string; url?: string };

function enrichDetail(item: KbItemDetail): EnrichedDetail {
	const { poster_url, ...rest } = item;
	return {
		...rest,
		...(publicPosterUrl(poster_url) !== undefined ? { poster_url: publicPosterUrl(poster_url) } : {}),
		...(publicItemUrl(item.id) !== undefined ? { url: publicItemUrl(item.id) } : {}),
	};
}

export function renderItemLine(item: KbItemSummary): string {
	const bits = [item.title, `[${item.type ?? 'unknown'}]`];
	if (item.recipe?.total_time_min) bits.push(`${item.recipe.total_time_min} min`);
	if (item.cook_count > 0) bits.push(`cooked x${item.cook_count}`);
	if (item.tags.length) bits.push(item.tags.map((t) => `#${t}`).join(' '));
	if (item.source_url) bits.push(`— ${item.source_url}`);
	return bits.join(' ');
}

export function renderSearchText(items: KbItemSummary[], total: number): string {
	if (items.length === 0) return 'No matching items found in the knowledge base.';
	const lines = items.map((item, i) => `${i + 1}. ${renderItemLine(item)} (id: ${item.id})`);
	return `Found ${total} item(s), showing ${items.length}:\n${lines.join('\n')}`;
}

/**
 * `kb_get`'s text summary. Fixed a bug where this used `item.title`/
 * `item.source_url` as if `KbItemDetail` had those top-level (it doesn't --
 * see `client.ts`'s `KbItemDetail` doc comment): title only exists inside
 * `extraction`, and a `null` `source_url` (e.g. `platform: 'manual'` items)
 * used to print the literal string `"null"`.
 */
export function describeItemDetail(item: KbItemDetail, pageUrl: string | undefined): string {
	const title = item.extraction?.title || item.caption || `item ${item.id}`;
	const type = item.type ?? item.extraction?.type ?? 'unknown';
	const bits = [title, `[${type}]`];
	if (item.source_url) bits.push(`— ${item.source_url}`);
	if (pageUrl) bits.push(`(${pageUrl})`);
	return bits.join(' ');
}

// ---------------------------------------------------------------------------
// Output schemas -- every tool below sets `outputSchema`, so every non-error
// result MUST return `structuredContent` matching it (the SDK/clients
// validate this). Field names mirror the raw JSON `inst`'s `/api/v1/*`
// returns (see docs/API.md) plus the hub-added `url`/absolutized
// `poster_url` from the enrichment helpers above.
// ---------------------------------------------------------------------------

const actorRefOutputSchema = z.object({ id: z.string(), name: z.string() }).nullable().optional();

const recipeRecapOutputSchema = z.object({
	total_time_min: z.number().nullable(),
	servings: z.number().nullable(),
	cuisine: z.string().nullable(),
	ingredient_names: z.array(z.string()),
});

/** `KbItemSummary` (+ hub-added `url`), as returned by `kb_search`/`kb_get`/`kb_list_recent`. */
export const itemSummaryOutputSchema = z.object({
	id: z.string(),
	type: z.string().nullable(),
	space: spaceSchema,
	title: z.string(),
	summary: z.string(),
	tags: z.array(z.string()),
	lang: z.string().nullable(),
	author: z.string().nullable(),
	source_url: z.string().nullable(),
	created_at: z.number(),
	poster_url: z.string().optional(),
	url: z.string().optional(),
	recipe: recipeRecapOutputSchema.optional(),
	score: z.number().optional(),
	cook_count: z.number(),
	last_cooked_at: z.number().nullable(),
	added_by: actorRefOutputSchema,
});

export const searchOutputSchema = z.object({
	items: z.array(itemSummaryOutputSchema),
	total: z.number(),
});

export const recentOutputSchema = z.object({
	items: z.array(itemSummaryOutputSchema),
});

const transcriptOutputSchema = z
	.object({
		provider: z.string(),
		lang: z.string().nullable(),
		segments: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
		ocr_text: z.string().nullable(),
	})
	.nullable();

/** `KbItemDetail` (+ hub-added `url`), as returned by `kb_get`. */
export const itemDetailOutputSchema = z.object({
	id: z.string(),
	platform: z.string(),
	source_url: z.string().nullable(),
	author: z.string().nullable(),
	caption: z.string().nullable(),
	status: z.string(),
	type: z.string().nullable(),
	lang: z.string().nullable(),
	duration: z.number().nullable(),
	created_at: z.number(),
	updated_at: z.number(),
	poster_url: z.string().optional(),
	video_url: z.string(),
	extraction: Extraction.nullable(),
	cook_count: z.number(),
	last_cooked_at: z.number().nullable(),
	added_by: actorRefOutputSchema,
	transcript: transcriptOutputSchema.optional(),
	frames: z.array(z.object({ t_ms: z.number(), is_primary: z.boolean() })),
	versions: z.array(
		z.object({
			id: z.string(),
			version: z.number(),
			edited_by: z.string(),
			is_current: z.boolean(),
			created_at: z.number(),
		}),
	),
	url: z.string().optional(),
});

export const addUrlOutputSchema = z.object({
	id: z.string(),
	created: z.boolean(),
	status: z.string(),
	space: spaceSchema,
});

export const addRecipeOutputSchema = z.object({
	id: z.string(),
	status: z.string(),
	space: spaceSchema,
	url: z.string().optional(),
});

export const updateOutputSchema = z.object({
	extraction: Extraction,
	version: z.number(),
});

export const reanalyzeOutputSchema = z.object({
	queued: z.boolean(),
});

/** `KbCookLogEntry`, as returned by `kb_log_cook`. */
export const logCookOutputSchema = z.object({
	id: z.string(),
	cooked_at: z.number(),
	notes: z.string().nullable(),
	rating: z.number().nullable(),
	created_at: z.number(),
	cooked_by: actorRefOutputSchema,
});

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

export const searchInputSchema = z.object({
	query: z.string().min(1).describe('Free-text search query, in any of ru/en/es (no automatic translation — Meilisearch hybrid handles cross-lingual matching).'),
	space: spaceSchema
		.optional()
		.describe(
			'Restrict to one space: "recipes" (cooking) or "travel" (places/trips). Omit to search both recipes and travel (all spaces). For general facts/tips/products that are not a recipe or a travel place, use kb_search_knowledge (space=kb) instead.',
		),
	type: z.enum(['recipe', 'travel', 'purchase', 'other']).optional().describe('Restrict to one item type.'),
	tags: z.array(z.string()).optional().describe('Filter to items having all of these tags.'),
	ingredients_include: z.array(z.string()).optional().describe('Recipe-only: require these ingredient names.'),
	ingredients_exclude: z.array(z.string()).optional().describe('Recipe-only: exclude items containing these ingredient names.'),
	max_time_min: z.number().optional().describe('Recipe-only: maximum total_time_min.'),
	lang: z.enum(['ru', 'en', 'es', 'other']).optional().describe('Restrict to items in this original language.'),
	cooked: z.boolean().optional().describe('Restrict to items that have (true) or have not (false) been logged as cooked via kb_log_cook.'),
	mine: z.boolean().optional().describe('Only items added by the current user.'),
	limit: z.number().int().min(1).max(100).optional().describe('Max results (default 24).'),
	semantic_ratio: z.number().min(0).max(1).optional().describe('Weight of the semantic/embedding leg of hybrid search vs. BM25 (0=BM25 only, 1=semantic only); only effective if a Meili embedder is configured.'),
});

export const getInputSchema = z.object({
	id: z.string().describe('Item id, as returned by kb_search/kb_list_recent.'),
	include_transcript: z.boolean().optional().describe('Also return transcript segments and OCR text.'),
});

export const recentInputSchema = z.object({
	space: spaceSchema.optional().describe('Restrict to one space: "recipes", "travel", or "kb" (general notes). Omit to browse every space.'),
	type: z.enum(['recipe', 'travel', 'purchase', 'other']).optional(),
	mine: z.boolean().optional().describe('Only items added by the current user.'),
	limit: z.number().int().min(1).max(200).optional().describe('Default 30.'),
});

export const addUrlInputSchema = z.object({
	url: z.string().describe('An Instagram Reel or TikTok URL to add to the knowledge base.'),
	space: spaceSchema
		.optional()
		.describe(
			'Which space to file this under: "recipes" or "travel" if it obviously is one, otherwise "kb". Defaults to "kb" when omitted -- pick "recipes"/"travel" explicitly whenever the content is clearly a recipe or a travel place.',
		),
	note: z.string().optional().describe('Optional free-text note to attach (e.g. why you are saving it).'),
});

export const updateInputSchema = z.object({
	id: z.string(),
	patch: z
		.record(z.string(), z.unknown())
		.describe(
			'Partial ExtractionFlat fields to merge onto the current extraction: title, summary, tags, type, and type-specific fields (ingredients/steps/total_time_min/servings/cuisine/diet for recipe; places for travel; products for purchase; key_points for other).',
		),
});

export const reanalyzeInputSchema = z.object({
	id: z.string(),
});

export const addRecipeInputSchema = z.object({
	extraction: Extraction.optional().describe(
		'The full structured recipe/travel/purchase/other entry, in the same shape kb_get returns. Prefer this whenever you already have the recipe/place/product fully written out in the conversation (e.g. you just wrote the recipe for the user and they asked you to save it) -- fill every field you can from context, do not ask the user to repeat anything.',
	),
	text: z.string().min(1).optional().describe(
		'Raw unstructured text to be parsed into a recipe/travel/purchase/other entry by the knowledge base itself. Only use this when you do NOT already have a structured extraction (e.g. saving a raw note verbatim) -- otherwise prefer `extraction`.',
	),
	space: spaceSchema.optional().describe('Which space to file this under: "recipes", "travel", or "kb" (everything else -- facts, tips, products). Defaults to "recipes".'),
	note: z.string().optional().describe('Optional free-text note to attach (e.g. why you are saving it).'),
});

export const searchKnowledgeInputSchema = z.object({
	query: z.string().min(1).describe('Free-text search query, in any of ru/en/es.'),
	tags: z.array(z.string()).optional().describe('Filter to items having all of these tags.'),
	lang: z.enum(['ru', 'en', 'es', 'other']).optional().describe('Restrict to items in this original language.'),
	limit: z.number().int().min(1).max(100).optional().describe('Max results (default 24).'),
	semantic_ratio: z.number().min(0).max(1).optional().describe('Weight of the semantic/embedding leg of hybrid search vs. BM25 (0=BM25 only, 1=semantic only); only effective if a Meili embedder is configured.'),
	include_all_spaces: z.boolean().optional().describe('Also search the recipes/travel spaces instead of restricting to kb. Rarely needed -- use kb_search for recipes/travel questions instead.'),
});

export const logCookInputSchema = z.object({
	id: z.string().describe('Item id, as returned by kb_search/kb_list_recent/kb_get.'),
	cooked_at: z.number().optional().describe('Unix ms timestamp of when it was cooked. Defaults to now.'),
	notes: z.string().max(2000).optional().describe('What was changed/noticed this time, in free text.'),
	rating: z.number().int().min(1).max(5).optional().describe('1-5 rating for this cook.'),
});

export const TOOL_NAMES = [
	'kb_search',
	'kb_search_knowledge',
	'kb_get',
	'kb_list_recent',
	'kb_add_url',
	'kb_add_recipe',
	'kb_update',
	'kb_reanalyze',
	'kb_log_cook',
] as const;

export function registerVideoKbTools(server: McpServer, client: KbClient, opts: { actorId?: string } = {}): void {
	const mineFilter = (mine: boolean | undefined): { added_by?: string } | undefined => {
		if (!mine) return {};
		return opts.actorId ? { added_by: opts.actorId } : undefined;
	};
	const noActorResult: CallToolResult = { isError: true, content: [{ type: 'text', text: '`mine` needs an authenticated user.' }] };

	server.registerTool(
		'kb_search',
		{
			title: 'Search recipes or travel places',
			description:
				'Search saved Instagram/TikTok items across the "recipes" and "travel" spaces by free-text query and filters (pass `space` to restrict to just one; `mine:true` limits it to items the current user added). Use this before answering questions like "what should I cook" or "where should I go" so answers are grounded in the saved items, and always cite source_url when referencing a result. For anything that is not a recipe or a travel place (general facts, tips, products, notes), use kb_search_knowledge instead.',
			inputSchema: searchInputSchema,
			outputSchema: searchOutputSchema,
			annotations: { readOnlyHint: true, title: 'Search knowledge base' },
		},
		async (args) => {
			try {
				const { mine, ...rest } = args;
				const filter = mineFilter(mine);
				if (!filter) return noActorResult;
				const result = await client.search({ q: args.query, ...rest, ...filter });
				const items = result.items.map(enrichSummary);
				return {
					content: [{ type: 'text', text: renderSearchText(result.items, result.total) }],
					structuredContent: { items, total: result.total },
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_search_knowledge',
		{
			title: 'Search the general knowledge base',
			description:
				'Search the general knowledge base: tips, facts, products and anything saved that\'s not a recipe or a travel place. Restricted to space="kb" by default; pass include_all_spaces:true to also search recipes/travel (rarely needed -- prefer kb_search for those).',
			inputSchema: searchKnowledgeInputSchema,
			outputSchema: searchOutputSchema,
			annotations: { readOnlyHint: true, title: 'Search general knowledge base' },
		},
		async (args) => {
			try {
				const space: ItemSpace | undefined = args.include_all_spaces ? undefined : 'kb';
				const result = await client.search({
					q: args.query,
					tags: args.tags,
					lang: args.lang,
					limit: args.limit,
					semantic_ratio: args.semantic_ratio,
					space,
				});
				const items = result.items.map(enrichSummary);
				return {
					content: [{ type: 'text', text: renderSearchText(result.items, result.total) }],
					structuredContent: { items, total: result.total },
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_get',
		{
			title: 'Get one knowledge base item',
			description: 'Fetch the full record for one item by id: metadata, current extraction, and (optionally) transcript/OCR text.',
			inputSchema: getInputSchema,
			outputSchema: itemDetailOutputSchema,
			annotations: { readOnlyHint: true, title: 'Get item' },
		},
		async (args) => {
			try {
				const item = await client.getItem(args.id, args.include_transcript);
				const enriched = enrichDetail(item);
				return {
					content: [{ type: 'text', text: describeItemDetail(item, enriched.url) }],
					structuredContent: enriched as unknown as Record<string, unknown>,
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_list_recent',
		{
			title: 'List recently added items',
			description: 'List the most recently added knowledge base items, newest first, across every space unless `space` restricts it to one ("recipes", "travel", or "kb"); `mine:true` limits it to items the current user added. Use to browse what was saved lately.',
			inputSchema: recentInputSchema,
			outputSchema: recentOutputSchema,
			annotations: { readOnlyHint: true, title: 'Recent items' },
		},
		async (args) => {
			try {
				const { mine, ...rest } = args;
				const filter = mineFilter(mine);
				if (!filter) return noActorResult;
				const result = await client.recent({ ...rest, ...filter });
				const items = result.items.map(enrichSummary);
				return {
					content: [{ type: 'text', text: renderSearchText(result.items, result.items.length) }],
					structuredContent: { items },
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_add_url',
		{
			title: 'Add a URL to the knowledge base',
			description:
				'Queue an Instagram Reel or TikTok URL for download and analysis, filed under one space. Pick space:"recipes" or space:"travel" whenever it is obviously a recipe or a travel place; otherwise omit it (defaults to "kb"). Dedupes by canonical URL/shortcode — safe to call again on the same link (re-adding with a different `space` moves it, last writer wins).',
			inputSchema: addUrlInputSchema,
			outputSchema: addUrlOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, title: 'Add URL' },
		},
		async (args) => {
			try {
				const space = args.space ?? DEFAULT_ADD_URL_SPACE;
				const result = await client.addUrl(args.url, args.note, space);
				return {
					content: [
						{
							type: 'text',
							text: result.created ? `Queued new item ${result.id} (status: ${result.status}).` : `URL already known as item ${result.id} (status: ${result.status}).`,
						},
					],
					structuredContent: result,
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_add_recipe',
		{
			title: 'Save a recipe/travel/purchase entry with no video',
			description:
				'Save a recipe (or travel place / general note) that already exists in this conversation to the knowledge base — no video involved. Filed under one space (defaults to "recipes"; pass space:"travel" or space:"kb" for places/general notes). ' +
				'When the user asks to save/remember something you just wrote or discussed (e.g. "сохрани этот рецепт", "save this recipe"), call this immediately with the content taken from the conversation instead of asking the user to repeat it. ' +
				'Prefer `extraction` (fully structured) whenever you already have the complete recipe/place/product written out; use `text` only for raw, not-yet-structured input. After saving, `kb_search`/`kb_search_knowledge`/`kb_get` will find the new item.',
			inputSchema: addRecipeInputSchema,
			outputSchema: addRecipeOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, title: 'Save item (no video)' },
		},
		async (args) => {
			if ((args.extraction != null) === (args.text != null)) {
				return {
					isError: true,
					content: [{ type: 'text', text: 'Provide exactly one of `extraction` or `text`.' }],
				};
			}
			try {
				const space = args.space ?? DEFAULT_SPACE;
				const result = await client.addManual({
					extraction: args.extraction,
					text: args.text,
					note: args.note,
					space,
					origin: 'mcp',
				});
				const fullUrl = publicItemUrl(result.id);
				const title = args.extraction?.title ?? (args.text ? args.text.slice(0, 60) : 'item');
				return {
					content: [{ type: 'text', text: `Saved: ${title} → ${fullUrl ?? result.id}` }],
					// `POST /api/v1/items/manual` doesn't echo `space` back (see
					// `client.ts`'s `addManual` doc comment / `../../inst/docs/API.md`)
					// -- it's always exactly what we requested (no dedupe/overwrite
					// path for manual items), so echo the resolved input value.
					structuredContent: { id: result.id, status: result.status, space, ...(fullUrl ? { url: fullUrl } : {}) },
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_update',
		{
			title: 'Edit a knowledge base item',
			description: 'Merge a partial patch onto an item\'s current extraction (title/summary/tags/type-specific fields) and save it as a new version.',
			inputSchema: updateInputSchema,
			outputSchema: updateOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, title: 'Update item' },
		},
		async (args) => {
			try {
				const result = await client.patchExtraction(args.id, args.patch);
				return {
					content: [{ type: 'text', text: `Saved version ${result.version} for item ${args.id}.` }],
					structuredContent: result as unknown as Record<string, unknown>,
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_reanalyze',
		{
			title: 'Re-run analysis on an item',
			description: 'Re-enqueue the analyze stage (an LLM call) for an item, e.g. after fixing its transcript or changing type. Idempotent if already queued.',
			inputSchema: reanalyzeInputSchema,
			outputSchema: reanalyzeOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, title: 'Reanalyze item' },
		},
		async (args) => {
			try {
				const result = await client.reanalyze(args.id);
				return {
					content: [{ type: 'text', text: result.queued ? `Reanalyze queued for ${args.id}.` : `Reanalyze was already queued for ${args.id}.` }],
					structuredContent: result,
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);

	server.registerTool(
		'kb_log_cook',
		{
			title: 'Log that you cooked a saved recipe',
			description:
				'Log a "cooked this" entry for a saved recipe item: when, what changed (notes), and an optional 1-5 rating. ' +
				'When the user says they cooked a recipe and what they changed, call kb_log_cook with the item id (look it up via kb_search/kb_get first if you only have the name).',
			inputSchema: logCookInputSchema,
			outputSchema: logCookOutputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, title: 'Log a cook' },
		},
		async (args) => {
			try {
				const { id, ...rest } = args;
				const result = await client.logCook(id, rest);
				const bits = [`Logged cook for ${id}`];
				if (result.rating) bits.push(`rating ${result.rating}/5`);
				if (result.notes) bits.push(`("${result.notes}")`);
				return {
					content: [{ type: 'text', text: `${bits.join(' ')}.` }],
					structuredContent: result,
				};
			} catch (err) {
				return kbErrorResult(err);
			}
		},
	);
}

export type { KbItemDetail, KbCookLogEntry };
export { describeKbError };
