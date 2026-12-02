// Embedded in the external launcher so a verified older package can be checked
// before its installer changes the live selection. Run with the candidate's Node.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDatabase, selectDatabase } from './database-location.mjs';
import { inspectDatabase } from './check-database.mjs';

const [installation, application, schemaText, pickedFile] = process.argv.slice(2);

try {
  const schema = Number(schemaText);
  if (!Number.isSafeInteger(schema) || schema < 1) throw new Error('Invalid candidate database schema.');
  if (pickedFile !== undefined) {
    selectDatabase(installation, { kind: 'external', path: pickedFile }, application, schema);
    process.exit(0);
  }
  const database = resolveDatabase(installation, process.env, false);
  if (existsSync(database.path)) inspectDatabase(application, database.path, schema, true);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const { verifyStartup } = await import(pathToFileURL(join(application, 'scripts/release/startup-smoke.mjs')).href);
await verifyStartup(application, process.execPath, join(installation, 'cache'));
