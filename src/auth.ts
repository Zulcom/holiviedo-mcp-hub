import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { betterAuth } from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { mcp } from '@better-auth/mcp';
import { cimd } from '@better-auth/cimd';
import { AUTH_BASE_PATH, DB_PATH, MCP_RESOURCE_URL, env } from './env';
import { fetchClientMetadataResource } from './safe-fetch';

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');

/**
 * Whether the CIMD plugin (unauthenticated Client ID Metadata Document
 * discovery — what Claude's custom connectors need) is wired in. Flip to
 * `false` here (or make it env-driven) if `cimd()` ever needs to be dropped
 * for a DCR-only deployment; see README "Deviations".
 */
export const CIMD_ENABLED = true;

const plugins = [
	jwt(),
	mcp({
		resource: MCP_RESOURCE_URL,
		loginPage: '/login',
		consentPage: '/consent',
		allowDynamicClientRegistration: true,
		allowUnauthenticatedClientRegistration: true,
	}),
	...(CIMD_ENABLED
		? [
				cimd({
					metadataProfile: 'mcp-2026-07-28',
					fetchClientMetadataResource,
				}),
			]
		: []),
];

export const auth = betterAuth({
	database: db,
	baseURL: env.BASE_URL,
	basePath: AUTH_BASE_PATH,
	secret: env.BETTER_AUTH_SECRET,
	emailAndPassword: {
		enabled: true,
		disableSignUp: true,
	},
	plugins,
});
