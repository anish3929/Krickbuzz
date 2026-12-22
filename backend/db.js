const Database = require('better-sqlite3');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');

const db = new Database(process.env.DB_PATH || path.join(__dirname, 'krikbuzz.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL,
    name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY, team1 TEXT NOT NULL, team2 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled', created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS login_attempts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    failures INTEGER NOT NULL, window_start INTEGER NOT NULL, locked_until INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS refresh_sessions (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS refresh_expiration ON refresh_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS password_reset_expiry ON password_resets(expires_at);
  CREATE TABLE IF NOT EXISTS llm_usage (
    day TEXT NOT NULL, model TEXT NOT NULL, calls INTEGER NOT NULL, input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL, estimated_usd REAL NOT NULL, unpriced_calls INTEGER NOT NULL,
    PRIMARY KEY(day, model)
  );
  CREATE TABLE IF NOT EXISTS llm_alerts (day TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS groq_requests (
    model TEXT NOT NULL, requested_at INTEGER NOT NULL, background INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS commentary_styles (
    model TEXT NOT NULL, outcome TEXT NOT NULL, style TEXT NOT NULL,
    PRIMARY KEY(model, outcome)
  );
  CREATE TABLE IF NOT EXISTS balls (
    id INTEGER PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id),
    seq INTEGER NOT NULL, innings INTEGER NOT NULL, over INTEGER NOT NULL, ball INTEGER NOT NULL,
    runs INTEGER NOT NULL, extras INTEGER NOT NULL DEFAULT 0, wickets INTEGER NOT NULL DEFAULT 0,
    batsman TEXT, bowler TEXT, commentary TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(match_id, seq)
  );
  CREATE TABLE IF NOT EXISTS chat (
    id INTEGER PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id),
    user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL,
    moderated BOOLEAN DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS chat_match_id ON chat(match_id, id);
  CREATE TABLE IF NOT EXISTS chat_attempts (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attempted_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS chat_attempt_time ON chat_attempts(attempted_at);
  CREATE INDEX IF NOT EXISTS chat_attempt_user ON chat_attempts(user_id);
  CREATE TABLE IF NOT EXISTS live_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL REFERENCES matches(id),
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS innings_summaries (
    match_id TEXT NOT NULL REFERENCES matches(id), contest_id INTEGER NOT NULL,
    innings INTEGER NOT NULL, closing_seq INTEGER NOT NULL, highlights TEXT, source TEXT,
    PRIMARY KEY (match_id, contest_id, innings)
  );
  CREATE INDEX IF NOT EXISTS summary_pending
    ON innings_summaries(closing_seq) WHERE highlights IS NULL;
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id INTEGER PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id),
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, endpoint TEXT NOT NULL,
    subscription TEXT NOT NULL, UNIQUE(match_id, endpoint)
  );
  CREATE INDEX IF NOT EXISTS subscription_owner ON push_subscriptions(user_id, match_id);
  CREATE TABLE IF NOT EXISTS push_checks (
    subscription_id INTEGER PRIMARY KEY REFERENCES push_subscriptions(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE, sent_at INTEGER NOT NULL, confirmed_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS wicket_deliveries (
    subscription_id INTEGER NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL, message TEXT NOT NULL, queued_at INTEGER NOT NULL,
    next_attempt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (subscription_id, seq)
  );
  CREATE INDEX IF NOT EXISTS wicket_queue_due ON wicket_deliveries(next_attempt);
  DELETE FROM commentary_styles WHERE style = 'plain' AND json_extract(outcome, '$[1]') = 0;
`);

db.transaction(() => {
  const columns = new Set(db.pragma('table_info(balls)').map(column => column.name));
  if (!columns.has('commentary_source')) {
    db.exec("ALTER TABLE balls ADD COLUMN commentary_source TEXT NOT NULL DEFAULT 'stored'");
  }
  if (!columns.has('rules_version')) {
    db.exec('ALTER TABLE balls ADD COLUMN rules_version INTEGER NOT NULL DEFAULT 1');
  }
  if (!columns.has('next_striker')) {
    db.exec(`
      ALTER TABLE balls ADD COLUMN next_striker TEXT;
      ALTER TABLE balls ADD COLUMN next_non_striker TEXT;
    `);
  }
  if (!columns.has('contest_id')) {
    db.exec(`
      ALTER TABLE balls ADD COLUMN contest_id INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE balls ADD COLUMN legal INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE balls ADD COLUMN commentary_ready INTEGER NOT NULL DEFAULT 1;
      UPDATE balls SET legal = (extras = 0), commentary_ready = (commentary IS NOT NULL),
        rules_version = CASE WHEN match_id = 'demo' AND seq <= 6 THEN 1 ELSE 0 END;
      WITH previous AS (
        SELECT id, seq, match_id, innings,
          LAG(innings) OVER (PARTITION BY match_id ORDER BY seq) AS previous_innings
        FROM balls
      ), cycles AS (
        SELECT id, 1 + SUM(CASE WHEN innings = 1 AND previous_innings = 2 THEN 1 ELSE 0 END)
          OVER (PARTITION BY match_id ORDER BY seq ROWS UNBOUNDED PRECEDING) AS contest
        FROM previous
      )
      UPDATE balls SET contest_id = (SELECT contest FROM cycles WHERE cycles.id = balls.id);
    `);
  }
  const predictionColumns = db.pragma('table_info(predictions)');
  const oldPredictions = predictionColumns.length && !predictionColumns.some(column => column.name === 'contest_id');
  if (oldPredictions) db.exec('ALTER TABLE predictions RENAME TO legacy_predictions');
  db.exec(`
    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id),
      user_id INTEGER NOT NULL REFERENCES users(id), contest_id INTEGER NOT NULL,
      innings INTEGER NOT NULL, over INTEGER NOT NULL, bucket TEXT NOT NULL,
      score INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(match_id, user_id, contest_id, innings, over)
    );
    CREATE INDEX IF NOT EXISTS prediction_over ON predictions(match_id, contest_id, innings, over);
    CREATE INDEX IF NOT EXISTS ball_innings ON balls(match_id, contest_id, innings, seq);
    CREATE INDEX IF NOT EXISTS ball_commentary_queue ON balls(id) WHERE commentary_ready = 0;
  `);
  if (oldPredictions) {
    db.exec(`
      INSERT INTO predictions (id, match_id, user_id, contest_id, innings, over, bucket, score, created_at)
      SELECT id, match_id, user_id, 1, innings, over, bucket, NULLIF(score, 0), created_at
      FROM legacy_predictions
      WHERE innings IN (1, 2) AND over BETWEEN 0 AND 19 AND bucket IN ('0-5','6-10','11+');
      DROP TABLE legacy_predictions;
    `);
  }
})();

// Revoke the credentials used by the old automatic demo-account seeder.
const seededAccounts = db.prepare(`
  SELECT id, password FROM users WHERE email IN ('rahul@example.com', 'priya@example.com', 'amit@example.com')
`).all();
for (const account of seededAccounts) {
  if (bcrypt.compareSync('password123', account.password)) {
    db.prepare("UPDATE users SET password = ?, role = 'fan' WHERE id = ?")
      .run(bcrypt.hashSync(randomUUID(), 10), account.id);
  }
}

db.prepare("INSERT OR IGNORE INTO matches (id, team1, team2, status) VALUES ('demo', 'India', 'Australia', 'live')").run();

if (!db.prepare("SELECT 1 FROM balls WHERE match_id = 'demo' LIMIT 1").get()) {
  const seed = db.prepare(`
    INSERT INTO balls (match_id, seq, innings, over, ball, runs, batsman, bowler, commentary)
    VALUES ('demo', ?, 1, 0, ?, ?, ?, 'Starc', ?)
  `);
  db.transaction(() => {
    [
      [4, 'Kohli', 'Four runs off the bat.'],
      [1, 'Kohli', 'A single off the bat.'],
      [2, 'Rohit', 'Two runs off the bat.'],
      [0, 'Rohit', 'A dot ball.'],
      [6, 'Rohit', 'Six runs off the bat.'],
      [1, 'Rohit', 'A single off the bat.']
    ].forEach(([runs, batsman, commentary], index) => {
      seed.run(index + 1, index + 1, runs, batsman, commentary);
    });
  })();
}

module.exports = db;
