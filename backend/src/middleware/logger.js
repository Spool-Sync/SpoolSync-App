import winston from 'winston';
import Transport from 'winston-transport';
import { redactText } from '../utils/redact.js';

// Lazy-loaded to avoid circular imports and allow Prisma to initialise first.
let _saveLog = null;
async function getSaveLog() {
  if (!_saveLog) {
    const mod = await import('../services/logService.js');
    _saveLog = mod.saveLog;
  }
  return _saveLog;
}

/**
 * Meta key that keeps a line out of the DB log (it is still printed). For
 * lines whose content a client supplied — those are stored separately, tagged
 * with the sender, and must not appear as `platform: 'server'` entries.
 * A symbol, so the console format does not print it.
 */
export const SKIP_DB = Symbol('skipDb');

class DbTransport extends Transport {
  log(info, callback) {
    // Skip debug-level noise in the DB.
    if (info.level === 'debug' || info[SKIP_DB]) {
      callback();
      return;
    }

    setImmediate(() => {
      getSaveLog()
        .then((saveLog) =>
          saveLog({ level: info.level, message: info.message, platform: 'server' })
        )
        .catch(() => {}); // never let log persistence crash the app
    });

    callback();
  }
}

// Secrets never reach the console or the stored logs.
const redact = winston.format((info) => {
  info.message = redactText(info.message);
  if (info.stack) info.stack = redactText(info.stack);
  return info;
});

const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    redact(),
    winston.format.colorize(),
    winston.format.simple()
  ),
  transports: [
    new winston.transports.Console(),
    new DbTransport(),
  ],
});

export default logger;
