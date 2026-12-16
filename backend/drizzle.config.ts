import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: ['./src/db/schema.ts', './src/db/schema-mvp2.ts'],
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_ADMIN_URL ?? 'postgres://agh_owner:agh_owner_dev@127.0.0.1:5433/agh',
  },
});
