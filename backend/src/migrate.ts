import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required to run migrations');
  process.exit(1);
}

const db = drizzle({ connection: databaseUrl });
try {
  const migrationsFolder = path.resolve(import.meta.dirname, '..', 'drizzle');
  console.log(`Applying migrations from ${migrationsFolder}...`);
  await migrate(db, { migrationsFolder });
  console.log('Migrations applied successfully.');
} finally {
  await db.$client.end();
}
