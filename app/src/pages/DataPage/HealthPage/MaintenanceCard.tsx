/* eslint-disable react/no-multi-comp */
import { useState } from 'react';
import moment from 'moment-timezone';
import { useQueryClient } from '@tanstack/react-query';
import {
  Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, TextField, Typography,
} from '@mui/material';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import {
  deleteMaintenanceEntry, HEALTH_QUERY_KEY, HealthSummary, MaintenanceStatus, patchMaintenance, postMaintenanceDone,
} from '@api/health.ts';
import { reportError, useAppStore } from '@state/appStore.tsx';
import { Section } from '../../TelemetryPage/parts.tsx';
import { COLORS } from '../../../theme.ts';
import { WARN } from './healthParts.tsx';

const SOURCE = { manual: '', auto: 'logged automatically', estimate: 'estimated' } as const;
const fmtDate = (date: string) => moment(date).format('D MMM YYYY');
const DONE_WORD = { insert: 'Replaced', hubDust: 'Last dusted', water: 'Last changed' } as const;
const DIALOG_SX = { bgcolor: COLORS.surface, backgroundImage: 'none', borderRadius: '16px' };
const HISTORY_ROW_SX = {
  display: 'flex', alignItems: 'center', gap: 1, py: 0.5, borderTop: `1px solid ${COLORS.divider}`, '&:first-of-type': { borderTop: 'none' },
};
const FILL_SX = { position: 'absolute', inset: 0, right: 'auto', borderRadius: 999 } as const;
const TICK_SX = { position: 'absolute', top: -3, width: 2, height: 14, borderRadius: 1, bgcolor: WARN } as const;

const dueText = (m: MaintenanceStatus) => {
  if (!m.nextDue || m.daysLeft === null) return 'Logged only';
  if (m.state === 'overdue') return `Overdue by ${-m.daysLeft} day${m.daysLeft === -1 ? '' : 's'}`;
  if (m.state === 'due') return 'Due today';
  return `Due ${fmtDate(m.nextDue)}`;
};

const useApply = () => {
  const queryClient = useQueryClient();
  const setIsUpdating = useAppStore((s) => s.setIsUpdating);
  const notify = useAppStore((s) => s.notify);
  return async (action: string, call: () => Promise<{ data: HealthSummary }>, done?: string) => {
    setIsUpdating(true);
    try {
      const { data } = await call();
      queryClient.setQueryData(HEALTH_QUERY_KEY, data);
      if (done) notify(done, 'success');
      return true;
    } catch (error) {
      reportError(action, error);
      return false;
    } finally {
      setIsUpdating(false);
    }
  };
};

