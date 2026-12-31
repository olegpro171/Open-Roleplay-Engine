import type Database from 'better-sqlite3';

// Only used on disposable schema templates and historical upgrade fixtures.
export function restoreLegacyPictureSchema(db: Database.Database) {
  db.exec('DROP TABLE turn_picture_refs; DROP INDEX picture_assets_digest; DROP INDEX response_variants_owner');
}
