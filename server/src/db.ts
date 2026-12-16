import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface FauveStoragePaths {
  dbPath: string;
  tmpUploadsDir: string;
  readyUploadsDir: string;
  previewsDir: string;
  profilesDir: string;
  docsDir: string;
}

export function ensureStorageDirs(dataDir: string): FauveStoragePaths {
  const dbDir = path.join(dataDir, 'db');
  const tmpUploadsDir = path.join(dataDir, 'uploads', 'tmp');
  const readyUploadsDir = path.join(dataDir, 'uploads', 'ready');
  const previewsDir = path.join(dataDir, 'previews');
  const profilesDir = path.join(dataDir, 'profiles');
  const docsDir = path.join(dataDir, 'docs');

  for (const dir of [dbDir, tmpUploadsDir, readyUploadsDir, previewsDir, profilesDir, docsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  return {
    dbPath: path.join(dbDir, 'fauve.sqlite'),
    tmpUploadsDir,
    readyUploadsDir,
    previewsDir,
    profilesDir,
    docsDir,
  };
}

export function initDatabase(dataDir: string): { db: DatabaseSync; paths: FauveStoragePaths } {
  const paths = ensureStorageDirs(dataDir);
  const db = new DatabaseSync(paths.dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      email TEXT,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS browser_profiles (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL,
      disk_key TEXT NOT NULL UNIQUE,
      active_room_id TEXT,
      locked_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK(role IN ('host', 'guest')),
      user_id TEXT,
      room_id TEXT,
      member_key TEXT NOT NULL,
      display_name TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      host_user_id TEXT NOT NULL,
      current_source_type TEXT NOT NULL DEFAULT 'none',
      current_media_id TEXT,
      state_version INTEGER NOT NULL DEFAULT 1,
      playback_paused INTEGER NOT NULL DEFAULT 1,
      playback_ref_pos REAL NOT NULL DEFAULT 0,
      playback_applied_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (host_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS room_members (
      room_id TEXT NOT NULL,
      member_key TEXT NOT NULL,
      user_id TEXT,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('host', 'guest')),
      can_draw INTEGER NOT NULL DEFAULT 0,
      can_control INTEGER NOT NULL DEFAULT 0,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, member_key),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      original_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('image', 'mp4', 'document')),
      mime_type TEXT NOT NULL,
      storage_key TEXT NOT NULL UNIQUE,
      size_bytes INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('uploading', 'ready', 'error', 'cancelled')),
      width INTEGER,
      height INTEGER,
      duration_sec REAL,
      page_count INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tus_uploads (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      owner_user_id TEXT NOT NULL,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      total_size INTEGER NOT NULL,
      uploaded_offset INTEGER NOT NULL DEFAULT 0,
      tmp_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS annotations (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      media_id TEXT,
      author_key TEXT NOT NULL,
      author_name TEXT NOT NULL,
      strokes_json TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'feedback',
      message TEXT NOT NULL,
      timestamp_sec REAL,
      preview_key TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS annotation_replies (
      id TEXT PRIMARY KEY,
      annotation_id TEXT NOT NULL,
      room_id TEXT NOT NULL,
      author_key TEXT NOT NULL,
      author_name TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (annotation_id) REFERENCES annotations(id) ON DELETE CASCADE,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      author_key TEXT,
      author_name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'text',
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_media_room ON media_assets(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_tus_room ON tus_uploads(room_id, owner_user_id);
    CREATE INDEX IF NOT EXISTS idx_ann_room ON annotations(room_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_ann_replies_ann ON annotation_replies(annotation_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_chat_room ON chat_messages(room_id, created_at);
  `);

  // Safe idempotent migrations for existing live databases
  const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'email')) {
    db.exec(`ALTER TABLE users ADD COLUMN email TEXT;`);
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL;`);

  const mediaSchemaRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'media_assets'`)
    .get() as { sql?: string } | undefined;
  if (
    mediaSchemaRow?.sql &&
    (!mediaSchemaRow.sql.includes("'document'") || !mediaSchemaRow.sql.includes('page_count'))
  ) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN;
      CREATE TABLE media_assets_new (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        owner_user_id TEXT NOT NULL,
        original_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('image', 'mp4', 'document')),
        mime_type TEXT NOT NULL,
        storage_key TEXT NOT NULL UNIQUE,
        size_bytes INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('uploading', 'ready', 'error', 'cancelled')),
        width INTEGER,
        height INTEGER,
        duration_sec REAL,
        page_count INTEGER,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
        FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO media_assets_new (
        id, room_id, owner_user_id, original_name, kind, mime_type, storage_key,
        size_bytes, status, width, height, duration_sec, page_count, created_at
      )
      SELECT
        id, room_id, owner_user_id, original_name, kind, mime_type, storage_key,
        size_bytes, status, width, height, duration_sec, NULL, created_at
      FROM media_assets;
      DROP TABLE media_assets;
      ALTER TABLE media_assets_new RENAME TO media_assets;
      CREATE INDEX IF NOT EXISTS idx_media_room ON media_assets(room_id, created_at);
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  const annCols = db.prepare(`PRAGMA table_info(annotations)`).all() as Array<{ name: string }>;
  if (!annCols.some((c) => c.name === 'category')) {
    db.exec(`ALTER TABLE annotations ADD COLUMN category TEXT NOT NULL DEFAULT 'feedback';`);
  }
  if (!annCols.some((c) => c.name === 'resolved')) {
    db.exec(`ALTER TABLE annotations ADD COLUMN resolved INTEGER NOT NULL DEFAULT 0;`);
  }

  const staleThreshold = Date.now() - 24 * 60 * 60 * 1000;
  const expiredTus = db
    .prepare(`SELECT id, tmp_path FROM tus_uploads WHERE updated_at < ?`)
    .all(staleThreshold) as Array<{ id: string; tmp_path: string }>;
  for (const row of expiredTus) {
    fs.rmSync(row.tmp_path, { force: true });
    db.prepare(`DELETE FROM tus_uploads WHERE id = ?`).run(row.id);
  }

  const activeTusFiles = new Set(
    (
      db.prepare(`SELECT tmp_path FROM tus_uploads`).all() as Array<{ tmp_path: string }>
    ).map((r) => path.resolve(r.tmp_path))
  );

  // Clean up orphaned non-resumable .tmp files (and stale .part files not in tus_uploads)
  try {
    for (const file of fs.readdirSync(paths.tmpUploadsDir)) {
      const full = path.resolve(path.join(paths.tmpUploadsDir, file));
      if (file.endsWith('.tmp') || (file.endsWith('.part') && !activeTusFiles.has(full))) {
        fs.unlinkSync(full);
      }
    }
  } catch {
    // ignore cleanup errors
  }

  db.prepare(`UPDATE media_assets SET status = 'error' WHERE status = 'uploading'`).run();
  db.prepare(`UPDATE browser_profiles SET active_room_id = NULL, locked_at = NULL`).run();
  db.prepare(
    `UPDATE rooms
     SET current_source_type = 'none',
         current_media_id = NULL,
         playback_paused = 1,
         playback_ref_pos = 0
     WHERE current_source_type = 'screenshare'`
  ).run();

  return { db, paths };
}
