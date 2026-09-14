import type { HubModule } from '../types';
import { createDefaultKbClient } from './client';
import { registerVideoKbTools } from './tools';

/**
 * `video-kb`: bridges the hub to the `inst` app's internal `/api/v1/*` (see
 * `../../../inst/docs/API.md`). One shared `KbClient` per process — module
 * registration itself is cheap and per-request (fresh `McpServer` per
 * `createMcpHandler` call, see `docs/research/mcp-hub.md`), but the HTTP
 * client and its config don't need to be.
 */
export const videoKbModule: HubModule = {
	name: 'video-kb',
	register(server) {
		const client = createDefaultKbClient();
		registerVideoKbTools(server, client);
	},
};
