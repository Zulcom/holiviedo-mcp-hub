import type { McpServer } from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import type { env } from '../env';

/** Per-request context every module's `register` receives. */
export interface HubModuleContext {
	authInfo?: AuthInfo;
	env: typeof env;
}

/** A pluggable set of MCP tools/resources/prompts contributed to the hub. */
export interface HubModule {
	name: string;
	register(server: McpServer, ctx: HubModuleContext): void;
}
