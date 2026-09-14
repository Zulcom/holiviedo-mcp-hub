import { auth, db } from './auth';
import { env } from './env';

interface SetupBody {
	email?: string;
	password?: string;
	name?: string;
}

function countUsers(): number {
	const row = db.query('select count(*) as c from user').get() as { c: number } | undefined;
	return row?.c ?? 0;
}

/**
 * `POST /api/setup` — creates the first (and only) user. better-auth's
 * `emailAndPassword` has no built-in "disable sign-up" switch, so this route
 * is the only way in: it 403s once the `user` table is non-empty, and
 * nothing else in this app ever calls `signUpEmail`.
 *
 * Body is optional -- falls back to `HUB_ADMIN_EMAIL`/`HUB_ADMIN_PASSWORD`
 * so the operator can bootstrap with `curl -X POST .../api/setup` and no
 * body once those env vars are set.
 */
export async function handleSetup(request: Request): Promise<Response> {
	if (countUsers() > 0) {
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
		await auth.api.signUpEmail({ body: { name, email, password } });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return Response.json({ error: { code: 'signup_failed', message } }, { status: 400 });
	}

	return Response.json({ ok: true, email });
}
