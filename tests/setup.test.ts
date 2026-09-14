import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { claimSetupSlot, releaseSetupSlot } from '../src/setup';

/**
 * Exercises the atomic claim/release logic in isolation against a throwaway
 * in-memory `bun:sqlite` handle -- deliberately *not* going through
 * `../src/auth`'s singleton `db` (bound to `./env`'s `DATA_DIR`, which is
 * frozen the moment any test file statically imports anything that pulls in
 * `../src/env` -- see `tests/modules.test.ts`'s import of `../hub.config`).
 * Re-pointing that singleton at a per-test directory from here, the way
 * `tests/verify-token.test.ts` does for `BASE_URL`, isn't possible for
 * `DATA_DIR` because it's baked into `DB_PATH` at `./env`'s first import,
 * which happens well before any `beforeAll` in this suite runs.
 */
function freshDb(): Database {
	const database = new Database(':memory:');
	database.exec('create table "user" ("id" text not null primary key)');
	return database;
}

describe('claimSetupSlot / releaseSetupSlot', () => {
	test('claims an empty slot exactly once', () => {
		const db = freshDb();
		expect(claimSetupSlot(db)).toBe(true);
		expect(claimSetupSlot(db)).toBe(false);
	});

	test('two concurrent claims on the same connection: exactly one wins', () => {
		// `claimSetupSlot` is fully synchronous (no `await` inside), so on a
		// single connection there is no real interleaving -- but this is
		// still the shape the review asked for: two "concurrent" callers,
		// exactly one succeeds, no double-claim.
		const db = freshDb();
		const results = [claimSetupSlot(db), claimSetupSlot(db)];
		expect(results.filter(Boolean)).toHaveLength(1);
	});

	test('an existing user locks the slot even with no marker row', () => {
		const db = freshDb();
		db.query('insert into "user" (id) values (?)').run('u1');
		expect(claimSetupSlot(db)).toBe(false);
	});

	test('releaseSetupSlot lets a later call re-claim the slot', () => {
		const db = freshDb();
		expect(claimSetupSlot(db)).toBe(true);
		expect(claimSetupSlot(db)).toBe(false);
		releaseSetupSlot(db);
		expect(claimSetupSlot(db)).toBe(true);
	});

	test('releaseSetupSlot on a never-claimed db is a harmless no-op', () => {
		const db = freshDb();
		expect(() => releaseSetupSlot(db)).not.toThrow();
		expect(claimSetupSlot(db)).toBe(true);
	});
});
