import { Client } from 'pg';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { prisma } from '@/lib/db';

// Run one parameterized statement. Workers use a plain connection because starting
// a Prisma client on every request costs more than the statement itself.
export async function querySql<T>(text: string, values: (string | null)[]): Promise<T[]> {
  let connectionString: string | undefined;
  try {
    connectionString = (getCloudflareContext() as { env: { HYPERDRIVE?: { connectionString: string } } }).env.HYPERDRIVE?.connectionString;
  } catch { /* Node.js has no Workers binding. */ }
  if (!connectionString) return prisma.$queryRawUnsafe<T[]>(text, ...values);
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
    return (await client.query(text, values)).rows as T[];
  } finally {
    await client.end().catch(() => { /* The statement has already finished. */ });
  }
}
