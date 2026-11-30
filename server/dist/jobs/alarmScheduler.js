import schedule from 'node-schedule';
import cbor from 'cbor';
import moment from 'moment-timezone';
import logger from '../logger.js';
import memoryDB from '../db/memoryDB.js';
import serverStatus from '../serverStatus.js';
import schedulesDB from '../db/schedules.js';
import settingsDB from '../db/settings.js';
import { executeFunction } from '../8sleep/deviceApi.js';
import { getDayIndexForSchedule, logJob } from './utils.js';
import { connectFranken } from '../8sleep/frankenServer.js';
import comfortDB from '../db/comfort.js';
import { ALARM_OUT_OF_BED_MINUTES, ALARM_UNTIL_UP_MAX_MINUTES } from '../db/comfortSchema.js';
import { bedOccupied } from '../8sleep/bedControl.js';
// Alarm until out of bed (comfortDB alarm.untilOutOfBed, Settings -> Bed presence). The alarm is sent as
// one burst of ALARM_UNTIL_UP_MAX_MINUTES, so the Pod's own timer ends it even if free-sleep doesn't, and
// while it runs the buttons (buttonMonitor.ts) and the app's Dismiss (updateDeviceStatus.ts) leave it
// alone. It stops once this side's sleeper has been out of bed ALARM_OUT_OF_BED_MINUTES in a row, counted
// from the alarm; rolling onto the away side next to theirs still counts as in bed (bedOccupied).
// Switching the setting off while it runs makes it a normal alarm again.
const CHECK_MS = 5_000;
const untilUp = {};
export const alarmRunsUntilUp = () => Object.keys(untilUp).length > 0;
const stopWatching = (side) => {
    clearInterval(untilUp[side]);
    delete untilUp[side];
};
const stopAlarm = async (side) => {
    try {
        await executeFunction('ALARM_CLEAR', 'empty');
        await memoryDB.read();
        memoryDB.data[side].isAlarmVibrating = false;
        await memoryDB.write();
    }
    catch (error) {
        logger.error(error);
    }
};
const watchUntilUp = (side) => {
    stopWatching(side);
    const startedAt = Date.now();
    let outSince = null;
    logger.info(`Alarm: ${side} runs until its sleeper has been out of bed ${ALARM_OUT_OF_BED_MINUTES} min `
        + `(${ALARM_UNTIL_UP_MAX_MINUTES} min at most); the buttons and Dismiss don't stop it`);
    untilUp[side] = setInterval(() => {
        const now = Date.now();
        const minutes = Math.round((now - startedAt) / 60_000);
        if (comfortDB.data.alarm?.untilOutOfBed !== true) {
            stopWatching(side);
            logger.info(`Alarm: ${side} until out of bed switched off after ${minutes} min, a press or Dismiss stops it now`);
        }
        else if (now - startedAt >= ALARM_UNTIL_UP_MAX_MINUTES * 60_000) {
            stopWatching(side);
            logger.info(`Alarm: ${side} ran its ${ALARM_UNTIL_UP_MAX_MINUTES} min, the sleeper never got up`);
        }
        else {
            outSince = bedOccupied(side) ? null : (outSince ?? now);
            if (outSince !== null && now - outSince >= ALARM_OUT_OF_BED_MINUTES * 60_000) {
                stopWatching(side);
                logger.info(`Alarm: ${side} sleeper out of bed ${ALARM_OUT_OF_BED_MINUTES} min, stopping the alarm after ${minutes} min`);
                void stopAlarm(side);
            }
        }
    }, CHECK_MS);
};
export const executeAlarm = async ({ vibrationIntensity, duration, vibrationPattern, side, force = false }) => {
    try {
        // In memory: POST /api/comfort updates it and bed control re-reads the file every minute
        const untilOutOfBed = comfortDB.data.alarm?.untilOutOfBed === true;
        const min10Duration = untilOutOfBed ? ALARM_UNTIL_UP_MAX_MINUTES * 60 : Math.max(10, duration);
        // Exit is side is in away mode
        await settingsDB.read();
        if (settingsDB.data[side].awayMode && !force) {
            if (settingsDB.data[side].awayMode) {
                logger.debug('Not executing alarm, this side is in away mode!');
                return;
            }
        }
        // Exit if side is off
        const franken = await connectFranken();
        const resp = await franken.getDeviceStatus();
        if (!resp[side].isOn && !force) {
            logger.debug('Not executing alarm, side is off!');
            return;
        }
        const currentTime = moment.tz(settingsDB.data.timeZone);
        const alarmTimeEpoch = currentTime.unix();
        const alarmPayload = {
            pl: vibrationIntensity,
            du: min10Duration,
            pi: vibrationPattern,
            tt: alarmTimeEpoch,
        };
        const cborPayload = cbor.encode(alarmPayload);
        const hexPayload = cborPayload.toString('hex');
        // Partner guard: if the other side is empty (in away mode), vibrate the whole
        // bed via the solo trigger (both motor banks — the firmware's high-current
        // "simultaneous motors" mode) for a stronger wake. If someone is on the other
        // side (not in away mode), only vibrate this side so we don't wake them.
        const otherSide = side === 'left' ? 'right' : 'left';
        const otherSideOccupied = !settingsDB.data[otherSide].awayMode;
        const command = otherSideOccupied
            ? (side === 'left' ? 'ALARM_LEFT' : 'ALARM_RIGHT')
            : 'ALARM_SOLO';
        logger.debug(`Alarm command | side: ${side} | otherSide: ${otherSide} | otherSideAway: ${!otherSideOccupied} | command: ${command}`);
        logger.debug(`Executing alarm... ${JSON.stringify(alarmPayload)}`);
        await executeFunction(command, hexPayload);
        await memoryDB.read();
        memoryDB.data[side].isAlarmVibrating = true;
        await memoryDB.write();
        if (untilOutOfBed)
            watchUntilUp(side);
        setTimeout(async () => {
            logger.debug('');
            await memoryDB.read();
            memoryDB.data[side].isAlarmVibrating = false;
            await memoryDB.write();
        }, min10Duration * 1_000);
        serverStatus.status.alarmSchedule.status = 'healthy';
        serverStatus.status.alarmSchedule.message = '';
    }
    catch (error) {
        serverStatus.status.alarmSchedule.status = 'failed';
        const message = error instanceof Error ? error.message : String(error);
        serverStatus.status.alarmSchedule.message = message;
        logger.error(error);
    }
};
/**
 * Next occurrence of HH:mm in tz (today or tomorrow depending on 'now').
 * If the HH:mm is already passed for 'now', schedule for tomorrow.
 */
