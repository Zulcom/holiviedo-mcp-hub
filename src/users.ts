import { z } from 'zod';
import { auth } from './auth';

export interface HubUser {
	id: string;
	email: string;
	name: string;
	createdAt: Date;
}

export async function createUser({ name, email, password }: { name: string; email: string; password: string }): Promise<HubUser> {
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
	return user;
}

export async function renameUser(email: string, name: string): Promise<HubUser> {
	const ctx = await auth.$context;
	const found = await ctx.internalAdapter.findUserByEmail(email);
	if (!found) throw new Error(`No user with email ${email}`);
	const updated = await ctx.internalAdapter.updateUser(found.user.id, { name });
	return updated;
}

export async function listUsers(): Promise<HubUser[]> {
	const ctx = await auth.$context;
	return ctx.internalAdapter.listUsers(undefined, undefined, { field: 'createdAt', direction: 'asc' });
}

export async function findUserName(id: string): Promise<string | undefined> {
	const ctx = await auth.$context;
	const user = await ctx.internalAdapter.findUserById(id);
	return user?.name || undefined;
}
