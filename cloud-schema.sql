CREATE TABLE IF NOT EXISTS admin_plays (
  username TEXT NOT NULL,
  hour INTEGER NOT NULL,
  day INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (username, hour)
);

CREATE TABLE IF NOT EXISTS admin_play_days (
  username TEXT NOT NULL,
  slot INTEGER NOT NULL,
  day INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  PRIMARY KEY (username, slot)
);
INSERT OR IGNORE INTO admin_play_days(username,slot,day,hits)
  SELECT username,day%90,day,SUM(hits) FROM admin_plays
  WHERE day=(unixepoch()+28800)/86400 GROUP BY username,day;

CREATE TABLE IF NOT EXISTS user_stars (
  username TEXT NOT NULL,
  id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (username, id)
);

CREATE TABLE IF NOT EXISTS user_playlists (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  name TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  shared INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  changed TEXT NOT NULL,
  entries TEXT NOT NULL,
  importKey TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_playlists_user ON user_playlists(username);

CREATE TABLE IF NOT EXISTS user_tracks (
  username TEXT NOT NULL,
  id TEXT NOT NULL,
  source TEXT NOT NULL,
  sourceId TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  refs TEXT NOT NULL DEFAULT '{}',
  coverUrl TEXT,
  added TEXT NOT NULL,
  PRIMARY KEY (username, id)
);

CREATE TABLE IF NOT EXISTS user_stats (
  username TEXT NOT NULL,
  id TEXT NOT NULL,
  plays INTEGER NOT NULL DEFAULT 0,
  lastMs INTEGER,
  rating INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (username, id)
);

CREATE TABLE IF NOT EXISTS user_now (
  username TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  atMs INTEGER NOT NULL,
  client TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_queue (
  username TEXT PRIMARY KEY,
  ids TEXT NOT NULL,
  idx INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  changed TEXT NOT NULL,
  changedBy TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_daily (
  username TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  entries TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_roaming (
  username TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  entries TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_order (
  username TEXT NOT NULL,
  sourceId TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (username, sourceId)
);

CREATE TABLE IF NOT EXISTS user_marks (
  username TEXT NOT NULL,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  created TEXT NOT NULL,
  changed TEXT NOT NULL,
  PRIMARY KEY (username, id)
);

CREATE TABLE IF NOT EXISTS user_stations (
  username TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  streamUrl TEXT NOT NULL,
  homepageUrl TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (username, id)
);

CREATE TABLE IF NOT EXISTS lx_scripts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  version TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT 'lx',
  quality TEXT NOT NULL DEFAULT 'auto',
  streamMode TEXT NOT NULL DEFAULT 'redirect',
  script TEXT NOT NULL DEFAULT '',
  profile TEXT,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS charts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  coverUrl TEXT,
  updated TEXT NOT NULL,
  tracks TEXT NOT NULL,
  refreshedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS track_cache (
  key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  quality TEXT NOT NULL DEFAULT '',
  expiresAt INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS meta_tracks (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  sourceId TEXT NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL,
  album TEXT NOT NULL DEFAULT '',
  duration INTEGER NOT NULL DEFAULT 0,
  refs TEXT NOT NULL DEFAULT '{}',
  coverUrl TEXT,
  updatedAt INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_subscriptions (
  username TEXT NOT NULL, sourceId TEXT NOT NULL, revision TEXT NOT NULL,
  dueAt INTEGER, leaseUntil INTEGER NOT NULL DEFAULT 0,
  summary TEXT NOT NULL, progress TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (username,sourceId)
 );

CREATE TABLE IF NOT EXISTS playlist_sync_pending (
  username TEXT NOT NULL, sourceId TEXT NOT NULL, trackId TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY (username,sourceId,trackId),
  FOREIGN KEY (username,sourceId) REFERENCES playlist_subscriptions(username,sourceId) ON DELETE CASCADE
 );

CREATE INDEX IF NOT EXISTS idx_playlist_sync_due ON playlist_subscriptions(dueAt);

CREATE TABLE IF NOT EXISTS account_users (
  username TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state IN ('active','disabled','deleted')),
  credential TEXT,
  permissions TEXT,
  revision TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS account_activity (
  username TEXT PRIMARY KEY,
  lastMs INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS maintenance_tasks (
  id TEXT PRIMARY KEY, version TEXT NOT NULL, state TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_audit (id INTEGER PRIMARY KEY, event TEXT NOT NULL);