function nextOccurrenceHhMm(tz, hhmm) {
    const now = moment.tz(tz);
    const [h, m] = hhmm.split(':').map(Number);
    const candidate = now.clone().hour(h).minute(m).second(0).millisecond(0);
    if (candidate.isSameOrBefore(now)) {
        candidate.add(1, 'day');
    }
    return candidate;
}
export function scheduleAlarmOverride(settingsData, side) {
    const alarmOverride = settingsData[side]?.scheduleOverrides?.alarm;
    if (!alarmOverride || alarmOverride.disabled)
        return null;
    if (!alarmOverride.timeOverride || !alarmOverride.expiresAt)
        return null;
    const now = moment.tz(settingsData.timeZone);
    const expiresAt = moment.tz(alarmOverride.expiresAt, settingsData.timeZone);
    if (!expiresAt.isAfter(now))
        return null;
    const next = nextOccurrenceHhMm(settingsData.timeZone, alarmOverride.timeOverride);
    logger.debug(`Alarm override is set! Scheduling alarm for ${next.format()}`);
    schedule.scheduleJob(`${side}-alarm-override-${alarmOverride.timeOverride}`, next.toDate(), async () => {
        const dayKey = next.tz(settingsData.timeZone).format('dddd').toLowerCase();
        const daySchedule = schedulesDB.data?.[side]?.[dayKey];
        const { vibrationIntensity, duration, vibrationPattern } = daySchedule?.alarm ?? {
            vibrationIntensity: 100,
            duration: 60,
            vibrationPattern: 'rise',
        };
        await executeAlarm({
            side,
            vibrationIntensity,
            duration,
            vibrationPattern,
        });
    });
}
export const scheduleAlarm = (settingsData, side, day, dailySchedule) => {
    if (!dailySchedule.power.enabled)
        return;
    if (!dailySchedule.alarm.enabled)
        return;
    if (settingsData[side].awayMode)
        return;
    if (settingsData.timeZone === null)
        return;
    const alarmRule = new schedule.RecurrenceRule();
    const dayIndex = getDayIndexForSchedule(day, dailySchedule.power.off);
    alarmRule.dayOfWeek = dayIndex;
    const { time } = dailySchedule.alarm;
    const [alarmHour, alarmMinute] = time.split(':').map(Number);
    alarmRule.hour = alarmHour;
    alarmRule.minute = alarmMinute;
    alarmRule.tz = settingsData.timeZone;
    logJob('Scheduling alarm job', side, day, dayIndex, time);
    schedule.scheduleJob(`${side}-${day}-${time}-alarm`, alarmRule, async () => {
        try {
            logJob('Executing alarm job', side, day, dayIndex, time);
            await settingsDB.read();
            if (settingsDB.data[side].scheduleOverrides.alarm.expiresAt) {
                const expiresAt = moment(settingsDB.data[side].scheduleOverrides.alarm.expiresAt);
                const now = moment();
                if (expiresAt.isAfter(now)) {
                    logJob(`Detected alarm override! Skipping alarm! Override expires at: ${expiresAt.format()}`, side, day, dayIndex, time);
                    return;
                }
            }
            await executeAlarm({
                side,
                vibrationIntensity: dailySchedule.alarm.vibrationIntensity,
                duration: dailySchedule.alarm.duration,
                vibrationPattern: dailySchedule.alarm.vibrationPattern,
            });
        }
        catch (error) {
            serverStatus.status.alarmSchedule.status = 'failed';
            const message = error instanceof Error ? error.message : String(error);
            serverStatus.status.alarmSchedule.message = message;
            logger.error(error);
        }
    });
};
//# sourceMappingURL=alarmScheduler.js.map