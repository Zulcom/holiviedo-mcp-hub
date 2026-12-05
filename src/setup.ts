import type { Database } from 'bun:sqlite';
import { z } from 'zod';
import { auth, db } from './auth';
import { env } from './env';

interface SetupBody {
	email?: string;
	password?: string;
	name?: string;
}

function countUsers(database: Database): number {
	const row = database.query('select count(*) as c from user').get() as { c: number } | undefined;
	return row?.c ?? 0;
}

db.exec("CREATE TABLE IF NOT EXISTS hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");

/**
 * Atomically claims the one-time "create the first user" slot.
 *
 * The naive `countUsers() > 0` check is a classic check-then-act race: two
 * concurrent `POST /api/setup` requests can both observe zero users and both
 * proceed to `signUpEmail`. This wraps the check and a unique marker insert
 * (`hub_meta.setup_done`) in one `BEGIN IMMEDIATE` transaction, which grabs
 * bun:sqlite's single write lock synchronously — the loser either blocks
 * until the winner commits (then sees the marker and returns `false`), or
 * gets `SQLITE_BUSY` if it can't acquire the lock, which we also treat as
 * "lost the race". Returns `true` only for the single caller allowed to
 * proceed to `signUpEmail`.
 *
 * Takes an explicit `database` (defaulting to the app's singleton `db`) so
 * `tests/setup.test.ts` can exercise the exact concurrency logic against a
 * throwaway `bun:sqlite` handle, without going through `./auth`'s
 * process-wide `./env` singleton (see the comment on `verifyAccessToken` in
 * `./verify-token.ts` for why that singleton can't be safely repointed from
 * a test once another test file has imported it).
 */
export function claimSetupSlot(database: Database = db): boolean {
	database.exec("CREATE TABLE IF NOT EXISTS hub_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
	try {
		database.exec('BEGIN IMMEDIATE');
	} catch {
		return false;
	}
	try {
		const claimed = database.query("SELECT 1 FROM hub_meta WHERE key = 'setup_done'").get();
		if (claimed || countUsers(database) > 0) {
			database.exec('COMMIT');
			return false;
		}
		database.query("INSERT INTO hub_meta (key, value) VALUES ('setup_done', ?)").run(new Date().toISOString());
		database.exec('COMMIT');
		return true;
	} catch (err) {
		try {
			database.exec('ROLLBACK');
		} catch {
			// nothing more we can do; the outer catch rethrows the original error
		}
		throw err;
	}
}

async function createFirstUser({ name, email, password }: { name: string; email: string; password: string }): Promise<void> {
	if (!z.email().safeParse(email).success) throw new Error('Invalid email');
	const ctx = await auth.$context;
	const { minPasswordLength, maxPasswordLength } = ctx.password.config;
	if (password.length < minPasswordLength) throw new Error('Password too short');
	if (password.length > maxPasswordLength) throw new Error('Password too long');
	const hash = await ctx.password.hash(password);
	const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, { method: 'email-password' });
	try {
		await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: hash });
	} catch (err) {
		await ctx.internalAdapter.deleteUser(user.id);
		throw err;
	}
}

/** Releases a claimed slot after user creation failed, so a retry with a fixed body isn't locked out forever. */
export function releaseSetupSlot(database: Database = db): void {
	try {
		database.query("DELETE FROM hub_meta WHERE key = 'setup_done'").run();
	} catch {
		// best-effort: worst case the operator has to clear the marker manually
	}
}

/**
 * `POST /api/setup` — creates the first (and only) user. Public sign-up is
 * disabled (`disableSignUp` in `./auth`, which also blocks `signUpEmail`), so
 * this route writes the user through better-auth's internal adapter; it 403s
 * once the setup slot is claimed (a user exists, or another request is/was
 * mid-setup).
 *
 * Body is optional -- falls back to `HUB_ADMIN_EMAIL`/`HUB_ADMIN_PASSWORD`
 * so the operator can bootstrap with `curl -X POST .../api/setup` and no
 * body once those env vars are set.
 */
export async function handleSetup(request: Request): Promise<Response> {
	if (!claimSetupSlot()) {
		return Response.json({ error: { code: 'already_initialized', message: 'A user already exists; setup is locked.' } }, { status: 403 });
	}

	let body: SetupBody = {};
	try {
		if (request.headers.get('content-type')?.includes('application/json')) {
			body = (await request.json()) as SetupBody;
		}
	} catch {
		// ignore malformed body, fall back to env/defaults below
	}

	const email = body.email || env.HUB_ADMIN_EMAIL;
	const password = body.password || env.HUB_ADMIN_PASSWORD;
	const name = body.name || email?.split('@')[0] || 'admin';

	if (!email || !password) {
		releaseSetupSlot();
		return Response.json(
			{
				error: {
					code: 'invalid_params',
					message: 'email and password are required (via body or HUB_ADMIN_EMAIL/HUB_ADMIN_PASSWORD env vars)',
				},
			},
			{ status: 400 },
		);
	}

	try {
		await createFirstUser({ name, email, password });
	} catch (err) {
		releaseSetupSlot();
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: { code: 'signup_failed', message } }, { status: 400 });
	}

	return Response.json({ ok: true, email });
}
