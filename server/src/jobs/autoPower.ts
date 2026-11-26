// Auto power (comfortDB `autoPower`, set in the app under Settings -> Bed presence):
// - stayOnWhileInBed: at a side's scheduled off time, a side someone is still in (or was in within
//   emptyMinutes) stays on. It goes off once they have been out of bed for emptyMinutes, and at most
//   maxExtraMinutes after the scheduled off time whatever presence says (a pet, a pile of bedding).
// - offWhenEmpty: outside the scheduled sleep hours (a side turned on by hand in the morning, or a nap),
//   a side goes off once its sleeper has been out of it for emptyMinutes. Only after someone was in it
//   since it came on, so warming a bed before getting in still works. Inside the sleep hours getting up
//   never turns the bed off.
// "In bed" includes a sleeper who rolled onto an away side next to theirs (bedControl.ts bedOccupied).
// Run from the comfort minute tick (autoPowerTick) and from the power-off job (keepOnAtScheduledOff).
// State, so a restart keeps track: /persistent/free-sleep-data/power-state.json (outside lowdb/: writes
// there make the job scheduler look for changes).
import fs from 'fs';
import moment from 'moment-timezone';
import comfortDB from '../db/comfort.js';
import settingsDB from '../db/settings.js';
import schedulesDB from '../db/schedules.js';
import { AutoPower } from '../db/comfortSchema.js';
import { DayOfWeek, Side } from '../db/schedulesSchema.js';
import { DeviceStatus } from '../routes/deviceStatus/deviceStatusSchema.js';
import { updateDeviceStatus } from '../routes/deviceStatus/updateDeviceStatus.js';
import { connectFranken } from '../8sleep/frankenServer.js';
import { bedOccupied } from '../8sleep/bedControl.js';
import logger from '../logger.js';
import { logComfortEvent, recordAppliedOffset } from './comfort.js';
import { DAYS_OF_WEEK } from './utils.js';

const POWER_STATE = '/persistent/free-sleep-data/power-state.json';
const MINUTE_MS = 60_000;
// While an off time is put off, the firmware's own run timer is kept at least this far past the
// latest the side may still need to be on (power-on sets 12 h, so a 22:30 to 10:30 night has no slack)
const TIMER_MARGIN_S = 15 * 60;
const SIDES: Side[] = ['left', 'right'];

const DEFAULTS: AutoPower = { stayOnWhileInBed: false, offWhenEmpty: false, emptyMinutes: 15, maxExtraMinutes: 180 };

// onAt: first minute seen on; inBedAt: last minute someone was in it while on; extendedAt: when the
// scheduled off was put off, and offTime: that off time (for the logs)
type SidePower = { onAt: number; inBedAt?: number; extendedAt?: number; offTime?: string };
type PowerState = Partial<Record<Side, SidePower>>;

const config = (): AutoPower => ({ ...DEFAULTS, ...comfortDB.data.autoPower });

const readState = (): PowerState => {
  try {
    return JSON.parse(fs.readFileSync(POWER_STATE, 'utf8')) as PowerState;
  } catch {
    return {};
  }
};

