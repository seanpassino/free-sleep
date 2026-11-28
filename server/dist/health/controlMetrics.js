// How well the hub moves and holds the water, from the minute history (bed_temperatures, 30 days):
//  speed_heat / speed_cool  °F per minute from power-on until the water is within 1°F of its target
//                           (only when it started at least 4°F away); ttt_min is the same in minutes
//  hold_error               per day, median |water - target| while the target has been steady
//  effort_heat / effort_cool per day, median hub output per °F the water is held above / below the room,
//                           with nobody in bed (a sleeper's heat changes it 2-4x; empty, it stays within ~20%)
// A weaker pump, a failing cooling module or a fouled loop makes the water move slower and the hub work
// harder for the same lift.
import moment from 'moment-timezone';
import { prisma } from '../db/prisma.js';
const MIN_GAP_F = 4;
const REACHED_F = 1;
const MAX_APPROACH_MIN = 180;
const STEADY_MIN = 10;
const STEADY_TARGET_F = 0.3;
const SETTLE_AFTER_ON_MIN = 20;
const MIN_LIFT_F = 5;
const median = (values) => {
    if (!values.length)
        return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
// Rows of one side split into on-periods (a gap of more than 2 minutes also ends a period)
const onPeriods = (rows) => {
    const periods = [];
    let current = [];
    let lastTs = 0;
    for (const row of rows) {
        if (row.on && row.timestamp - lastTs <= 180 && current.length) {
            current.push(row);
        }
        else if (row.on) {
            if (current.length)
                periods.push(current);
            current = [row];
        }
        else if (current.length) {
            periods.push(current);
            current = [];
        }
        lastTs = row.timestamp;
    }
    if (current.length)
        periods.push(current);
    return periods;
};
const sideSamples = (side, rows, fromTs, timeZone) => {
    const samples = [];
    const holdByDay = new Map();
    const effortByDay = new Map();
    const day = (ts) => moment.tz(ts * 1000, timeZone).startOf('day').unix();
    for (const period of onPeriods(rows)) {
        const start = period.find((r) => r.water !== null && r.target !== null);
        if (!start)
            continue;
        const startTs = period[0].timestamp;
        // Approach after power-on
        const gap = start.target - start.water;
        if (startTs >= fromTs && Math.abs(gap) >= MIN_GAP_F) {
            const reached = period.find((r) => r.timestamp - startTs <= MAX_APPROACH_MIN * 60
                && r.water !== null && r.target !== null && Math.abs(r.water - r.target) <= REACHED_F);
            if (reached && reached.timestamp > start.timestamp) {
                const minutes = (reached.timestamp - start.timestamp) / 60;
                const speed = Math.round(Math.abs(gap) / minutes * 1000) / 1000;
                samples.push({ ts: startTs, metric: gap > 0 ? 'speed_heat' : 'speed_cool', side, value: speed });
                samples.push({ ts: startTs, metric: 'ttt_min', side, value: minutes });
            }
        }
        // Holding: target steady for STEADY_MIN minutes, well after power-on
        for (let i = STEADY_MIN; i < period.length; i++) {
            const row = period[i];
            if (row.timestamp < fromTs || row.timestamp - startTs < SETTLE_AFTER_ON_MIN * 60)
                continue;
            if (row.water === null || row.target === null)
                continue;
            const window = period.slice(i - STEADY_MIN, i + 1).map((r) => r.target).filter((t) => t !== null);
            if (window.length < STEADY_MIN || Math.max(...window) - Math.min(...window) > STEADY_TARGET_F)
                continue;
            const d = day(row.timestamp);
            if (!holdByDay.has(d))
                holdByDay.set(d, []);
            holdByDay.get(d).push(Math.abs(row.water - row.target));
            if (!row.occupied && row.room !== null && row.power !== null && Math.abs(row.water - row.room) >= MIN_LIFT_F) {
                const key = `${d}:${row.water > row.room ? 'heat' : 'cool'}`;
                if (!effortByDay.has(key))
                    effortByDay.set(key, []);
                effortByDay.get(key).push(Math.abs(row.power) / Math.abs(row.water - row.room));
            }
        }
    }
    for (const [d, values] of holdByDay) {
        const value = median(values);
        if (value !== null && values.length >= 30)
            samples.push({ ts: d, metric: 'hold_error', side, value: Math.round(value * 100) / 100 });
    }
    for (const [key, values] of effortByDay) {
        const [d, mode] = key.split(':');
        const value = median(values);
        if (value !== null && values.length >= 30) {
            samples.push({ ts: Number(d), metric: `effort_${mode}`, side, value: Math.round(value * 10000) / 10000 });
        }
    }
    return samples;
};
// Samples for everything from fromTs on (whole local days for the daily ones)
export const controlSamples = async (fromTs, timeZone) => {
    const dayStart = moment.tz(fromTs * 1000, timeZone).startOf('day').unix();
    // Start early enough to see the beginning of an on-period that was running at fromTs
    const rows = await prisma.bed_temperatures.findMany({
        where: { timestamp: { gte: dayStart - 14 * 3600 } },
        orderBy: { timestamp: 'asc' },
    });
    const samples = [];
    for (const side of ['left', 'right']) {
        const sideRows = rows.map((r) => ({
            timestamp: r.timestamp,
            room: r.room,
            water: r[`${side}_water`],
            target: r[`${side}_water_target`],
            power: r[`${side}_power`],
            on: r[`${side}_on`],
            occupied: !!(r.left_present || r.right_present),
        }));
        samples.push(...sideSamples(side, sideRows, dayStart, timeZone));
    }
    return samples;
};
//# sourceMappingURL=controlMetrics.js.map