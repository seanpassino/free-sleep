// Pod health (health/): GET /api/health (status, components, maintenance, events),
// GET /api/health/history?days=30|90|365 (daily values for the trend charts),
// POST /api/health/maintenance/:item {date, note?} logs maintenance done,
// DELETE /api/health/maintenance/:item/:date removes a log entry,
// PATCH /api/health/maintenance/:item {intervalMonths?, remindDays?} changes a reminder.
import express, { Request, Response } from 'express';
import logger from '../../logger.js';
import podHealthDB from '../../db/podHealth.js';
import {
  MAINTENANCE_ITEMS, MaintenanceDoneSchema, MaintenanceItemId, MaintenanceSettingsSchema,
} from '../../db/healthSchema.js';
import { healthHistory, healthSummary } from '../../health/healthStatus.js';

const router = express.Router();

const itemParam = (req: Request, res: Response): MaintenanceItemId | null => {
  const item = req.params.item as MaintenanceItemId;
  if (!MAINTENANCE_ITEMS.includes(item)) {
    res.status(404).json({ error: `Unknown maintenance item ${item}` });
    return null;
  }
  return item;
};

router.get('/health', async (_req: Request, res: Response) => {
  res.json(await healthSummary());
});

router.get('/health/history', async (req: Request, res: Response) => {
  const days = Math.min(400, Math.max(7, Number(req.query.days) || 90));
  res.json(await healthHistory(days));
});

router.post('/health/maintenance/:item', async (req: Request, res: Response) => {
  const item = itemParam(req, res);
  if (!item) return;
  const parsed = MaintenanceDoneSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request data', details: parsed.error.errors });
    return;
  }
  await podHealthDB.read();
  const history = podHealthDB.data.maintenance[item].history.filter((h) => h.date !== parsed.data.date);
  history.push({ date: parsed.data.date, source: 'manual', ...(parsed.data.note ? { note: parsed.data.note } : {}) });
  history.sort((a, b) => a.date.localeCompare(b.date));
  podHealthDB.data.maintenance[item].history = history;
  await podHealthDB.write();
  logger.info(`Pod health: ${item} done on ${parsed.data.date}`);
  res.json(await healthSummary({ fresh: true }));
});

router.delete('/health/maintenance/:item/:date', async (req: Request, res: Response) => {
  const item = itemParam(req, res);
  if (!item) return;
  await podHealthDB.read();
  const before = podHealthDB.data.maintenance[item].history.length;
  podHealthDB.data.maintenance[item].history = podHealthDB.data.maintenance[item].history.filter((h) => h.date !== req.params.date);
  if (podHealthDB.data.maintenance[item].history.length === before) {
    res.status(404).json({ error: `No ${item} entry on ${req.params.date}` });
    return;
  }
  await podHealthDB.write();
  logger.info(`Pod health: removed the ${item} entry on ${req.params.date}`);
  res.json(await healthSummary({ fresh: true }));
});

router.patch('/health/maintenance/:item', async (req: Request, res: Response) => {
  const item = itemParam(req, res);
  if (!item) return;
  const parsed = MaintenanceSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request data', details: parsed.error.errors });
    return;
  }
  await podHealthDB.read();
  Object.assign(podHealthDB.data.maintenance[item], parsed.data);
  await podHealthDB.write();
  logger.info(`Pod health: ${item} reminder changed: ${JSON.stringify(parsed.data)}`);
  res.json(await healthSummary({ fresh: true }));
});

export default router;
