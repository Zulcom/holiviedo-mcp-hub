import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Child processes + throwaway DATA_DIR: src/env.ts freezes DATA_DIR at first import.
describe('scripts/user.ts', () => {
	let dataDir: string;

	const run = async (...args: string[]) => {
		const proc = Bun.spawn(['bun', join(import.meta.dir, '..', 'scripts', 'user.ts'), ...args], {
			env: { ...process.env, DATA_DIR: dataDir, BASE_URL: 'http://127.0.0.1:8787' },
			stdout: 'pipe',
			stderr: 'pipe',
		});
		const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
		return { stdout, stderr, code };
	};

	const withDb = <T>(fn: (database: Database) => T): T => {
		const database = new Database(join(dataDir, 'hub.db'), { readonly: true });
		try {
			return fn(database);
		} finally {
			database.close();
		}
	};

	beforeAll(async () => {
		dataDir = mkdtempSync(join(tmpdir(), 'mcp-hub-user-'));
		const migrate = Bun.spawn(['bun', join(import.meta.dir, 'fixtures', 'migrate.ts')], {
			env: { ...process.env, DATA_DIR: dataDir, BASE_URL: 'http://127.0.0.1:8787' },
			stdout: 'inherit',
			stderr: 'inherit',
		});
		expect(await migrate.exited).toBe(0);
	}, 60_000);

	afterAll(() => {
		rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});

	test('add writes a 0600 credentials file, prints only its path and the id', async () => {
		const { stdout, code } = await run('add', '--email', 'Wife.Name@Example.com', '--name', 'Wife');
		expect(code).toBe(0);
		const file = join(dataDir, 'new-user-wife.name.txt');
		expect(stdout).toContain(file);
		const [email, password, rest] = readFileSync(file, 'utf8').split('\n');
		expect(email).toBe('Wife.Name@Example.com');
		expect(password!.length).toBeGreaterThanOrEqual(24);
		expect(rest).toBe('');
		expect(stdout).not.toContain(password!);
		if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);

		const row = withDb((d) => d.query('select id, name from user where email = ?').get('wife.name@example.com')) as { id: string; name: string };
		expect(row.name).toBe('Wife');
		expect(stdout).toContain(row.id);
	});

	test('the generated password signs in through better-auth', async () => {
		const [email, password] = readFileSync(join(dataDir, 'new-user-wife.name.txt'), 'utf8').split('\n');
		const env = { ...process.env, DATA_DIR: dataDir, BASE_URL: 'http://127.0.0.1:8787' };
		const ok = Bun.spawn(['bun', join(import.meta.dir, 'fixtures', 'signin.ts'), email!, password!], { env, stdout: 'pipe', stderr: 'pipe' });
		expect(await ok.exited).toBe(0);
		const bad = Bun.spawn(['bun', join(import.meta.dir, 'fixtures', 'signin.ts'), email!, 'not the password'], { env, stdout: 'pipe', stderr: 'pipe' });
		expect(await bad.exited).toBe(1);
	});

	test('add refuses to overwrite a credentials file and rolls the file back when the email is taken', async () => {
		const clash = await run('add', '--email', 'wife.name@example.com', '--name', 'Again');
		expect(clash.code).toBe(1);
		expect(clash.stderr).toContain('cannot write');

		rmSync(join(dataDir, 'new-user-wife.name.txt'));
		const taken = await run('add', '--email', 'Wife.Name@example.com', '--name', 'Dup');
		expect(taken.code).toBe(1);
		expect(taken.stderr).toContain('add failed');
		expect(existsSync(join(dataDir, 'new-user-wife.name.txt'))).toBe(false);
		expect(withDb((d) => (d.query('select count(*) as c from user').get() as { c: number }).c)).toBe(1);
	});

	test('rename updates the display name', async () => {
		const { code } = await run('rename', '--email', 'wife.name@example.com', '--name', 'Новое Имя');
		expect(code).toBe(0);
		expect(withDb((d) => (d.query('select name from user').get() as { name: string }).name)).toBe('Новое Имя');
	});

	test('rename of an unknown email fails', async () => {
		const { code, stderr } = await run('rename', '--email', 'nobody@example.com', '--name', 'X');
		expect(code).toBe(1);
		expect(stderr).toContain('No user');
	});

	test('list prints id, email, name, createdAt', async () => {
		const { code, stdout } = await run('list');
		expect(code).toBe(0);
		const row = withDb((d) => d.query('select id from user').get()) as { id: string };
		const cols = stdout.trim().split('\n')[0]!.split('\t');
		expect(cols[0]).toBe(row.id);
		expect(cols[1]).toBe('wife.name@example.com');
		expect(cols[2]).toBe('Новое Имя');
		expect(Number.isNaN(Date.parse(cols[3]!))).toBe(false);
	});
});
