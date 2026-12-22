const fs = require('node:fs/promises');
const path = require('node:path');
const Database = require('better-sqlite3');
const { randomUUID } = require('node:crypto');
const { constants } = require('node:fs');

const filePattern = /^krikbuzz-\d{4}-\d\d-\d\dT[\d-]+Z-[a-f\d-]+\.db$/;
function verify(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma('quick_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check').length ||
        !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='balls'").get()) {
      throw new Error('Database verification failed');
    }
  } finally {
    db.close();
  }
}

async function backup(db, directory, retain = 14) {
  if (db.memory || !Number.isInteger(retain) || retain < 1) throw new Error('A persistent database and positive retention count are required');
  const root = path.resolve(directory);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(root, `krikbuzz-${stamp}-${randomUUID()}.db`);
  const partial = file + '.partial';
  try {
    await db.backup(partial);
    await fs.chmod(partial, 0o600);
    verify(partial);
    await fs.rename(partial, file);
  } finally {
    await fs.rm(partial, { force: true });
  }
  const files = (await fs.readdir(root)).filter(name => filePattern.test(name)).sort().reverse();
  for (const name of files.slice(retain)) await fs.unlink(path.join(root, name));
  return file;
}

async function restore(file, destination) {
  verify(file);
  await fs.copyFile(file, destination, constants.COPYFILE_EXCL);
  await fs.chmod(destination, 0o600);
  const copy = new Database(destination, { fileMustExist: true });
  try {
    if (copy.prepare("SELECT 1 FROM sqlite_master WHERE name='refresh_sessions'").get()) {
      copy.exec('DELETE FROM refresh_sessions');
    }
  } finally {
    copy.close();
  }
  verify(destination);
}

function scheduleBackups(db, report) {
  if (db.memory || (process.env.NODE_ENV !== 'production' && !process.env.BACKUP_DIR)) return;
  const directory = process.env.BACKUP_DIR || path.join(path.dirname(db.name), 'backups');
  const hours = Number(process.env.BACKUP_INTERVAL_HOURS || 24);
  const retain = Number(process.env.BACKUP_RETENTION || 14);
  if (!Number.isFinite(hours) || hours < 1 || hours > 168 || !Number.isInteger(retain) || retain < 1) {
    throw new Error('Invalid backup interval or retention');
  }
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await backup(db, directory, retain);
    } catch (error) {
      report('Database backup', error);
    } finally {
      busy = false;
    }
  };
  void run();
  const timer = setInterval(run, hours * 3_600_000);
  timer.unref();
  return timer;
}

if (require.main === module) {
  require('dotenv').config({ quiet: true });
  const [action, source, destination] = process.argv.slice(2);
  (async () => {
    if (action === 'restore' && source && destination) {
      await restore(source, destination);
      console.log('Verified restore created at', destination);
    } else if (action === 'backup') {
      const db = new Database(process.env.DB_PATH || path.join(__dirname, 'krikbuzz.db'), { readonly: true, fileMustExist: true });
      try {
        const directory = process.env.BACKUP_DIR || path.join(path.dirname(db.name), 'backups');
        console.log('Verified backup created at', await backup(db, directory, Number(process.env.BACKUP_RETENTION || 14)));
      } finally {
        db.close();
      }
    } else throw new Error('Usage: node backup.js backup | restore SOURCE NEW_DATABASE');
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { backup, restore, scheduleBackups };