const ItemDialog = ({ item, onClose }: { item: MaintenanceStatus; onClose: () => void }) => {
  const apply = useApply();
  const [date, setDate] = useState(moment().format('YYYY-MM-DD'));
  const [note, setNote] = useState('');
  const intervals = item.id === 'water' ? [null, 3, 6, 12] : item.id === 'insert' ? [6, 7, 8] : [3, 4, 6, 8];

  const save = async () => {
    const call = () => postMaintenanceDone(item.id, date, note.trim() || undefined);
    const logged = await apply(`log the ${item.name.toLowerCase()}`, call, `${item.name} logged`);
    if (logged) onClose();
  };

  return (
    <Dialog open onClose={ onClose } fullWidth maxWidth="xs" PaperProps={ { sx: DIALOG_SX } }>
      <DialogTitle sx={ { fontSize: 17, fontWeight: 600 } }>{ item.name }</DialogTitle>
      <DialogContent>
        <Typography sx={ { fontSize: 13, color: COLORS.textSecondary, mb: 2 } }>{ item.advice }</Typography>

        <Typography sx={ { fontSize: 13, fontWeight: 600, mb: 1 } }>Log it as done</Typography>
        <Box sx={ { display: 'flex', gap: 1, mb: 1 } }>
          <TextField
            type="date"
            size="small"
            label="Date"
            value={ date }
            onChange={ (e) => setDate(e.target.value) }
            slotProps={ { inputLabel: { shrink: true }, htmlInput: { max: moment().format('YYYY-MM-DD') } } }
            sx={ { flex: 1 } }
          />
        </Box>
        <TextField
          size="small"
          label="Note (optional)"
          value={ note }
          onChange={ (e) => setNote(e.target.value) }
          fullWidth
          slotProps={ { htmlInput: { maxLength: 200 } } }
        />

        <Typography sx={ { fontSize: 13, fontWeight: 600, mt: 2.5, mb: 1 } }>Reminder</Typography>
        <Box sx={ { display: 'flex', gap: 1 } }>
          <TextField
            select
            size="small"
            label="Every"
            value={ item.intervalMonths ?? 'off' }
            sx={ { flex: 1 } }
            onChange={ (e) => {
              const intervalMonths = e.target.value === 'off' ? null : Number(e.target.value);
              void apply('change the reminder', () => patchMaintenance(item.id, { intervalMonths }));
            } }
          >
            { intervals.map((n) => <MenuItem key={ n ?? 'off' } value={ n ?? 'off' }>{ n ? `${n} months` : 'No reminder' }</MenuItem>) }
          </TextField>
          <TextField
            select
            size="small"
            label="Remind me before"
            value={ item.remindDays }
            sx={ { flex: 1 } }
            disabled={ !item.intervalMonths }
            onChange={ (e) => void apply('change the reminder', () => patchMaintenance(item.id, { remindDays: Number(e.target.value) })) }
          >
            { [7, 14, 30].map((n) => <MenuItem key={ n } value={ n }>{ `${n} days` }</MenuItem>) }
          </TextField>
        </Box>

        <Typography sx={ { fontSize: 13, fontWeight: 600, mt: 2.5, mb: 0.5 } }>History</Typography>
        { item.history.length === 0 && <Typography sx={ { fontSize: 13, color: COLORS.textTertiary } }>Nothing logged yet</Typography> }
        { item.history.map((h) => (
          <Box key={ h.date } sx={ HISTORY_ROW_SX }>
            <Box sx={ { flex: 1, minWidth: 0 } }>
              <Typography sx={ { fontSize: 13 } }>{ fmtDate(h.date) }</Typography>
              { (h.note || SOURCE[h.source]) && (
                <Typography sx={ { fontSize: 11, color: COLORS.textTertiary } }>
                  { [SOURCE[h.source], h.note].filter(Boolean).join(' · ') }
                </Typography>
              ) }
            </Box>
            <IconButton
              size="small"
              aria-label={ `Delete the entry on ${fmtDate(h.date)}` }
              onClick={ () => {
                if (window.confirm(`Delete the ${item.name.toLowerCase()} entry on ${fmtDate(h.date)}?`)) {
                  void apply('delete the entry', () => deleteMaintenanceEntry(item.id, h.date));
                }
              } }
            >
              <DeleteOutlineIcon fontSize="small" sx={ { color: COLORS.textTertiary } }/>
            </IconButton>
          </Box>
        )) }
      </DialogContent>
      <DialogActions sx={ { px: 3, pb: 2 } }>
        <Button onClick={ onClose } color="inherit">Close</Button>
        <Button variant="contained" onClick={ () => void save() } disabled={ !date }>
          Log { date === moment().format('YYYY-MM-DD') ? 'today' : fmtDate(date) }
        </Button>
      </DialogActions>
    </Dialog>
  );
};

