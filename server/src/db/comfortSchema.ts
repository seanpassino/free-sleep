// Comfort settings (lowdb/comfortDB.json): room compensation, bed control, staying on while in bed and
// turning off once the sleeper has left, following the sleeper onto an away side, and the alarm running
// until the sleeper is out of bed.
// WARNING! - The app imports this file (app/src/api/comfort.ts), so keep it free of server-only imports.
import { z } from 'zod';

export const SURFACE_PROBES = ['cen', 'avg', 'max', 'min', 'body'] as const;

export const AutoPowerSchema = z.object({
  // At a side's scheduled off time, keep it on while someone is still in it (or was, within emptyMinutes)
  stayOnWhileInBed: z.boolean(),
  // Outside the scheduled sleep hours (or after an off time that was put off), turn a side off once the
  // sleeper has been out of it for emptyMinutes. Only after someone was in it since it was turned on,
  // so warming a bed before getting in still works.
  offWhenEmpty: z.boolean(),
  // How long out of bed counts as having got up (a trip to the bathroom shouldn't)
  emptyMinutes: z.number().int().min(5).max(120),
  // An off time is put off by at most this much, whatever presence says (a pet or a pile of bedding)
  maxExtraMinutes: z.number().int().min(15).max(480),
});

export const PresenceFollowSchema = z.object({
  // While one side is in away mode, a sleeper who rolls onto it still counts as in bed, and the bed
  // temperature is read from the probes under them on that side
  followToAwaySide: z.boolean(),
});

// Alarm until out of bed (jobs/alarmScheduler.ts): while on, an alarm plays as one burst this long that
// the buttons and the app's Dismiss don't stop. It stops once the sleeper has been out of bed this long,
// or by itself when the burst ends (the Pod's own timer, so it ends even if free-sleep doesn't).
export const ALARM_OUT_OF_BED_MINUTES = 2;
export const ALARM_UNTIL_UP_MAX_MINUTES = 15;

export const AlarmModeSchema = z.object({
  untilOutOfBed: z.boolean(),
});

export const ComfortSchema = z.object({
  ambientCompensation: z.object({
    enabled: z.boolean(),
    baseRoomF: z.number().min(50).max(90),
    gain: z.number().min(0).max(3),
    maxOffsetF: z.number().min(0).max(20),
    wakeStepMinF: z.number().min(55).max(110),
  }),
  surfaceControl: z.object({
    enabled: z.boolean(),
    probe: z.enum(SURFACE_PROBES),
    roomCompensation: z.object({
      enabled: z.boolean(),
      baseRoomF: z.number().min(50).max(90),
      gain: z.number().min(0).max(3),
      minOffsetF: z.number().min(-20).max(0),
      maxOffsetF: z.number().min(0).max(20),
    }),
    entryHandoffMinutes: z.number().min(0).max(120),
    emptyMaxAboveSetpointF: z.number().min(0).max(20).optional(),
  }),
  autoPower: AutoPowerSchema,
  presence: PresenceFollowSchema,
  alarm: AlarmModeSchema,
});

export type AutoPower = z.infer<typeof AutoPowerSchema>;
export type Comfort = z.infer<typeof ComfortSchema>;
export type SurfaceProbe = typeof SURFACE_PROBES[number];
