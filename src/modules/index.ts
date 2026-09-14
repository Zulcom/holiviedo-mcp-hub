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
		{ name: 'personal-hub', version: '0.1.0' },
		{
			instructions:
				'Personal knowledge base of saved Instagram Reels/TikToks: recipes, travel tips, and purchases, each with a transcript-derived structured extraction. ' +
				'Prefer the video-kb module\'s kb_search tool before answering domain questions like "what should I cook tonight" or "where should I stay" -- ground answers in returned items rather than general knowledge. ' +
				'Always cite each item\'s source_url when referencing it in an answer. Use kb_add_url to save new links the user mentions, and kb_update to fix mistakes in a saved extraction.',
		},
	);

	const moduleCtx: HubModuleContext = { authInfo: ctx.authInfo, env };
	for (const mod of modules) {
		mod.register(server, moduleCtx);
	}
	return server;
}
