// Room-temperature compensation for scheduled temperatures (water temperatures, or bed setpoints while
// bed control is on: surfaceControl.roomCompensation), plus a comfort log
// (/persistent/free-sleep-data/comfort-log.jsonl) of adjustments and sensor snapshots
// to learn from later.
import fs from 'fs';
import moment from 'moment-timezone';
import comfortDB from '../db/comfort.js';
import settingsDB from '../db/settings.js';
import { readLatestSensors } from '../8sleep/rawSensors.js';
import { connectFranken } from '../8sleep/frankenServer.js';
import { updateDeviceStatus } from '../routes/deviceStatus/updateDeviceStatus.js';
import logger from '../logger.js';
import { fToLevel, levelToF, MAX_TARGET_F, MIN_TARGET_F } from '../8sleep/temperatureLevels.js';
import { executeFunction } from '../8sleep/deviceApi.js';
import { bedControlEnabled, bedEmptyControl, bedHandoff, bedIsSettledEmpty, bedOccupied, bedProportionalF, bedSide, bedTemperatureF, bedWaterF, correctBed, correctEmptyBed, noteWaterTarget, sampleSurface, sleeperSide, waterTargetLevel, } from '../8sleep/bedControl.js';
import { recordBedTemperatures } from './bedHistory.js';
import { autoPowerTick } from './autoPower.js';
export const COMFORT_LOG = '/persistent/free-sleep-data/comfort-log.jsonl';
// Outside lowdb/ on purpose: writes there make the job scheduler look for changes
const COMFORT_STATE = '/persistent/free-sleep-data/comfort-state.json';
const SNAPSHOT_EVERY_MINUTES = 5;
// Winter heating cycles swing the bedroom ~1°F within the hour, so the room is a 30 min median
const ROOM_WINDOW_MS = 30 * 60 * 1000;
const MIN_ROOM_SAMPLES = 5;
// Between schedule steps, re-check every 15 min (the water settles in 15-20 min) at :00/:15/:30/:45.
// Move 1°F at a time, and only once the wanted offset is 0.75°F from the applied one so the bed
// doesn't flap at a rounding edge. A step that just ran (same minute included) is left to settle.
const RECHECK_EVERY_MINUTES = 15;
const RECHECK_AT_MINUTE = 0;
const RECHECK_DEADBAND_F = 0.75;
const RECHECK_SETTLE_MS = 5 * 60 * 1000;
const STATE_MAX_AGE_MS = 14 * 60 * 60 * 1000;
const roomSamples = [];
const latestSensors = () => {
    try {
        return readLatestSensors();
    }
    catch (error) {
        logger.warn(`Comfort: could not read RAW sensors: ${error instanceof Error ? error.message : String(error)}`);
        return null;
    }
};
const sampleRoom = (sensors = latestSensors()) => {
    const now = Date.now();
    if (typeof sensors?.roomF === 'number')
        roomSamples.push({ at: now, roomF: sensors.roomF });
    while (roomSamples.length && now - roomSamples[0].at > ROOM_WINDOW_MS)
        roomSamples.shift();
};
// Median room temperature over the last 30 min; the latest reading until there are enough samples
const medianRoomF = () => {
    if (roomSamples.length === 0)
        return null;
    if (roomSamples.length < MIN_ROOM_SAMPLES)
        return roomSamples[roomSamples.length - 1].roomF;
    const sorted = roomSamples.map(s => s.roomF).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    return Math.round(median * 10) / 10;
};
// The settings in force: bed setpoints get their own (they can also cool, in a warm room)
const compensation = () => {
    if (bedControlEnabled()) {
        return comfortDB.data.surfaceControl.roomCompensation ?? { enabled: false, baseRoomF: 72, gain: 0, minOffsetF: 0, maxOffsetF: 0 };
    }
    return { ...comfortDB.data.ambientCompensation, minOffsetF: 0 };
};
export const compensationEnabled = async () => {
    await comfortDB.read();
    return compensation().enabled;
};
export const getAmbientOffset = async () => {
    try {
        await comfortDB.read();
        const { enabled, baseRoomF, gain, minOffsetF, maxOffsetF } = compensation();
        sampleRoom();
        const roomF = medianRoomF();
        if (!enabled || roomF === null)
            return { offsetF: 0, exactOffsetF: 0, roomF };
        const exactOffsetF = Math.min(maxOffsetF, Math.max(minOffsetF, gain * (baseRoomF - roomF)));
        return { offsetF: Math.round(exactOffsetF), exactOffsetF: Math.round(exactOffsetF * 100) / 100, roomF };
    }
    catch (error) {
        logger.error(error);
        return { offsetF: 0, exactOffsetF: 0, roomF: null };
    }
};
export const isWakeStep = async (temperatureF) => {
    try {
        await comfortDB.read();
        return temperatureF >= comfortDB.data.ambientCompensation.wakeStepMinF;
    }
    catch (error) {
        logger.error(error);
        return false;
    }
};
export const logComfortEvent = (event, details = {}, sensors = latestSensors()) => {
    const line = JSON.stringify({ ...details, time: new Date().toISOString(), event, sensors });
    fs.appendFile(COMFORT_LOG, `${line}\n`, (error) => {
        if (error)
            logger.warn(`Comfort: could not write log: ${error.message}`);
    });
};
const readState = () => {
    try {
        return JSON.parse(fs.readFileSync(COMFORT_STATE, 'utf8'));
    }
    catch {
        return {};
    }
};
// Schedule steps and power-on record the offset they applied; power-off clears it (null)
export const recordAppliedOffset = (side, appliedOffsetF) => {
    const state = readState();
    if (appliedOffsetF === null) {
        delete state[side];
    }
    else {
        state[side] = { appliedOffsetF, at: new Date().toISOString() };
    }
    try {
        fs.writeFileSync(COMFORT_STATE, JSON.stringify(state));
    }
    catch (error) {
        logger.warn(`Comfort: could not write state: ${error instanceof Error ? error.message : String(error)}`);
    }
};
// Nudge a side 1°F toward the offset the room now calls for. Applied as a change to the current
// target, so button presses and app changes since the last step are kept.
const recheckSide = async (side, sideState) => {
    await settingsDB.read();
    const sideSettings = settingsDB.data[side];
    if (sideSettings.awayMode)
        return;
    const { expiresAt } = sideSettings.scheduleOverrides.temperatureSchedules;
    if (expiresAt && moment(expiresAt).isAfter(moment()))
        return;
    const { exactOffsetF, roomF } = await getAmbientOffset();
    const driftF = exactOffsetF - sideState.appliedOffsetF;
    if (Math.abs(driftF) < RECHECK_DEADBAND_F) {
        logger.debug(`Comfort: re-check ${side}: room ${roomF}°F wants +${exactOffsetF}, applied +${sideState.appliedOffsetF}, no change`);
        return;
    }
    const franken = await connectFranken();
    const status = await franken.getDeviceStatus(false);
    if (!status[side].isOn) {
        logger.debug(`Comfort: re-check ${side}: side is off, no change`);
        return;
    }
    const stepF = Math.sign(driftF);
    const offsetF = sideState.appliedOffsetF + stepF;
    const fromF = status[side].targetTemperatureF;
    const toF = Math.min(MAX_TARGET_F, Math.max(MIN_TARGET_F, fromF + stepF));
    logger.info(`Comfort: room ${roomF}°F, ${side} ${fromF}°F -> ${toF}°F (offset ${sideState.appliedOffsetF} -> ${offsetF})`);
    await updateDeviceStatus({ [side]: { targetTemperatureF: toF } });
    recordAppliedOffset(side, offsetF);
    logComfortEvent('recheck', { side, roomF, exactOffsetF, offsetF, fromF, toF });
};
const recheck = async () => {
    try {
        await comfortDB.read();
        if (!compensation().enabled)
            return;
        const state = readState();
        for (const side of ['left', 'right']) {
            const sideState = state[side];
            if (!sideState)
                continue;
            const ageMs = Date.now() - Date.parse(sideState.at);
            if (ageMs > STATE_MAX_AGE_MS) {
                recordAppliedOffset(side, null);
            }
            else if (ageMs >= RECHECK_SETTLE_MS) {
                await recheckSide(side, sideState);
            }
        }
    }
    catch (error) {
        logger.error(error);
    }
};
// Bed control: each minute, for each side that is on (and not in away mode), run the bed temperature
// loop (8sleep/bedControl.ts) and send the water target when its firmware level changes. A side whose
// partner is in away mode drives both sides' water, as updateDeviceStatus does.
// An empty bed runs ~3°F cooler than an occupied one at the same water, so each has its own correction:
// correctBed while someone is in bed, correctEmptyBed once the side has been empty a while.
const bedControlTick = async (sensors, status) => {
    try {
        if (!bedControlEnabled() || !status)
            return;
        await settingsDB.read();
        const bothSides = settingsDB.data.left.awayMode || settingsDB.data.right.awayMode;
        for (const side of ['left', 'right']) {
            if (settingsDB.data[side].awayMode || !status[side].isOn)
                continue;
            // In bed on this side, or rolled onto the away side next to it (bedControl.ts sleeperSide)
            if (bedOccupied(side))
                correctBed(side);
            else
                correctEmptyBed(side);
            const waterF = bedWaterF(side);
            if (waterF === null)
                continue;
            const level = fToLevel(waterF);
            if (level === waterTargetLevel(side))
                continue;
            for (const target of bothSides ? ['left', 'right'] : [side]) {
                await executeFunction(target === 'left' ? 'TEMP_LEVEL_LEFT' : 'TEMP_LEVEL_RIGHT', level.toString());
                noteWaterTarget(target, level);
            }
            const bedF = bedTemperatureF(side);
            const bed = bedSide(side);
            const empty = bedIsSettledEmpty(side);
            // While someone is getting into a pre-warmed bed: the water still added, and the share left
            const handoff = bedHandoff(side);
            // The empty bed's own offset and P, and whether its loop is holding for something on the bed
            const emptyControl = bedEmptyControl(side);
            const rawP = emptyControl ? emptyControl.pF : bed ? bedProportionalF(side, bed.setpointF) : 0;
            const pF = Math.round(rawP * 100) / 100;
            const emptyNote = emptyControl
                ? `, empty bed, empty offset ${emptyControl.emptyOffsetF.toFixed(2)}${emptyControl.held ? ', holding' : ''}`
                : '';
            const readFrom = sleeperSide(side);
            const awayNote = readFrom && readFrom !== side ? `, sleeper on the ${readFrom} side` : '';
            logger.info(`BedControl: ${side} bed ${bedF}°F, setpoint ${bed?.setpointF}°F -> water ${levelToF(level)}°F`
                + ` (offset ${bed?.offsetF.toFixed(2)}, P ${pF > 0 ? '+' : ''}${pF.toFixed(2)}${emptyNote}`
                + `${handoff ? `, getting in +${handoff.extraF.toFixed(1)}` : ''}${awayNote})`);
            logComfortEvent('bed_correct', {
                side, bedF, waterF, level, pF, setpointF: bed?.setpointF, offsetF: bed?.offsetF, empty,
                ...(emptyControl ? { emptyOffsetF: emptyControl.emptyOffsetF, emptyHeld: emptyControl.held } : {}),
                ...(handoff ? { handoffF: handoff.extraF, handoffShare: handoff.share } : {}),
                ...(readFrom && readFrom !== side ? { sleeperSide: readFrom } : {}),
            });
        }
    }
    catch (error) {
        logger.error(error);
    }
};
// Bed control and the bed temperature history share one device status read a minute
const minuteTick = async (sensors) => {
    let status = null;
    try {
        await comfortDB.read();
        sampleSurface(sensors);
        const franken = await connectFranken();
        status = await franken.getDeviceStatus(false);
    }
    catch (error) {
        logger.error(error);
    }
    await bedControlTick(sensors, status);
    await autoPowerTick(status);
    await recordBedTemperatures(sensors, status);
};
// Runs 30s into every minute, after any schedule job due on that minute has finished;
// realigns each time so no minute is skipped
const everyMinute = (callback) => {
    const delay = () => 60_000 - ((Date.now() + 30_000) % 60_000);
    const tick = () => {
        callback();
        setTimeout(tick, delay());
    };
    setTimeout(tick, delay());
};
// Sample the room every minute; while either side is on, snapshot every 5 min and re-check
// the room offset every 15
export const startComfortMonitoring = () => {
    everyMinute(() => {
        const sensors = latestSensors();
        sampleRoom(sensors);
        void minuteTick(sensors);
        const minute = new Date().getMinutes();
        if (minute % SNAPSHOT_EVERY_MINUTES === 0 && (sensors?.heatingEnabled?.left || sensors?.heatingEnabled?.right)) {
            logComfortEvent('snapshot', { roomMedianF: medianRoomF() }, sensors);
        }
        if (minute % RECHECK_EVERY_MINUTES === RECHECK_AT_MINUTE)
            void recheck();
    });
};
//# sourceMappingURL=comfort.js.map