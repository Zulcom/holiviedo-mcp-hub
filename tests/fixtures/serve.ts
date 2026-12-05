import { getMigrations } from 'better-auth/db/migration';
import { auth } from '../../src/auth';

const { runMigrations } = await getMigrations(auth.options);
await runMigrations();

const { default: app } = await import('../../src/server');
const server = Bun.serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
console.log(`PORT=${server.port}`);
