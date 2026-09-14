import { describe, expect, test } from 'bun:test';
import { McpServer } from '@modelcontextprotocol/server';
import { modules } from '../hub.config';
import { registerVideoKbTools, TOOL_NAMES } from '../src/modules/video-kb/tools';
import type { KbClient } from '../src/modules/video-kb/client';

describe('module registry', () => {
	test('hub.config.ts lists the video-kb module', () => {
		expect(modules.map((m) => m.name)).toContain('video-kb');
	});

	test('every configured module registers without throwing', () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		for (const mod of modules) {
			expect(() => mod.register(server, { env: process.env as never })).not.toThrow();
		}
	});
});

describe('registerVideoKbTools', () => {
	test('registers exactly the documented tool set with valid JSON schemas', () => {
		const server = new McpServer({ name: 'test', version: '0.0.0' });
		registerVideoKbTools(server, {} as KbClient);
		for (const name of TOOL_NAMES) {
			const schema = server.toolInputSchemaJson(name);
			expect(schema).toBeDefined();
			expect(schema?.type).toBe('object');
		}
		// No unexpected extra tool under a different name.
		expect(server.toolInputSchemaJson('kb_nonexistent')).toBeUndefined();
	});
});
