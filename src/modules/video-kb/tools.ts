import * as z from 'zod/v4';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { Extraction } from '@inst/schema';
import { env } from '../../env';
import type { KbClient, KbItemDetail, KbItemSummary } from './client';
import { KbApiHttpError, KbApiNetworkError } from './client';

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

export function renderItemLine(item: KbItemSummary): string {
	const bits = [item.title, `[${item.type}]`];
	if (item.recipe?.total_time_min) bits.push(`${item.recipe.total_time_min} min`);
	if (item.tags.length) bits.push(item.tags.map((t) => `#${t}`).join(' '));
	bits.push(`— ${item.source_url}`);
	return bits.join(' ');
}

export function renderSearchText(items: KbItemSummary[], total: number): string {
	if (items.length === 0) return 'No matching items found in the knowledge base.';
	const lines = items.map((item, i) => `${i + 1}. ${renderItemLine(item)} (id: ${item.id})`);
	return `Found ${total} item(s), showing ${items.length}:\n${lines.join('\n')}`;
}

export const searchInputSchema = z.object({
	query: z.string().min(1).describe('Free-text search query, in any of ru/en/es (no automatic translation — Meilisearch hybrid handles cross-lingual matching).'),
	type: z.enum(['recipe', 'travel', 'purchase', 'other']).optional().describe('Restrict to one item type.'),
	tags: z.array(z.string()).optional().describe('Filter to items having all of these tags.'),
	ingredients_include: z.array(z.string()).optional().describe('Recipe-only: require these ingredient names.'),
	ingredients_exclude: z.array(z.string()).optional().describe('Recipe-only: exclude items containing these ingredient names.'),
	max_time_min: z.number().optional().describe('Recipe-only: maximum total_time_min.'),
	lang: z.enum(['ru', 'en', 'es', 'other']).optional().describe('Restrict to items in this original language.'),
	limit: z.number().int().min(1).max(100).optional().describe('Max results (default 24).'),
	semantic_ratio: z.number().min(0).max(1).optional().describe('Weight of the semantic/embedding leg of hybrid search vs. BM25 (0=BM25 only, 1=semantic only); only effective if a Meili embedder is configured.'),
});

export const searchOutputSchema = z.object({
	items: z.array(z.record(z.string(), z.unknown())),
	total: z.number(),
});

export const getInputSchema = z.object({
	id: z.string().describe('Item id, as returned by kb_search/kb_list_recent.'),
	include_transcript: z.boolean().optional().describe('Also return transcript segments and OCR text.'),
});

export const recentInputSchema = z.object({
	type: z.enum(['recipe', 'travel', 'purchase', 'other']).optional(),
	limit: z.number().int().min(1).max(200).optional().describe('Default 30.'),
});

export const addUrlInputSchema = z.object({
	url: z.string().describe('An Instagram Reel or TikTok URL to add to the knowledge base.'),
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
	note: z.string().optional().describe('Optional free-text note to attach (e.g. why you are saving it).'),
});

export const TOOL_NAMES = [
	'kb_search',
	'kb_get',
	'kb_list_recent',
	'kb_add_url',
	'kb_add_recipe',
	'kb_update',
	'kb_reanalyze',
] as const;

export function registerVideoKbTools(server: McpServer, client: KbClient): void {
	server.registerTool(
		'kb_search',
		{
			title: 'Search the video knowledge base',
			description:
				'Search saved Instagram/TikTok items (recipes, travel tips, purchases) by free-text query and filters. Use this before answering questions like "what should I cook" or "where should I go" so answers are grounded in the saved items, and always cite source_url when referencing a result.',
			inputSchema: searchInputSchema,
			outputSchema: searchOutputSchema,
			annotations: { readOnlyHint: true, title: 'Search knowledge base' },
		},
		async (args) => {
			try {
				const result = await client.search({ q: args.query, ...args });
				return {
					content: [{ type: 'text', text: renderSearchText(result.items, result.total) }],
					structuredContent: result,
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
			annotations: { readOnlyHint: true, title: 'Get item' },
		},
		async (args) => {
			try {
				const item = await client.getItem(args.id, args.include_transcript);
				return {
					content: [{ type: 'text', text: `${item.title} [${item.type}] — ${item.source_url}` }],
					structuredContent: item as unknown as Record<string, unknown>,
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
			description: 'List the most recently added knowledge base items, newest first. Use to browse what was saved lately.',
			inputSchema: recentInputSchema,
			annotations: { readOnlyHint: true, title: 'Recent items' },
		},
		async (args) => {
			try {
				const result = await client.recent(args);
				return {
					content: [{ type: 'text', text: renderSearchText(result.items, result.items.length) }],
					structuredContent: result,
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
			description: 'Queue an Instagram Reel or TikTok URL for download and analysis. Dedupes by canonical URL/shortcode — safe to call again on the same link.',
			inputSchema: addUrlInputSchema,
			annotations: { readOnlyHint: false, destructiveHint: false, title: 'Add URL' },
		},
		async (args) => {
			try {
				const result = await client.addUrl(args.url, args.note);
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
				'Save a recipe (or travel tip / purchase / other note) that already exists in this conversation to the knowledge base — no video involved. ' +
				'When the user asks to save/remember something you just wrote or discussed (e.g. "сохрани этот рецепт", "save this recipe"), call this immediately with the content taken from the conversation instead of asking the user to repeat it. ' +
				'Prefer `extraction` (fully structured) whenever you already have the complete recipe/place/product written out; use `text` only for raw, not-yet-structured input. After saving, `kb_search`/`kb_get` will find the new item.',
			inputSchema: addRecipeInputSchema,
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
				const result = await client.addManual({
					extraction: args.extraction,
					text: args.text,
					note: args.note,
					origin: 'mcp',
				});
				const fullUrl = env.KB_PUBLIC_URL ? `${env.KB_PUBLIC_URL}${result.url}` : undefined;
				const title = args.extraction?.title ?? (args.text ? args.text.slice(0, 60) : 'item');
				return {
					content: [{ type: 'text', text: `Saved: ${title} → ${fullUrl ?? result.id}` }],
					structuredContent: { id: result.id, status: result.status, ...(fullUrl ? { url: fullUrl } : {}) },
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
}

export type { KbItemDetail };
export { describeKbError };
