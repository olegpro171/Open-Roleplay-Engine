import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { defaultMigrationsDirectory } from '../../src/persistence/store.js';
import { removeContinuationSchema } from './schema-18.js';

export function restoreLegacyPictureSchema(db: Database.Database, migrations = defaultMigrationsDirectory) {
  db.transaction(() => {
    removeContinuationSchema(db);
    db.exec(`
      CREATE TEMP TABLE saved_picture_assets AS SELECT * FROM picture_assets;
      CREATE TEMP TABLE saved_character_pictures AS SELECT * FROM character_pictures;
      DROP TABLE character_pictures;
      DROP TABLE picture_assets;
    `);
    db.exec(readFileSync(join(migrations, '0010_pictures.sql'), 'utf8'));
    db.exec(`
      INSERT INTO picture_assets SELECT * FROM temp.saved_picture_assets;
      INSERT INTO character_pictures SELECT * FROM temp.saved_character_pictures;
      DROP TABLE temp.saved_character_pictures;
      DROP TABLE temp.saved_picture_assets;
    `);
  })();
}
