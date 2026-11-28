// Writes Pod health samples and events (SQLite health_samples / health_events). Samples with a bucket
// keep one value per metric per bucket (the newest, highest or lowest), so a reading the firmware logs
// every few minutes costs one row an hour; writing the same sample twice changes nothing.
import { prisma } from '../db/prisma.js';
import logger from '../logger.js';
import { ParsedEvent, Sample } from './firmwareLog.js';

export const RETENTION_DAYS = 400;
const ROWS_PER_STATEMENT = 200;

const MERGE = {
  last: 'excluded.value',
  max: 'MAX(health_samples.value, excluded.value)',
  min: 'MIN(health_samples.value, excluded.value)',
} as const;

export const saveSamples = async (samples: Sample[]) => {
  const groups = new Map<keyof typeof MERGE, Sample[]>();
  for (const s of samples) {
    const mode = s.mode ?? 'last';
    if (!groups.has(mode)) groups.set(mode, []);
    groups.get(mode)!.push({ ...s, ts: s.bucket ? Math.floor(s.ts / s.bucket) * s.bucket : Math.round(s.ts) });
  }
  for (const [mode, rows] of groups) {
    for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
      const chunk = rows.slice(i, i + ROWS_PER_STATEMENT);
      const sql = `INSERT INTO health_samples (timestamp, metric, side, value) VALUES ${chunk.map(() => '(?, ?, ?, ?)').join(', ')}
        ON CONFLICT(metric, side, timestamp) DO UPDATE SET value = ${MERGE[mode]}`;
      await prisma.$executeRawUnsafe(sql, ...chunk.flatMap((s) => [s.ts, s.metric, s.side, s.value]));
    }
  }
};

export const saveEvents = async (events: ParsedEvent[]) => {
  for (const e of events) {
    await prisma.$executeRawUnsafe(
      'INSERT OR IGNORE INTO health_events (timestamp, kind, level, title, detail) VALUES (?, ?, ?, ?, ?)',
      Math.round(e.ts), e.kind, e.level, e.title, e.detail ?? null,
    );
  }
};

export const pruneHealth = async () => {
  try {
    const cutoff = Math.floor(Date.now() / 1000) - RETENTION_DAYS * 86400;
    await prisma.health_samples.deleteMany({ where: { timestamp: { lt: cutoff } } });
    await prisma.health_events.deleteMany({ where: { timestamp: { lt: cutoff } } });
  } catch (error) {
    logger.error(error);
  }
};
