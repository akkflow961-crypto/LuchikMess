
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const legacyDir = path.join(__dirname, 'data');
const legacyPath = path.join(legacyDir, 'luchik.sqlite');

const dataDir = process.env.LUCHIK_DATA_DIR || legacyDir;

fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'luchik.sqlite');

// Перенос старой базы при первом запуске Electron
if (
  process.env.LUCHIK_DATA_DIR &&
  !fs.existsSync(dbPath) &&
  fs.existsSync(legacyPath)
) {
  const oldDb = new Database(legacyPath);

  try {
    oldDb.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    oldDb.close();
  }

  fs.copyFileSync(legacyPath, dbPath);

  console.log('Старая база Лучика перенесена.');
}

const db = new Database(dbPath);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  username TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  avatar TEXT DEFAULT '☀️',
  bio TEXT DEFAULT '',
  status TEXT DEFAULT 'В сети',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS friendships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(requester_id, addressee_id)
);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'direct',
  title TEXT DEFAULT '',
  owner_id INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(conversation_id, user_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
`);

console.log('База данных Лучика:', dbPath);

module.exports = db;