const writeState = (state: PowerState) => {
  try {
    fs.writeFileSync(POWER_STATE, JSON.stringify(state));
  } catch (error) {
    logger.warn(`AutoPower: could not write state: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const clock = (ms: number) => {
  const timeZone = settingsDB.data.timeZone;
  return (timeZone ? moment.tz(ms, timeZone) : moment(ms)).format('HH:mm');
};

// A schedule time on its night, as the jobs run them: the power-on on the schedule's own day, an off time
// up to 12:00 the next morning (jobs/utils.ts getDayIndexForSchedule)
const atTime = (night: moment.Moment, time: string, nextMorning: boolean) => {
  const [hour, minute] = time.split(':').map(Number);
  const at = night.clone().hour(hour).minute(minute).second(0).millisecond(0);
  if (nextMorning && hour <= 12) at.add(1, 'day');
  return at.valueOf();
};

// The scheduled sleep hours a moment is in: power-on to power-off of a night whose power schedule is on
// (tonight's, or last night's, which ends this morning). Returns that night's power-off, or null.
export const scheduledSleepEnd = (side: Side, at: number): number | null => {
  const timeZone = settingsDB.data.timeZone;
  if (!timeZone) return null;
  const now = moment.tz(at, timeZone);
  for (const daysBack of [0, 1]) {
    const night = now.clone().subtract(daysBack, 'day').startOf('day');
    const power = schedulesDB.data[side]?.[DAYS_OF_WEEK[night.day()] as DayOfWeek]?.power;
    if (!power?.enabled) continue;
    const end = atTime(night, power.off, true);
    if (atTime(night, power.on, false) <= at && at < end) return end;
  }
  return null;
};

export const inScheduledSleep = (side: Side, at: number): boolean => scheduledSleepEnd(side, at) !== null;

// Keep the firmware's run timer from ending the side before `until` (ms), plus a margin
const keepTimerPast = async (side: Side, until: number, secondsRemaining: number | undefined) => {
  const wantS = Math.max(Math.ceil((until - Date.now()) / 1000), 0) + TIMER_MARGIN_S;
  if (secondsRemaining !== undefined && secondsRemaining >= wantS - 60) return;
  await updateDeviceStatus({ [side]: { secondsRemaining: wantS } });
  logger.info(`AutoPower: ${side} run timer set to ${Math.round(wantS / 60)} min`);
};

// While an off time is put off: until the latest it may stay on
const keepTimer = async (side: Side, sidePower: SidePower, secondsRemaining: number | undefined) => {
  if (sidePower.extendedAt === undefined) return;
  await keepTimerPast(side, sidePower.extendedAt + config().maxExtraMinutes * MINUTE_MS, secondsRemaining);
};

const turnOff = async (side: Side, reason: string, state: PowerState) => {
  logger.info(`AutoPower: turning ${side} off, ${reason}`);
  await updateDeviceStatus({ [side]: { isOn: false } });
  recordAppliedOffset(side, null);
  logComfortEvent('power_off', { side, reason, auto: true });
  delete state[side];
};

// The power-off job asks this first. true = someone is still in bed (or got up less than emptyMinutes
// ago), so the side stays on for now and the minute tick turns it off later.
export const keepOnAtScheduledOff = async (side: Side, offTime: string): Promise<boolean> => {
  try {
    await comfortDB.read();
    const settings = config();
    if (!settings.stayOnWhileInBed) return false;
    const status = await (await connectFranken()).getDeviceStatus(false);
    if (!status[side].isOn) return false;
    const now = Date.now();
    const state = readState();
    const inBed = bedOccupied(side);
    const sidePower: SidePower = state[side] ?? { onAt: now };
    if (inBed) sidePower.inBedAt = now;
    const recently = sidePower.inBedAt !== undefined && now - sidePower.inBedAt < settings.emptyMinutes * MINUTE_MS;
    if (!inBed && !recently) return false;
    sidePower.extendedAt = now;
    sidePower.offTime = offTime;
    state[side] = sidePower;
    writeState(state);
    const latest = clock(now + settings.maxExtraMinutes * MINUTE_MS);
    logger.info(
      `AutoPower: ${side} ${inBed ? 'still in bed' : 'just got up'} at the ${offTime} off time, staying on `
      + `(off after ${settings.emptyMinutes} min out of bed, ${latest} at the latest)`,
    );
    logComfortEvent('power_stay_on', { side, offTime, inBed, emptyMinutes: settings.emptyMinutes, maxExtraMinutes: settings.maxExtraMinutes });
    await keepTimer(side, sidePower, status[side].secondsRemaining);
    return true;
  } catch (error) {
    // Unsure: turn off as scheduled
    logger.error(error);
    return false;
  }
};

// Every minute, with that minute's device status
export const autoPowerTick = async (status: DeviceStatus | null) => {
  if (!status) return;
  try {
    await settingsDB.read();
    await schedulesDB.read();
    const settings = config();
    const now = Date.now();
    const state = readState();
    const before = JSON.stringify(state);
    for (const side of SIDES) {
      // An away side follows the other one; off sides have nothing to track
      if (settingsDB.data[side]?.awayMode || !status[side].isOn) {
        delete state[side];
        continue;
      }
      const sidePower: SidePower = state[side] ?? { onAt: now };
      state[side] = sidePower;
      const inBed = bedOccupied(side);
      if (inBed) sidePower.inBedAt = now;
      const lastInBed = inBed ? undefined : sidePower.inBedAt;
      const gotUp = lastInBed !== undefined && now - lastInBed >= settings.emptyMinutes * MINUTE_MS;
      const outNote = lastInBed === undefined ? '' : `out of bed since ${clock(lastInBed)}`;

      if (sidePower.extendedAt !== undefined) {
        const was = `the ${sidePower.offTime ?? 'scheduled'} off time`;
        if (!settings.stayOnWhileInBed) await turnOff(side, `staying on while in bed was switched off (put off ${was})`, state);
        else if (gotUp) await turnOff(side, `${outNote}, after ${was}`, state);
        else if (now - sidePower.extendedAt >= settings.maxExtraMinutes * MINUTE_MS) {
          await turnOff(side, `${settings.maxExtraMinutes} min past ${was}, the most it stays on`, state);
        } else await keepTimer(side, sidePower, status[side].secondsRemaining);
      } else {
        const sleepEnd = scheduledSleepEnd(side, now);
        if (settings.offWhenEmpty && gotUp && sleepEnd === null) {
          await turnOff(side, `${outNote}, outside the scheduled sleep hours`, state);
        } else if (settings.stayOnWhileInBed && sleepEnd !== null) {
          // Power-on runs the firmware for 12 h, so a 22:30-10:30 night would end on its own timer at the
          // very moment the off job asks whether to stay on
          await keepTimerPast(side, sleepEnd, status[side].secondsRemaining);
        }
      }
    }
    if (JSON.stringify(state) !== before) writeState(state);
  } catch (error) {
    logger.error(error);
  }
};