const ItemRow = ({ item, onOpen }: { item: MaintenanceStatus; onOpen: () => void }) => {
  const apply = useApply();
  const attention = item.state === 'soon' || item.state === 'due' || item.state === 'overdue';
  const pct = item.dayOfCycle !== null && item.cycleDays ? Math.min(100, (item.dayOfCycle / item.cycleDays) * 100) : null;
  const tick = item.cycleDays ? Math.max(0, 100 - (item.remindDays / item.cycleDays) * 100) : null;
  const last = item.lastDone;
  const today = moment().format('YYYY-MM-DD');

  return (
    <Box
      sx={ {
        border: `1px solid ${attention ? '#5A4520' : COLORS.border}`, borderRadius: '12px', p: 1.5,
        bgcolor: attention ? '#2B2212' : COLORS.raised,
      } }
    >
      <Box sx={ { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1 } }>
        <Typography sx={ { fontWeight: 600, fontSize: 14 } }>{ item.name }</Typography>
        <Typography sx={ { fontSize: 13, color: attention ? WARN : COLORS.textSecondary, whiteSpace: 'nowrap' } }>{ dueText(item) }</Typography>
      </Box>
      <Typography sx={ { fontSize: 13, color: COLORS.textSecondary } }>
        { last
          ? `${DONE_WORD[item.id]} ${fmtDate(last.date)}${last.source === 'auto' ? ' (logged automatically)' : ''}`
          : 'Not logged yet' }
        { item.id === 'water' && last ? ` · ${moment().diff(moment(last.date), 'days')} days ago` : '' }
      </Typography>
      { pct !== null && (
        <>
          <Box
            role="meter"
            aria-valuemin={ 0 }
            aria-valuemax={ item.cycleDays ?? 0 }
            aria-valuenow={ item.dayOfCycle ?? 0 }
            aria-label={ `${item.name}: days into the cycle` }
            sx={ { position: 'relative', height: 8, borderRadius: 999, bgcolor: '#1E3550', mt: 1.5, mb: 0.75 } }
          >
            <Box sx={ { ...FILL_SX, width: `${pct}%`, bgcolor: attention ? WARN : COLORS.cool } }/>
            { tick !== null && <Box title="Reminder starts" sx={ { ...TICK_SX, left: `${tick}%` } }/> }
          </Box>
          <Box sx={ { display: 'flex', justifyContent: 'space-between', fontSize: 12, color: COLORS.textTertiary } }>
            <span>Day { item.dayOfCycle } of { item.cycleDays }</span>
            <span>{ item.daysLeft === null ? '' : item.daysLeft >= 0 ? `${item.daysLeft} days left` : `${-item.daysLeft} days over` }</span>
          </Box>
        </>
      ) }
      <Box sx={ { display: 'flex', gap: 1, mt: 1.5, flexWrap: 'wrap' } }>
        <Button
          size="small"
          variant={ attention ? 'contained' : 'outlined' }
          disabled={ last?.date === today }
          onClick={ () => void apply(`log the ${item.name.toLowerCase()}`, () => postMaintenanceDone(item.id, today), `${item.name} logged`) }
        >
          { item.id === 'insert' ? 'Mark replaced today' : item.id === 'hubDust' ? 'Mark dusted today' : 'Log water change today' }
        </Button>
        <Button size="small" variant="outlined" color="inherit" onClick={ onOpen } sx={ { borderColor: COLORS.border } }>
          Other date, history…
        </Button>
      </Box>
    </Box>
  );
};

export default function MaintenanceCard({ maintenance }: { maintenance: MaintenanceStatus[] }) {
  const [open, setOpen] = useState<MaintenanceStatus['id'] | null>(null);
  const openItem = maintenance.find((m) => m.id === open);
  return (
    <Section title="Maintenance" aside="Reminders show here and in Home Assistant">
      <Box sx={ { display: 'grid', gap: 1.5 } }>
        { maintenance.map((m) => <ItemRow key={ m.id } item={ m } onOpen={ () => setOpen(m.id) }/>) }
      </Box>
      { openItem && <ItemDialog item={ openItem } onClose={ () => setOpen(null) }/> }
    </Section>
  );
}
