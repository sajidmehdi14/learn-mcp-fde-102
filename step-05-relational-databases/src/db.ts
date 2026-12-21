import { waitUntil } from "cloudflare:workers";
import pg from "pg";

// The one place the Worker talks to Neon (Postgres), with node-postgres (pg), the driver Neon
// recommends for Workers and for Hyperdrive (step 6).
//
// One Client per call, never a pool kept in module scope: a Worker's memory is shared by every
// request the instance serves (book lesson 17.4), and a connection opened in one request can't
// be used by another. Without Hyperdrive, each Client is a new connection, so DATABASE_URL is
// Neon's *pooled* connection string, and Neon's pooler absorbs the many short connections.

// pg turns a Postgres DATE into a JavaScript Date at *local* midnight, which shifts the day
// in any time zone ahead of or behind UTC. A date has no time zone, so keep it as the
// 'YYYY-MM-DD' text Postgres sends. (1082 is the type ID of DATE.)
pg.types.setTypeParser(1082, (value: string) => value);

export type Db = pg.Client;

export type DbOptions = {
  /** Run everything in one READ ONLY transaction, so Postgres refuses any write. */
  readOnly?: boolean;
};

// Opens a connection, runs fn, and closes the connection after the response has been sent.
export async function withDb<T>(databaseUrl: string, fn: (db: Db) => Promise<T>, options: DbOptions = {}): Promise<T> {
  const client = new pg.Client({
    connectionString: databaseUrl,
    // Give up instead of hanging the request when Neon is unreachable or a query runs away.
    // query_timeout is enforced by the driver, so it also works through Neon's pooler, which
    // refuses a statement_timeout sent when connecting.
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
  });
  // pg reports a connection that drops while idle as an "error" event. With no listener, that
  // event is an unhandled error that fails the whole request (or the next one). We log it
  // instead; the query that was waiting on the connection still rejects on its own.
  client.on("error", (error) => {
    console.error(JSON.stringify({ event: "db_client_error", error: error.message }));
  });

  await client.connect();
  try {
    if (!options.readOnly) return await fn(client);
    await client.query("BEGIN READ ONLY");
    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    // Closing is network I/O; waitUntil lets it finish after the response has gone out.
    waitUntil(client.end().catch(() => {}));
  }
}
