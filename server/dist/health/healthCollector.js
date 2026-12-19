// Collects Pod health data in the background:
//  - every 5 min: new firmware log lines (journalctl, from a saved cursor; the first run reads the
//    whole journal, ~6 days)
//  - every 15 min: raw sensor files (heat sink, condensation margin, presence pads) and system figures
//  - every hour: water speed / holding / effort from the minute history (the first run, 30 days),
//    learned baselines, and pruning once a day
// State (journal cursor, parser state) lives in /persistent/free-sleep-data/health-state.json.
import fs from 'fs';
import moment from 'moment-timezone';
import config from '../config.js';
import logger from '../logger.js';
import settingsDB from '../db/settings.js';
import podHealthDB from '../db/podHealth.js';
import { readLatestRecords } from '../8sleep/rawSensors.js';
import { cpuCelsius } from '../routes/telemetry/telemetry.js';
import { newParserState, parseFirmwareLines, readFirmwareJournal } from './firmwareLog.js';
import { controlSamples } from './controlMetrics.js';
import { pruneHealth, saveEvents, saveSamples } from './healthStore.js';
import { learnBaselines } from './healthStatus.js';
import { readEmmc } from './emmc.js';
const STATE_FILE = `${config.dbFolder}health-state.json`;
const FIRST_JOURNAL_SECONDS = 8 * 86400;
const FIRST_CONTROL_DAYS = 31;
const JOURNAL_EVERY_MS = 5 * 60_000;
const SENSORS_EVERY_MS = 15 * 60_000;
const HOURLY_MS = 60 * 60_000;
const HOUR = 3600;
const STALE_RAW_S = 10 * 60;
let state = { cursor: null, parser: newParserState(), lastJournalTs: null, controlDoneUntil: null, lastPrune: null };
let journalRunning = false;
const loadState = () => {
    try {
        const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
        state = { ...state, ...saved, parser: { ...newParserState(), ...(saved.parser ?? {}) } };
    }
    catch {
        // First run
    }
};
const saveState = () => {
    try {
        fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state));
        fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
    }
    catch (error) {
        logger.error(error);
    }
};
const timeZone = () => settingsDB.data.timeZone || 'UTC';
const localDate = (ts) => moment.tz(ts * 1000, timeZone()).format('YYYY-MM-DD');
// Compare each boot's hardware messages with the usual ones for this Pod
const bootEvents = async (boots) => {
    const events = [];
    for (const boot of boots) {
        let known = podHealthDB.data.knownBootFaults;
        if (known === null) {
            known = boot.faults;
            podHealthDB.data.knownBootFaults = known;
            await podHealthDB.write();
            logger.info(`Pod health: learned ${known.length} usual boot messages`);
        }
        const added = boot.faults.filter((f) => !known.includes(f));
        const gone = known.filter((f) => !boot.faults.includes(f));
        events.push(added.length
            ? {
                ts: boot.ts, kind: 'boot', level: 'warn',
                title: `New hardware message${added.length > 1 ? 's' : ''} at restart`,
                detail: added.join(' · '),
            }
            : {
                ts: boot.ts, kind: 'boot', level: 'ok', title: 'Restart: hardware check as usual',
                detail: gone.length
                    ? `${gone.length} usual message${gone.length > 1 ? 's' : ''} missing this time`
                    : `${known.length} known messages for this model`,
            });
    }
    return events;
};
// The tank went from low/empty to full: log a water change (unless one is already logged near then)
const recordRefills = async (refills) => {
    const events = [];
    for (const ts of refills) {
        const date = localDate(ts);
        const history = podHealthDB.data.maintenance.water.history;
        const near = history.some((h) => Math.abs(moment(h.date).diff(moment(date), 'days')) <= 3);
        if (!near) {
            history.push({ date, source: 'auto', note: 'Tank read empty, then full' });
            history.sort((a, b) => a.date.localeCompare(b.date));
            await podHealthDB.write();
            logger.info(`Pod health: logged a water change on ${date}`);
        }
        events.push({ ts, kind: 'water_change', level: 'info', title: 'Water refilled', detail: 'The tank read empty, then full' });
    }
    return events;
};
const collectJournal = async () => {
    if (journalRunning)
        return;
    journalRunning = true;
    try {
        const journal = await readFirmwareJournal(state.cursor, FIRST_JOURNAL_SECONDS).catch(async (error) => {
            // A cursor from a rotated-away journal: carry on from the last line seen
            if (!state.cursor)
                throw error;
            logger.warn(`Pod health: journal cursor rejected, reading since the last line (${error})`);
            const since = state.lastJournalTs ? Date.now() / 1000 - state.lastJournalTs : FIRST_JOURNAL_SECONDS;
            return readFirmwareJournal(null, since);
        });
        const parsed = parseFirmwareLines(journal.lines, state.parser);
        await saveSamples(parsed.samples);
        await saveEvents([...parsed.events, ...await bootEvents(parsed.boots), ...await recordRefills(parsed.refills)]);
        if (journal.cursor)
            state.cursor = journal.cursor;
        if (journal.lines.length)
            state.lastJournalTs = journal.lines[journal.lines.length - 1].ts;
        saveState();
        if (journal.lines.length > 1000) {
            logger.info(`Pod health: read ${journal.lines.length} firmware log lines, ${parsed.samples.length} samples`);
        }
    }
    catch (error) {
        logger.error('Pod health: reading the firmware log failed', error);
    }
    finally {
        journalRunning = false;
    }
};
const collectSensors = async () => {
    try {
        const now = Date.now() / 1000;
        const samples = [];
        const add = (metric, side, value, mode = 'last') => {
            if (typeof value === 'number' && Number.isFinite(value))
                samples.push({ ts: now, metric, side, value, bucket: HOUR, mode });
        };
        const { frzTemp, capSense } = readLatestRecords(['frzTemp', 'capSense']);
        const fresh = (r) => r && now - r.ts < STALE_RAW_S;
        const cToF = (centiC) => (typeof centiC === 'number' ? centiC / 100 * 9 / 5 + 32 : null);
        if (fresh(frzTemp)) {
            add('heatsink_f', '', cToF(frzTemp.hs), 'max');
            const waters = [cToF(frzTemp.left), cToF(frzTemp.right)].filter((v) => v !== null);
            const dew = state.parser.dewPointC;
            if (waters.length && dew !== null)
                add('dew_margin_f', '', Math.min(...waters) - (dew * 9 / 5 + 32), 'min');
        }
        if (fresh(capSense)) {
            for (const side of ['left', 'right'])
                add('cap_ok', side, capSense[side]?.status === 'good' ? 1 : 0, 'min');
        }
        const storage = await fs.promises.statfs('/persistent').catch(() => null);
        if (storage)
            add('storage_free_gb', '', storage.bavail * storage.bsize / 1e9, 'min');
        add('cpu_c', '', cpuCelsius(), 'max');
        const emmc = readEmmc();
        add('emmc_life', '', emmc.life, 'max');
        add('emmc_pre_eol', '', emmc.preEol, 'max');
        await saveSamples(samples);
    }
    catch (error) {
        logger.error('Pod health: sampling sensors failed', error);
    }
};
const collectHourly = async () => {
    try {
        const now = Math.floor(Date.now() / 1000);
        // Redo the last two days each time (an on-period can span midnight and the daily medians grow)
        const from = state.controlDoneUntil ? state.controlDoneUntil - 2 * 86400 : now - FIRST_CONTROL_DAYS * 86400;
        await saveSamples(await controlSamples(from, timeZone()));
        state.controlDoneUntil = now;
        await learnBaselines();
        if (!state.lastPrune || now - state.lastPrune > 86400) {
            await pruneHealth();
            state.lastPrune = now;
        }
        saveState();
    }
    catch (error) {
        logger.error('Pod health: hourly job failed', error);
    }
};
// One pass of everything (startup, and the test harness)
export const collectHealthOnce = async () => {
    await collectJournal();
    await collectSensors();
    await collectHourly();
};
export const startHealthCollector = () => {
    loadState();
    logger.info(`Pod health: collector starting (${state.cursor ? 'resuming the firmware log' : 'first run, reading the whole firmware log'})`);
    void collectHealthOnce();
    setInterval(() => void collectJournal(), JOURNAL_EVERY_MS);
    setInterval(() => void collectSensors(), SENSORS_EVERY_MS);
    setInterval(() => void collectHourly(), HOURLY_MS);
};
//# sourceMappingURL=healthCollector.js.map