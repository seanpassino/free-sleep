// Maintenance reminders: the insert (Eight Sleep: every 6-8 months, set to 6 here because this Pod's
// water runs warm much of the night and turned sour once the first insert was ~9 months old), dusting
// the hub (Eight Sleep: every 3-8 months; done with the insert) and water changes (logged only: Eight
// Sleep gives no drain interval for Pod 4/5, the insert keeps the water clean).
import moment from 'moment-timezone';
import { MaintenanceItem, MaintenanceItemId, MaintenanceState, MaintenanceStatus, PodHealthDB } from '../db/healthSchema.js';

const NAMES: Record<MaintenanceItemId, string> = {
  insert: 'Maintenance insert',
  hubDust: 'Dust the hub',
  water: 'Water change',
};

const ADVICE: Record<MaintenanceItemId, string> = {
  insert: 'Eight Sleep says every 6-8 months. It keeps the water clean; a fouled loop shows up later as lower pump speed and '
    + 'slower warm-up. No need to drain to swap it. When you do, look at and smell the water: drain and refill with tap water '
    + 'only if it\'s cloudy or smells.',
  hubDust: 'Eight Sleep says every 3-8 months. Dust on the fans and heat sink makes the hub work harder; a heat sink running '
    + 'hotter than usual for the same load is the sign. Easiest to do with the insert.',
  water: 'No set interval for this Pod: the insert keeps the water clean. Change it if it looks cloudy or smells, or if pump '
    + 'speed or warm-up drop. Logged automatically when the tank reads empty and then full.',
};

export const maintenanceStatus = (db: PodHealthDB, id: MaintenanceItemId, timeZone: string): MaintenanceStatus => {
  const item: MaintenanceItem = db.maintenance[id];
  const today = moment.tz(timeZone).startOf('day');
  const history = [...item.history].sort((a, b) => b.date.localeCompare(a.date));
  const lastDone = history[0] ?? null;

  let nextDue: moment.Moment | null = null;
  let cycleStart: moment.Moment | null = null;
  if (item.intervalMonths) {
    if (lastDone) {
      cycleStart = moment.tz(lastDone.date, timeZone);
      nextDue = cycleStart.clone().add(item.intervalMonths, 'months');
    } else if (item.firstDue) {
      nextDue = moment.tz(item.firstDue, timeZone);
      cycleStart = nextDue.clone().subtract(item.intervalMonths, 'months');
    }
  }

  const daysLeft = nextDue ? nextDue.diff(today, 'days') : null;
  let state: MaintenanceState = 'logOnly';
  if (daysLeft !== null) {
    if (daysLeft < 0) state = 'overdue';
    else if (daysLeft === 0) state = 'due';
    else if (daysLeft <= item.remindDays) state = 'soon';
    else state = 'ok';
  }

  return {
    id,
    name: NAMES[id],
    advice: ADVICE[id],
    intervalMonths: item.intervalMonths,
    remindDays: item.remindDays,
    lastDone,
    nextDue: nextDue ? nextDue.format('YYYY-MM-DD') : null,
    daysLeft,
    dayOfCycle: cycleStart ? Math.max(0, today.diff(cycleStart, 'days')) : null,
    cycleDays: cycleStart && nextDue ? nextDue.diff(cycleStart, 'days') : null,
    state,
    history,
  };
};

export const needsAttention = (m: MaintenanceStatus) => m.state === 'soon' || m.state === 'due' || m.state === 'overdue';

export const maintenanceLine = (m: MaintenanceStatus): string => {
  if (m.daysLeft === null) return '';
  if (m.state === 'overdue') return `${m.name} overdue by ${-m.daysLeft} day${m.daysLeft === -1 ? '' : 's'}`;
  if (m.state === 'due') return `${m.name} due today`;
  return `${m.name} due in ${m.daysLeft} day${m.daysLeft === 1 ? '' : 's'}`;
};
