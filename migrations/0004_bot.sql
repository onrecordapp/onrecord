-- Telegram bot: watched Safes per chat and the holder hook (empty until the token is live)
CREATE TABLE IF NOT EXISTS tg_watch (chat_id TEXT NOT NULL, chain TEXT NOT NULL, safe TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (chat_id, chain, safe));
CREATE INDEX IF NOT EXISTS tg_watch_chain ON tg_watch(chain, safe);
CREATE TABLE IF NOT EXISTS tg_holder (chat_id TEXT PRIMARY KEY, address TEXT NOT NULL, until INTEGER NOT NULL);
