// Turns the health samples into the Pod health page: each component's state against this Pod's own
// normal values (baselines: seeded, or learned from the first week of data), maintenance, events,
// and the daily history for the trend charts.
import moment from 'moment-timezone';
import { prisma } from '../db/prisma.js';
import logger from '../logger.js';
import settingsDB from '../db/settings.js';
import podHealthDB from '../db/podHealth.js';
import { MAINTENANCE_ITEMS, } from '../db/healthSchema.js';
import { maintenanceLine, maintenanceStatus, needsAttention } from './maintenance.js';
import { emmcIssues, emmcLifeText, emmcSpareText } from './emmc.js';
const DAY = 86400;
const SIDES = ['left', 'right'];
const sideName = (side) => (side === 'left' ? 'Left' : 'Right');
// Baselines are learned once a metric has LEARN_AFTER_DAYS of data, from its first LEARN_FROM_DAYS
const LEARNED_METRICS = [
    'tec_current', 'pump_rpm_full', 'pump_rpm_slow', 'fan_top_ratio', 'fan_bottom_ratio',
    'speed_heat', 'speed_cool', 'ttt_min', 'effort_heat', 'effort_cool', 'heatsink_f',
];
const LEARN_AFTER_DAYS = 3;
const LEARN_FROM_DAYS = 7;
const LEARN_MIN_SAMPLES = 5;
const median = (values) => {
    if (!values.length)
        return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const round = (v, digits = 1) => (v === null ? null : Math.round(v * 10 ** digits) / 10 ** digits);
const pctDiff = (value, base) => Math.round((value / base - 1) * 100);
const cToF = (c) => (c === null ? null : c * 9 / 5 + 32);
const timeZone = () => settingsDB.data.timeZone || 'UTC';
const CALENDAR = { sameDay: '[today]', lastDay: '[yesterday]', lastWeek: 'dddd', sameElse: 'D MMM' };
export const learnBaselines = async () => {
    const now = Date.now() / 1000;
    let changed = false;
    for (const metric of LEARNED_METRICS) {
        if (podHealthDB.data.baselines[metric])
            continue;
        const first = await prisma.health_samples.findFirst({ where: { metric }, orderBy: { timestamp: 'asc' } });
        if (!first || now - first.timestamp < LEARN_AFTER_DAYS * DAY)
            continue;
        const rows = await prisma.health_samples.findMany({ where: { metric }, orderBy: { timestamp: 'asc' }, take: 2000 });
        const values = {};
        for (const side of ['', 'left', 'right']) {
            const sideRows = rows.filter((r) => r.side === side);
            // The first week, or the first few samples of a metric that comes once a day or less
            let use = sideRows.filter((r) => r.timestamp < first.timestamp + LEARN_FROM_DAYS * DAY);
            if (use.length < LEARN_MIN_SAMPLES)
                use = sideRows.slice(0, LEARN_MIN_SAMPLES);
            const m = median(use.map((r) => r.value));
            if (m !== null && use.length >= LEARN_MIN_SAMPLES)
                values[side] = m;
        }
        if (!Object.keys(values).length)
            continue;
        podHealthDB.data.baselines[metric] = {
            values,
            since: moment.tz(first.timestamp * 1000, timeZone()).format('YYYY-MM-DD'),
            source: 'learned',
        };
        changed = true;
        logger.info(`Pod health: learned the normal ${metric}: ${JSON.stringify(values)}`);
    }
    if (changed)
        await podHealthDB.write();
};
// The samples of the last `days`, by metric and side
class Samples {
    byKey = new Map();
    constructor(rows) {
        for (const r of rows) {
            const key = `${r.metric}|${r.side}`;
            if (!this.byKey.has(key))
                this.byKey.set(key, []);
            this.byKey.get(key).push(r);
        }
    }
    rows(metric, side = '', days = 30) {
        const since = Date.now() / 1000 - days * DAY;
        return (this.byKey.get(`${metric}|${side}`) ?? []).filter((r) => r.timestamp >= since);
    }
    values(metric, side = '', days = 30) {
        return this.rows(metric, side, days).map((r) => r.value);
    }
    latest(metric, side = '', days = 30) {
        const rows = this.rows(metric, side, days);
        return rows.length ? rows[rows.length - 1] : null;
    }
    median(metric, side = '', days = 30) {
        return median(this.values(metric, side, days));
    }
    max(metric, side = '', days = 30) {
        const v = this.values(metric, side, days);
        return v.length ? Math.max(...v) : null;
    }
    min(metric, side = '', days = 30) {
        const v = this.values(metric, side, days);
        return v.length ? Math.min(...v) : null;
    }
}
const baseline = (metric, side) => podHealthDB.data.baselines[metric]?.values[side] ?? null;
const figure = (label, value, unit, extra = {}) => ({ label, value, unit, ...extra });
// Compare a recent value with the side's baseline; low/high are allowed fractions (0.1 = 10%)
const compare = (issues, what, value, base, { low, high, unit }) => {
    if (value === null || base === null)
        return;
    if (low !== undefined && value < base * (1 - low)) {
        issues.push(`${what} is ${value.toLocaleString()} ${unit}, ${-pctDiff(value, base)}% below its usual ${round(base, 1).toLocaleString()}`);
    }
    if (high !== undefined && value > base * (1 + high)) {
        issues.push(`${what} is ${value.toLocaleString()} ${unit}, ${pctDiff(value, base)}% above its usual ${round(base, 1).toLocaleString()}`);
    }
};
const usual = (metric, side, unit, digits = 1) => {
    const base = baseline(metric, side);
    return base === null ? 'learning its normal value' : `usual ${round(base, digits).toLocaleString()}${unit ? ` ${unit}` : ''}`;
};
const component = (id, name, description, figures, issues, learning = false) => {
    const state = issues.length ? 'warn' : learning ? 'info' : 'ok';
    return { id, name, description, figures, issues, state, stateLabel: issues.length ? 'Check' : learning ? 'Learning' : 'Normal' };
};
const recentWarnings = async (kinds, days) => prisma.health_events.findMany({
    where: { kind: { in: kinds }, level: 'warn', timestamp: { gte: Math.floor(Date.now() / 1000) - days * DAY } },
    orderBy: { timestamp: 'desc' },
});
const buildComponents = async (s) => {
    const components = [];
    const now = Date.now() / 1000;
    // Cooling modules
    {
        const issues = [];
        const figures = [];
        let learning = false;
        for (const side of SIDES) {
            const value = round(s.median('tec_current', side, 7), 1);
            if (baseline('tec_current', side) === null)
                learning = true;
            compare(issues, `${sideName(side)} cooling module current`, value, baseline('tec_current', side), { low: 0.1, high: 0.1, unit: 'A' });
            figures.push(figure(sideName(side), value, 'A', { side, note: usual('tec_current', side, 'A') }));
        }
        figures.push(figure('Checks (7 days)', s.values('tec_current', 'left', 7).length, 'count', { note: 'each time a side starts' }));
        for (const e of await recentWarnings(['tec_left', 'tec_right'], 7))
            issues.push(e.title);
        components.push(component('cooling', 'Cooling modules', 'Current drawn when a side starts (the only time the firmware measures it). A failing module draws noticeably less.', figures, issues, learning));
    }
    // Pumps
    {
        const issues = [];
        const figures = [];
        for (const side of SIDES) {
            const full = s.rows('pump_rpm_full', side, 30);
            const recent = median(full.slice(-3).map((r) => r.value));
            compare(issues, `${sideName(side)} pump at 100%`, recent, baseline('pump_rpm_full', side), { low: 0.05, unit: 'rpm' });
            const lastFull = full.length ? full[full.length - 1].value : null;
            figures.push(figure(`${sideName(side)} at 100%`, lastFull, 'rpm', { side, note: usual('pump_rpm_full', side, 'rpm', 0) }));
        }
        for (const side of SIDES) {
            const slow = round(s.median('pump_rpm_slow', side, 7), 0);
            compare(issues, `${sideName(side)} pump at normal speed`, slow, baseline('pump_rpm_slow', side), { low: 0.05, unit: 'rpm' });
        }
        const pcts = SIDES.map((side) => s.latest('pump_pct_slow', side, 7)?.value).filter((v) => v !== undefined);
        figures.push(figure(`Normal speed${pcts.length ? ` (${pcts.join(' / ')}%)` : ''}`, null, 'text', {
            text: SIDES.map((side) => round(s.median('pump_rpm_slow', side, 7), 0)?.toLocaleString() ?? '—').join(' / '),
            note: 'left / right, rpm',
        }));
        for (const e of await recentWarnings(['no_water'], 2))
            issues.push(e.title);
        components.push(component('pumps', 'Pumps', 'Speed at 100% during the daily prime, and at normal running speed. Wear or a blockage lowers them.', figures, issues, baseline('pump_rpm_slow', 'left') === null));
    }
    // Water flow sensor (watched, not judged)
    components.push({
        id: 'flow', name: 'Water flow sensor', state: 'info', stateLabel: 'Watching',
        description: 'The firmware\'s flow sensor per side. Its reading follows the water temperature, so it isn\'t used for alerts '
            + 'until it\'s clear what it measures.',
        figures: SIDES.map((side) => {
            const latest = s.latest('flow_sensor', side, 2);
            return figure(sideName(side), null, 'text', { side, text: latest ? String(round(latest.value, 1)) : '—', note: 'raw reading' });
        }),
        issues: [],
    });
    // Water and priming
    {
        const issues = [];
        const tank = s.latest('tank_full', '', 1);
        if (tank && tank.value === 0 && now - tank.timestamp < 2 * 3600)
            issues.push('The water tank reads low: top it up');
        const needs = s.latest('needs_prime', '', 1);
        const needsSince = s.rows('needs_prime', '', 1).filter((r) => r.value > 0);
        if (needs && needs.value > 0 && needsSince.length >= 3)
            issues.push('The firmware has asked for a prime for over 2 hours');
        const primes = await prisma.health_events.findMany({
            where: { kind: 'prime', timestamp: { gte: Math.floor(now - 30 * DAY) } }, orderBy: { timestamp: 'desc' },
        });
        const last = primes[0];
        if (last?.level === 'warn')
            issues.push(`Last prime: ${last.title.toLowerCase()}`);
        await settingsDB.read();
        if (settingsDB.data.primePodDaily?.enabled && (!last || now - last.timestamp > 1.5 * DAY) && s.values('tank_full', '', 30).length > 0) {
            issues.push('No prime in the last day and a half, though the daily prime is on');
        }
        const ok = primes.filter((p) => p.level === 'ok').length;
        components.push(component('water', 'Water and priming', 'Tank level, the daily prime and how many air pockets it cleared.', [
            figure('Tank', null, 'text', {
                text: tank ? (tank.value ? 'Full' : 'Low') : '—',
                note: s.min('tank_full', '', 7) === 0 ? 'read low in the last 7 days' : 'no low readings in 7 days',
            }),
            figure('Last prime', null, 'text', {
                text: last ? moment.tz(last.timestamp * 1000, timeZone()).format('HH:mm') : '—',
                note: last
                    ? `${moment.tz(last.timestamp * 1000, timeZone()).calendar(null, CALENDAR)} · ${last.level === 'ok' ? (last.detail?.split(' · ')[0] ?? 'completed') : 'stopped early'}`
                    : 'none logged yet',
            }),
            figure('Primes (30 days)', null, 'text', {
                text: `${ok} of ${primes.length}`,
                note: primes.length === ok ? 'all completed' : `${primes.length - ok} stopped early`,
            }),
        ], issues));
    }
    // Fans
    {
        const issues = [];
        for (const fan of ['top', 'bottom']) {
            if ((s.max(`fan_${fan}_stalled`, '', 1) ?? 0) > 0)
                issues.push(`The ${fan} fan was driven but didn't spin in the last day`);
            const ratio = s.median(`fan_${fan}_ratio`, '', 7);
            const base = baseline(`fan_${fan}_ratio`, '');
            if (ratio !== null && base !== null && ratio < base * 0.85) {
                issues.push(`The ${fan} fan turns ${-pctDiff(ratio, base)}% slower than usual for the same drive (worn bearing or dust)`);
            }
        }
        const heatsink = s.max('heatsink_f', '', 1);
        const heatsinkBase = baseline('heatsink_f', '');
        const bottomMax = s.max('fan_bottom_rpm', '', 2);
        components.push(component('fans', 'Fans', 'The top fan runs all the time; the bottom one joins when the heat sink is hot. Checked against the speed each should '
            + 'reach for its drive.', [
            figure('Top fan', s.latest('fan_top_rpm', '', 1)?.value ?? null, 'rpm', {
                note: `max ${s.max('fan_top_rpm', '', 1)?.toLocaleString() ?? '—'} rpm today`,
            }),
            figure('Bottom fan', bottomMax ? s.latest('fan_bottom_rpm', '', 1)?.value ?? null : null, bottomMax ? 'rpm' : 'text', {
                text: bottomMax ? undefined : 'Off', note: bottomMax ? `up to ${bottomMax.toLocaleString()} rpm (48 h)` : 'not needed in 48 h',
            }),
            figure('Heat sink', round(heatsink, 1), 'F', {
                note: heatsinkBase !== null ? `max today · usual max ${round(heatsinkBase, 0)}°F` : 'max today',
            }),
        ], issues, baseline('fan_top_ratio', '') === null));
    }
    // Temperature control
    {
        const issues = [];
        const figures = [];
        let learning = false;
        const heat = SIDES.map((side) => s.values('speed_heat', side, 14).length).reduce((a, b) => a + b, 0);
        const cool = SIDES.map((side) => s.values('speed_cool', side, 14).length).reduce((a, b) => a + b, 0);
        const mode = cool > heat ? 'cool' : 'heat';
        for (const side of SIDES) {
            // Night-to-night spread is wide (0.7-1.8 °F/min), so judge only a median of several power-ons
            const speeds = s.values(`speed_${mode}`, side, 14);
            const speed = speeds.length >= 5 ? round(median(speeds), 2) : null;
            if (baseline(`speed_${mode}`, side) === null)
                learning = true;
            const what = `${sideName(side)} ${mode === 'heat' ? 'warm-up' : 'cool-down'} speed`;
            compare(issues, what, speed, baseline(`speed_${mode}`, side), { low: 0.3, unit: '°F/min' });
            const efforts = s.values(`effort_${mode}`, side, 14);
            const effort = efforts.length >= 5 ? median(efforts) : null;
            const effortBase = baseline(`effort_${mode}`, side);
            if (effort !== null && effortBase !== null && effort > effortBase * 1.3) {
                issues.push(`${sideName(side)} side: the hub works ${pctDiff(effort, effortBase)}% harder per °F than usual`);
            }
            const hold = s.median('hold_error', side, 7);
            if (hold !== null && hold > 1)
                issues.push(`${sideName(side)} water strays ${round(hold, 1)}°F from its target (usually under 0.5)`);
        }
        const ttt = s.median('ttt_min', 'right', 14) ?? s.median('ttt_min', 'left', 14);
        const speed = s.median(`speed_${mode}`, 'right', 14) ?? s.median(`speed_${mode}`, 'left', 14);
        figures.push(figure(mode === 'heat' ? 'Warm-up speed' : 'Cool-down speed', round(speed, 2), 'perMin', {
            note: usual(`speed_${mode}`, 'right', '°F/min', 2),
        }));
        figures.push(figure('Time to target', round(ttt, 0), 'min', { note: 'median, 14 days' }));
        const hold = s.median('hold_error', 'right', 7) ?? s.median('hold_error', 'left', 7);
        figures.push(figure('Holds within', round(hold, 1), 'dF', { note: 'median, 7 days' }));
        components.push(component('control', 'Temperature control', 'How fast the water reaches its target after power-on, how closely it holds it, and how hard the hub works per °F away from the room.', figures, issues, learning));
    }
    // Sensors
    {
        const issues = [];
        const tempsFail = s.max('temps_fail_pct', '', 1);
        if (tempsFail !== null && tempsFail > 1)
            issues.push(`Temperature sensor reads failing (${round(tempsFail, 1)}% at worst today)`);
        const drops = s.latest('sensor_drop_pct', '', 1)?.value ?? null;
        if (drops !== null && drops > 1)
            issues.push(`Heart-rate sensor dropping ${round(drops, 2)}% of samples`);
        for (const side of SIDES) {
            const rate = s.min('piezo_rate', side, 1);
            if (rate !== null && rate < 490)
                issues.push(`${sideName(side)} heart-rate sensor sampling at ${round(rate, 0)} Hz (normally 500)`);
            const cap = s.latest('cap_ok', side, 1);
            if (cap && cap.value === 0 && now - cap.timestamp < 2 * 3600)
                issues.push(`${sideName(side)} presence pad reports a bad status`);
        }
        if (s.latest('sensor_up', '', 1)?.value === 0)
            issues.push('The firmware reports the sensor board as down');
        const capText = SIDES.map((side) => {
            const v = s.latest('cap_ok', side, 1)?.value;
            return v === undefined ? '—' : v ? 'Good' : 'Check';
        }).join(' · ');
        components.push(component('sensors', 'Sensors', 'Cover temperature probes, presence pads and the heart-rate sensor.', [
            figure('Temp read failures', round(tempsFail, 2), 'pct', { note: 'worst hour today' }),
            figure('Heart sensor drops', round(drops, 2), 'pct', { note: 'of samples since restart' }),
            figure('Presence pads', null, 'text', { text: capText, note: 'left · right' }),
        ], issues));
    }
    // Hub and system
    {
        const issues = [];
        const margin = s.min('dew_margin_f', '', 1);
        if (margin !== null && margin < 3)
            issues.push(`Water within ${round(margin, 1)}°F of the hub's dew point: condensation risk`);
        const storage = s.latest('storage_free_gb', '', 1)?.value ?? null;
        if (storage !== null && storage < 1)
            issues.push(`Only ${round(storage, 1)} GB of storage left`);
        const cpu = s.max('cpu_c', '', 1);
        if (cpu !== null && cpu > 85)
            issues.push(`Processor reached ${round(cpu, 0)}°C`);
        const emmc = { life: s.latest('emmc_life', '', 1)?.value ?? null, preEol: s.latest('emmc_pre_eol', '', 1)?.value ?? null };
        issues.push(...emmcIssues(emmc));
        for (const e of await recentWarnings(['fs_write_fail', 'boot'], 7))
            issues.push(`${e.title}${e.detail ? `: ${e.detail}` : ''}`);
        components.push(component('system', 'Hub and system', 'Condensation risk inside the hub, storage space and wear, processor and the hardware check at each restart.', [
            figure('Dew-point margin', round(margin, 0), 'dF', { note: 'coldest water vs hub dew point' }),
            figure('Storage free', round(storage, 1), 'GB', { note: `write failures ${s.max('fs_write_fail', '', 1) ?? '—'}` }),
            figure('Storage wear', null, 'text', { text: emmcLifeText(emmc.life), note: emmcSpareText(emmc.preEol) }),
            figure('Processor', round(cToF(cpu), 0), 'F', { note: 'max today' }),
        ], issues));
    }
    return components;
};
const summaryEvents = async () => {
    const since = Math.floor(Date.now() / 1000) - 30 * DAY;
    const rows = await prisma.health_events.findMany({ where: { timestamp: { gte: since } }, orderBy: { timestamp: 'desc' } });
    const seenOk = new Set();
    const events = [];
    for (const r of rows) {
        // Routine successes: only the newest of each kind
        if (r.level === 'ok') {
            if (seenOk.has(r.kind))
                continue;
            seenOk.add(r.kind);
        }
        events.push({
            at: new Date(r.timestamp * 1000).toISOString(), kind: r.kind, level: r.level, title: r.title, detail: r.detail,
        });
    }
    const tz = timeZone();
    for (const id of MAINTENANCE_ITEMS) {
        for (const h of podHealthDB.data.maintenance[id].history) {
            const at = moment.tz(h.date, tz).hour(12);
            if (at.unix() < since - 30 * DAY)
                continue;
            const name = { insert: 'Maintenance insert replaced', hubDust: 'Hub dusted', water: 'Water changed' }[id];
            const detail = h.note ?? (h.source === 'auto' ? 'Logged automatically' : null);
            events.push({ at: at.toISOString(), kind: `maintenance_${id}`, level: 'info', title: name, detail });
        }
    }
    return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);
};
const buildSummary = async () => {
    await podHealthDB.read();
    const since = Math.floor(Date.now() / 1000) - 30 * DAY;
    const rows = await prisma.health_samples.findMany({ where: { timestamp: { gte: since } }, orderBy: { timestamp: 'asc' } });
    const samples = new Samples(rows);
    const components = await buildComponents(samples);
    const tz = timeZone();
    const maintenance = MAINTENANCE_ITEMS.map((id) => maintenanceStatus(podHealthDB.data, id, tz));
    const events = await summaryEvents();
    const boot = await prisma.health_events.findFirst({ where: { kind: 'boot' }, orderBy: { timestamp: 'desc' } });
    const first = await prisma.health_samples.findFirst({ orderBy: { timestamp: 'asc' } });
    const count = await prisma.health_samples.count();
    const warn = components.filter((c) => c.state === 'warn');
    const due = maintenance.filter(needsAttention);
    const normal = components.filter((c) => c.state === 'ok').length;
    const learning = components.filter((c) => c.state === 'info').length;
    const parts = [
        warn.length
            ? `${warn.length} component${warn.length > 1 ? 's' : ''} to check`
            : `${normal} of ${components.length} components normal${learning ? ` · ${learning} learning or watched` : ''}`,
        due.length ? due.map(maintenanceLine).join(' · ') : 'no maintenance due',
    ];
    return {
        at: new Date().toISOString(),
        status: warn.length || due.length ? 'attention' : 'ok',
        headline: warn.length ? 'Needs a look' : due.length ? 'Maintenance due' : 'Healthy',
        subline: parts.join(' · '),
        inServiceSince: podHealthDB.data.inServiceSince,
        lastSelfTest: boot ? { at: new Date(boot.timestamp * 1000).toISOString(), ok: boot.level === 'ok' } : null,
        components,
        maintenance,
        events,
        collecting: { since: first ? new Date(first.timestamp * 1000).toISOString() : null, samples: count },
    };
};
// Home Assistant polls every 30 s and the app every minute; the data changes every 5-15 minutes
const CACHE_MS = 60_000;
let cached = null;
export const healthSummary = async ({ fresh = false } = {}) => {
    if (!fresh && cached && Date.now() - cached.at < CACHE_MS)
        return cached.summary;
    const summary = await buildSummary();
    cached = { at: Date.now(), summary };
    return summary;
};
const SERIES = [
    {
        id: 'pump_rpm_full', title: 'Pump speed at 100%', subtitle: 'Daily prime, rpm',
        unit: 'rpm', sided: true, relBand: { low: 0.05, high: 0.05 }, primary: true,
    },
    {
        id: 'tec_current', title: 'Cooling module current', subtitle: 'When a side starts, amps',
        unit: 'A', sided: true, relBand: { low: 0.1, high: 0.1 }, primary: true,
    },
    {
        id: 'speed_heat', title: 'Water warm-up speed', subtitle: '°F per minute after power-on',
        unit: 'perMin', sided: true, relBand: { low: 0.3, high: 0.5 }, pair: 'speed', primary: true,
    },
    {
        id: 'speed_cool', title: 'Water cool-down speed', subtitle: '°F per minute after power-on',
        unit: 'perMin', sided: true, relBand: { low: 0.3, high: 0.5 }, pair: 'speed', primary: true,
    },
    {
        id: 'effort_heat', title: 'Hub effort per °F (heating)', subtitle: '% of full output per °F above the room, empty bed',
        unit: 'pctPerF', sided: true, scale: 100, relBand: { low: 0.3, high: 0.3 }, pair: 'effort', primary: true,
    },
    {
        id: 'effort_cool', title: 'Hub effort per °F (cooling)', subtitle: '% of full output per °F below the room, empty bed',
        unit: 'pctPerF', sided: true, scale: 100, relBand: { low: 0.3, high: 0.3 }, pair: 'effort', primary: true,
    },
    {
        id: 'pump_rpm_slow', title: 'Pump speed at normal running', subtitle: 'rpm (left 50%, right 52%)',
        unit: 'rpm', sided: true, relBand: { low: 0.05, high: 0.05 },
    },
    {
        id: 'fan_top_ratio', title: 'Top fan speed for its drive', subtitle: 'rpm at full drive, estimated',
        unit: 'rpm', sided: false, relBand: { low: 0.15, high: 0.15 },
    },
    {
        id: 'hold_error', title: 'How closely the water holds its target', subtitle: 'Median °F off target',
        unit: 'dF', sided: true, absBand: { low: 0, high: 1 },
    },
    { id: 'heatsink_f', title: 'Heat sink temperature', subtitle: 'Daily maximum, °F', unit: 'F', sided: false, aggregate: 'max' },
    {
        id: 'sensor_drop_pct', title: 'Heart-rate sensor samples dropped', subtitle: '% since restart',
        unit: 'pct', sided: false, aggregate: 'max', absBand: { low: 0, high: 1 },
    },
];
export const healthHistory = async (days) => {
    await podHealthDB.read();
    const tz = timeZone();
    const since = moment.tz(tz).startOf('day').subtract(days - 1, 'days').unix();
    const rows = await prisma.health_samples.findMany({
        where: { timestamp: { gte: since }, metric: { in: SERIES.map((d) => d.id) } },
        orderBy: { timestamp: 'asc' },
    });
    const byMetric = new Map();
    for (const r of rows) {
        if (!byMetric.has(r.metric))
            byMetric.set(r.metric, []);
        byMetric.get(r.metric).push(r);
    }
    const series = SERIES.map((def) => {
        const scale = def.scale ?? 1;
        const days = new Map();
        for (const r of byMetric.get(def.id) ?? []) {
            const date = moment.tz(r.timestamp * 1000, tz).format('YYYY-MM-DD');
            const key = def.sided ? r.side : 'value';
            if (def.sided && key !== 'left' && key !== 'right')
                continue;
            if (!days.has(date))
                days.set(date, {});
            (days.get(date)[key] ??= []).push(r.value * scale);
        }
        const points = [...days.entries()].map(([date, sides]) => {
            const point = { date };
            for (const [key, values] of Object.entries(sides)) {
                const v = def.aggregate === 'max' ? Math.max(...values) : median(values);
                if (v !== null)
                    point[key] = Math.round(v * 1000) / 1000;
            }
            return point;
        });
        const bands = {};
        for (const key of def.sided ? ['left', 'right'] : ['value']) {
            if (def.absBand) {
                bands[key] = def.absBand;
            }
            else if (def.relBand) {
                const base = baseline(def.id, key === 'value' ? '' : key);
                if (base !== null)
                    bands[key] = { low: base * scale * (1 - def.relBand.low), high: base * scale * (1 + def.relBand.high) };
            }
        }
        return { id: def.id, title: def.title, subtitle: def.subtitle, unit: def.unit, sided: def.sided, primary: !!def.primary, points, bands };
    });
    // Of each heat/cool pair, only the one with more data in the range is primary
    for (const pair of new Set(SERIES.map((d) => d.pair).filter(Boolean))) {
        const members = series.filter((s) => SERIES.find((d) => d.id === s.id)?.pair === pair);
        const best = [...members].sort((a, b) => b.points.length - a.points.length)[0];
        for (const m of members)
            m.primary = m === best;
    }
    return { days, series };
};
//# sourceMappingURL=healthStatus.js.map