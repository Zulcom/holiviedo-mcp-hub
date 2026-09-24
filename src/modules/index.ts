import { McpServer } from '@modelcontextprotocol/server';
import { modules } from '../../hub.config';
import type { HubModuleContext } from './types';
import { env } from '../env';

export { modules };

/**
 * Builds a fresh `McpServer` with every configured module registered. Called
 * once per HTTP request by `createMcpHandler`'s factory (see
 * `src/server.ts`) — modules must be cheap to register (any real setup, like
 * `KbClient` construction, should happen once at module-load time instead;
 * see `video-kb/index.ts`).
 */
export function buildMcpServer(ctx: { authInfo?: HubModuleContext['authInfo'] }): McpServer {
	const server = new McpServer(
		{ name: 'holiviedo', title: 'Holiviedo', version: '0.1.0' },
		{
			instructions:
				'Holiviedo: a personal knowledge base of saved Instagram Reels/TikToks and manually-saved notes, organized into three spaces -- ' +
				'`recipes` (cooking: ingredients, steps, techniques), `travel` (places, trips, things to do/see), and `kb` (everything else: general facts, tips, product notes, anything that is not a recipe or a travel place). ' +
				'Each item has a transcript-derived structured extraction. ' +
				'Prefer kb_search (searches recipes+travel by default; pass space:"recipes" or space:"travel" to narrow it) before answering domain questions like "what should I cook tonight" or "where should I stay" -- ground answers in returned items rather than general knowledge. ' +
				'For anything else the user might have saved -- a tip, a fact, a product, a note that is not a recipe or a travel place -- use kb_search_knowledge (space=kb) instead. ' +
				'Always cite each item\'s source_url when referencing it in an answer. Use kb_add_url to save new links the user mentions -- pass space:"recipes" or space:"travel" whenever the link obviously is one, otherwise omit it (defaults to "kb") -- and kb_update to fix mistakes in a saved extraction. ' +
				'When the user asks to save/remember a recipe (or a place, or any other note) that already appears in this conversation -- something you just wrote or discussed, with no video involved -- call kb_add_recipe right away with the content taken from the conversation, fully structured in `extraction` whenever possible, and the right `space`, instead of asking the user to repeat it. Confirm the save with the item\'s title and link. Afterwards, kb_search/kb_search_knowledge will find it like any other saved item. ' +
					'When the user says they cooked a recipe and what they changed, call kb_log_cook with that item\'s id right away (look it up via kb_search/kb_get first if you only have its name) -- kb_search also accepts a `cooked` filter to find recipes already (or not yet) cooked.',
		},
	);

	const moduleCtx: HubModuleContext = { authInfo: ctx.authInfo, env };
	for (const mod of modules) {
		mod.register(server, moduleCtx);
	}
	return server;
}
