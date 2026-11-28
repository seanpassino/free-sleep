// Pod health: maintenance reminders (lowdb/podHealthDB.json) and the GET /api/health replies.
// WARNING! - The app imports this file (app/src/api/health.ts), so keep it free of server-only imports.
import { z } from 'zod';
export const MAINTENANCE_ITEMS = ['insert', 'hubDust', 'water'];
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
export const MaintenanceEntrySchema = z.object({
    date: DATE,
    // manual: tapped in the app; auto: seen in the firmware log (water change); estimate: a guess to start from
    source: z.enum(['manual', 'auto', 'estimate']),
    note: z.string().max(200).optional(),
});
export const MaintenanceItemSchema = z.object({
    // null: logged only, no reminder
    intervalMonths: z.number().int().min(1).max(24).nullable(),
    // The reminder shows this many days before the due date
    remindDays: z.number().int().min(0).max(60),
    // Due date before anything is logged
    firstDue: DATE.optional(),
    history: z.array(MaintenanceEntrySchema),
});
export const BaselineSchema = z.object({
    values: z.record(z.string(), z.number()), // by side: 'left', 'right' or '' (whole hub)
    since: z.string(), // ISO date the baseline describes
    source: z.enum(['seed', 'learned']),
});
export const PodHealthDBSchema = z.object({
    inServiceSince: DATE,
    maintenance: z.object({
        insert: MaintenanceItemSchema,
        hubDust: MaintenanceItemSchema,
        water: MaintenanceItemSchema,
    }),
    // Normal values for this Pod, per metric (see health/healthStatus.ts)
    baselines: z.record(z.string(), BaselineSchema),
    // Normalized messages the firmware prints at every boot (sensors this model doesn't have)
    knownBootFaults: z.array(z.string()).nullable(),
});
// POST /api/health/maintenance/:item
export const MaintenanceDoneSchema = z.object({ date: DATE, note: z.string().max(200).optional() });
// PATCH /api/health/maintenance/:item
export const MaintenanceSettingsSchema = MaintenanceItemSchema.pick({ intervalMonths: true, remindDays: true }).partial();
//# sourceMappingURL=healthSchema.js.map