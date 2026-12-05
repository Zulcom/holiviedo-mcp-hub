import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Child process + throwaway DATA_DIR: src/env.ts freezes DATA_DIR at first import.
describe('public sign-up is closed, first-run setup still works', () => {
	let dataDir: string;
	let proc: ReturnType<typeof Bun.spawn>;
	let base: string;

	const userCount = () => {
		const database = new Database(join(dataDir, 'hub.db'), { readonly: true });
		try {
			return (database.query('select count(*) as c from user').get() as { c: number }).c;
		} finally {
			database.close();
		}
	};

	const post = (path: string, body: unknown) =>
		fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

	beforeAll(async () => {
		dataDir = mkdtempSync(join(tmpdir(), 'mcp-hub-auth-'));
		proc = Bun.spawn(['bun', join(import.meta.dir, 'fixtures', 'serve.ts')], {
			env: {
				...process.env,
				DATA_DIR: dataDir,
				BASE_URL: 'http://127.0.0.1:8787',
				HUB_ADMIN_EMAIL: '',
				HUB_ADMIN_PASSWORD: '',
			},
			stdout: 'pipe',
			stderr: 'inherit',
		});
		const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
		const decoder = new TextDecoder();
		let output = '';
		for (;;) {
			const { value, done } = await reader.read();
			if (done) throw new Error(`server exited before listening:\n${output}`);
			output += decoder.decode(value);
			const match = output.match(/PORT=(\d+)/);
			if (match) {
				base = `http://127.0.0.1:${match[1]}`;
				break;
			}
		}
	}, 60_000);

	afterAll(async () => {
		proc.kill();
		await proc.exited;
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});

	const signUpPaths = ['/api/auth/sign-up/email', '/api/auth/SIGN-UP/email', '/api/auth//sign-up/email', '/api/auth/%73ign-up/email', '/api/auth/%2Fsign-up/email'];

	test.each(signUpPaths)('POST %s -> 404 and no user created', async (path) => {
		const res = await post(path, { name: 'Mallory', email: 'mallory@example.com', password: 'correct horse battery' });
		expect(res.status).toBe(404);
		expect(userCount()).toBe(0);
	});

	test('setup rejects a too-short password and leaves the slot free', async () => {
		const res = await post('/api/setup', { email: 'admin@example.com', password: 'short' });
		expect(res.status).toBe(400);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('signup_failed');
		expect(userCount()).toBe(0);
	});

	test('first-run /api/setup creates a user who can sign in', async () => {
		const res = await post('/api/setup', { email: 'admin@example.com', password: 'correct horse battery' });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true, email: 'admin@example.com' });
		expect(userCount()).toBe(1);

		const signIn = await post('/api/auth/sign-in/email', { email: 'admin@example.com', password: 'correct horse battery' });
		expect(signIn.status).toBe(200);
		expect(((await signIn.json()) as { user: { email: string } }).user.email).toBe('admin@example.com');

		const wrong = await post('/api/auth/sign-in/email', { email: 'admin@example.com', password: 'wrong password!!' });
		expect(wrong.status).toBe(401);
	});

	test('second /api/setup -> 403 already_initialized', async () => {
		const res = await post('/api/setup', { email: 'other@example.com', password: 'another long password' });
		expect(res.status).toBe(403);
		expect(((await res.json()) as { error: { code: string } }).error.code).toBe('already_initialized');
		expect(userCount()).toBe(1);
	});

	test('sign-up stays closed after setup', async () => {
		const res = await post('/api/auth/sign-up/email', { name: 'Mallory', email: 'mallory@example.com', password: 'correct horse battery' });
		expect(res.status).toBe(404);
		expect(userCount()).toBe(1);
	});
});
