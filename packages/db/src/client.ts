import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import Database from "better-sqlite3";
import path from "node:path";
import { dataRoot } from "@hydraops/config";
import * as sqliteSchema from "./schema.js";

/** How long a service waits for another one's write before "database is locked". */
export const DB_BUSY_TIMEOUT_MS = 15_000;
let warnedNoWal = false;

// Ensure compatibility with TS by returning ANY db client.
export function createDb(databaseUrl: string): { db: any; pool: { end: () => Promise<void> }, client: any, isSqlite: boolean } {
  // defaults to sqlite
  // e.g. sqlite:///db.sqlite3 o file:./db.sqlite3 -> <dataRoot>/db.sqlite3
  const dbUrl = databaseUrl.replace(/^(?:sqlite|file):\/{0,3}/, "").replace(/^\//, "");
  let dbPath = dbUrl;

  // Una ruta relativa cuelga del directorio de datos, no del repositorio: así
  // el mismo DATABASE_URL del .env vale en desarrollo y en una instalación.
  if (!path.isAbsolute(dbPath)) {
    dbPath = path.resolve(dataRoot, dbPath);
  }

  // Every service of the stack opens this one file. Two settings keep them from failing
  // each other with "database is locked":
  //  - a writer is waited for (15 s) instead of the default 5 before giving up;
  //  - write-ahead logging: a reader is never blocked by a writer, nor a writer by readers.
  //    The mode is kept in the file, so the first service to open it switches it and the
  //    rest find it so. Where it cannot be had (a network drive) SQLite keeps the old mode
  //    and everything works as before.
  const sqlite = new Database(dbPath, { timeout: DB_BUSY_TIMEOUT_MS });
  try {
    const mode = String(sqlite.pragma("journal_mode = WAL", { simple: true })).toLowerCase();
    if (mode !== "wal" && !warnedNoWal) { warnedNoWal = true; console.warn(`[db] write-ahead logging is not available for ${dbPath} (journal mode: ${mode}); going on without it`); }
  } catch (e: any) {
    // Another service is switching it right now, or the file is read-only: not a reason to stop.
    if (!warnedNoWal) { warnedNoWal = true; console.warn(`[db] could not switch ${dbPath} to write-ahead logging: ${e?.message ?? e}`); }
  }
  // Note: BetterSQLite3 operates synchronously so pool.end() equivalent is simply db.close() if needed
  const pool = { end: async () => { sqlite.close(); } };
  const db = drizzleSqlite(sqlite, { schema: sqliteSchema });
  return { db, pool, client: sqlite, isSqlite: true };
}
