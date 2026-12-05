import { getMigrations } from 'better-auth/db/migration';
import { auth } from '../../src/auth';

const { runMigrations } = await getMigrations(auth.options);
await runMigrations();
