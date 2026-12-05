import type { HubModule, HubModuleContext } from '../types';
import type { KbClient } from './client';
import { createDefaultKbClient } from './client';
import { registerVideoKbTools } from './tools';

async function lookupUserName(id: string): Promise<string | undefined> {
	const { findUserName } = await import('../../users');
	return findUserName(id);
}

/** The shared `KbClient` bound to the authenticated hub user, or unbound when the request has none. */
export function clientForContext(
	base: KbClient,
	ctx: Pick<HubModuleContext, 'authInfo'>,
	lookupName: (id: string) => Promise<string | undefined> = lookupUserName,
): { client: KbClient; actorId?: string } {
	const userId = ctx.authInfo?.extra?.userId;
	if (typeof userId !== 'string' || !userId) return { client: base };
	let actor: Promise<{ id: string; name?: string }> | undefined;
	const resolve = () =>
		(actor ??= lookupName(userId)
			.catch(() => undefined)
			.then((name) => ({ id: userId, ...(name ? { name } : {}) })));
	return { client: base.withActor(resolve), actorId: userId };
}

/**
 * `video-kb`: bridges the hub to the `inst` app's internal `/api/v1/*` (see
 * `../../../inst/docs/API.md`). One shared `KbClient` per process — module
 * registration itself is cheap and per-request (fresh `McpServer` per
 * `createMcpHandler` call, see `docs/research/mcp-hub.md`), but the HTTP
 * client and its config don't need to be.
 */
export const videoKbModule: HubModule = {
	name: 'video-kb',
	register(server, ctx) {
		const { client, actorId } = clientForContext(createDefaultKbClient(), ctx);
		registerVideoKbTools(server, client, { actorId });
	},
};
