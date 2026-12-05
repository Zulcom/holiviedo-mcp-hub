import { randomBytes } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { env } from '../src/env';
import { createUser, listUsers, renameUser } from '../src/users';

const USAGE = `usage: bun run user <command>
  add --email <email> --name <name>
  rename --email <email> --name <name>
  list`;

function fail(message: string): never {
	console.error(message);
	process.exit(1);
}

async function add(email: string, name: string): Promise<void> {
	const local = email.split('@')[0]!.toLowerCase().replace(/[^A-Za-z0-9._-]/g, '_');
	const file = join(env.DATA_DIR, `new-user-${local}.txt`);
	const password = randomBytes(24).toString('base64url');
	try {
		writeFileSync(file, `${email}\n${password}\n`, { flag: 'wx', mode: 0o600 });
	} catch (err) {
		fail(`cannot write ${file}: ${err instanceof Error ? err.message : String(err)}`);
	}
	try {
		const user = await createUser({ email, name, password });
		console.log(`credentials: ${file}`);
		console.log(`id: ${user.id}`);
	} catch (err) {
		unlinkSync(file);
		fail(`add failed: ${err instanceof Error ? err.message : String(err)}`);
	}
}

const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({ args: rest, options: { email: { type: 'string' }, name: { type: 'string' } }, strict: true });

try {
	if (command === 'add' || command === 'rename') {
		if (!values.email || !values.name?.trim()) fail(`${command} needs --email and --name\n${USAGE}`);
		if (command === 'add') {
			await add(values.email, values.name.trim());
		} else {
			const user = await renameUser(values.email, values.name.trim());
			console.log(`id: ${user.id}\nname: ${user.name}`);
		}
	} else if (command === 'list') {
		for (const u of await listUsers()) {
			console.log([u.id, u.email, u.name, new Date(u.createdAt).toISOString()].join('\t'));
		}
	} else {
		fail(USAGE);
	}
} catch (err) {
	fail(err instanceof Error ? err.message : String(err));
}
process.exit(0);
