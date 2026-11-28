// Pod health: maintenance reminders (lowdb/podHealthDB.json) and the GET /api/health replies.
// WARNING! - The app imports this file (app/src/api/health.ts), so keep it free of server-only imports.
import { z } from 'zod';

export const MAINTENANCE_ITEMS = ['insert', 'hubDust', 'water'] as const;
export type MaintenanceItemId = typeof MAINTENANCE_ITEMS[number];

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

export type MaintenanceEntry = z.infer<typeof MaintenanceEntrySchema>;
export type MaintenanceItem = z.infer<typeof MaintenanceItemSchema>;
export type Baseline = z.infer<typeof BaselineSchema>;
export type PodHealthDB = z.infer<typeof PodHealthDBSchema>;

// POST /api/health/maintenance/:item
export const MaintenanceDoneSchema = z.object({ date: DATE, note: z.string().max(200).optional() });
// PATCH /api/health/maintenance/:item
export const MaintenanceSettingsSchema = MaintenanceItemSchema.pick({ intervalMonths: true, remindDays: true }).partial();

// ---- GET /api/health ----

export type HealthState = 'ok' | 'warn' | 'info';
export type HealthSide = 'left' | 'right';

// A number the app formats (°F/°C per the user's setting); text when there is no number
export type HealthUnit = 'A' | 'rpm' | 'F' | 'dF' | 'pct' | 'pctPerF' | 'min' | 'GB' | 'count' | 'perMin' | 'text';
export type HealthFigure = {
  label: string;
  value: number | null;
  text?: string; // shown instead of value
  unit: HealthUnit;
  side?: HealthSide;
  note?: string;
};

export type HealthComponent = {
  id: string;
  name: string;
  state: HealthState;
  stateLabel: string; // Normal, Check, Learning…
  description: string;
  figures: HealthFigure[];
  issues: string[];
};

export type MaintenanceState = 'ok' | 'soon' | 'due' | 'overdue' | 'logOnly';
export type MaintenanceStatus = {
  id: MaintenanceItemId;
  name: string;
  advice: string;
  intervalMonths: number | null;
  remindDays: number;
  lastDone: MaintenanceEntry | null;
  nextDue: string | null; // YYYY-MM-DD
  daysLeft: number | null; // negative once overdue
  dayOfCycle: number | null;
  cycleDays: number | null;
  state: MaintenanceState;
  history: MaintenanceEntry[]; // newest first
};

export type HealthEvent = {
  at: string; // ISO
  kind: string;
  level: HealthState;
  title: string;
  detail: string | null;
};

export type HealthSummary = {
  at: string;
  status: 'ok' | 'attention';
  headline: string;
  subline: string;
  inServiceSince: string;
  lastSelfTest: { at: string; ok: boolean } | null;
  components: HealthComponent[];
  maintenance: MaintenanceStatus[];
  events: HealthEvent[];
  collecting: { since: string | null; samples: number };
};

// ---- GET /api/health/history?days= ----

export type HealthBand = { low: number; high: number };
export type HealthPoint = { date: string; left?: number; right?: number; value?: number };
export type HealthSeries = {
  id: string;
  title: string;
  subtitle: string;
  unit: HealthUnit;
  sided: boolean;
  primary: boolean; // shown without expanding "More charts"
  points: HealthPoint[]; // one per local day with data, oldest first
  bands: Partial<Record<'left' | 'right' | 'value', HealthBand>>;
};
export type HealthHistory = { days: number; series: HealthSeries[] };
