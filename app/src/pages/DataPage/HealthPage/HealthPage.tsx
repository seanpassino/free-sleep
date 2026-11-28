/* eslint-disable react/no-multi-comp */
// Data → Pod health: overall status, maintenance reminders, each component against this Pod's own
// normal values, trends, and recent events. Data comes from server/src/health (firmware log, raw
// sensors and the minute history), refreshed every 5-15 minutes.
import { useState } from 'react';
import moment from 'moment-timezone';
import { Alert, Box, Skeleton, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import HealthAndSafetyOutlinedIcon from '@mui/icons-material/HealthAndSafetyOutlined';
import PageContainer from '../../PageContainer.tsx';
import ErrorBoundary from '@components/ErrorBoundary.tsx';
import Header from '../Header';
import { HealthEvent, HealthSummary, useHealth, useHealthHistory } from '@api/health.ts';
import { useSettings } from '@api/settings.ts';
import { Section } from '../../TelemetryPage/parts.tsx';
import { COLORS } from '../../../theme.ts';
import { ComponentRow, StateIcon, STATE_COLOR } from './healthParts.tsx';
import MaintenanceCard from './MaintenanceCard.tsx';
import HealthChart from './HealthChart.tsx';

const RANGES = [30, 90, 365];
const DAY_WORDS = { sameDay: '[today]', lastDay: '[yesterday]', sameElse: 'D MMM' };
const STATS_SX = {
  display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1.25, mt: 2, pt: 1.75, borderTop: `1px solid ${COLORS.divider}`,
};
const LINK_SX = { font: 'inherit', fontSize: 13, color: COLORS.cool, background: 'none', border: 0, p: 0, mt: 2, cursor: 'pointer' };
const EVENT_SX = {
  display: 'grid', gridTemplateColumns: '22px 1fr auto', columnGap: 1.25, py: 1.25,
  borderTop: `1px solid ${COLORS.divider}`, '&:first-of-type': { borderTop: 'none', pt: 0 },
};

const Stat = ({ label, value, note }: { label: string; value: string; note: string }) => (
  <Box sx={ { minWidth: 0 } }>
    <Typography sx={ { fontSize: 12, color: COLORS.textTertiary } }>{ label }</Typography>
    <Typography sx={ { fontSize: 17, fontWeight: 600, letterSpacing: '-0.02em' } }>{ value }</Typography>
    <Typography sx={ { fontSize: 11, color: COLORS.textTertiary } }>{ note }</Typography>
  </Box>
);

const StatusCard = ({ h }: { h: HealthSummary }) => {
  const ok = h.status === 'ok';
  const next = h.maintenance.filter((m) => m.daysLeft !== null).sort((a, b) => (a.daysLeft as number) - (b.daysLeft as number))[0];
  const issues = h.components.reduce((n, c) => n + c.issues.length, 0);
  const months = moment().diff(moment(h.inServiceSince), 'months');
  return (
    <Section title="Pod health" aside={ `Updated ${moment(h.at).format('HH:mm')}` }>
      <Box sx={ { display: 'flex', gap: 1.75, alignItems: 'center' } }>
        <Box sx={ { flex: 'none' } }><StateIcon state={ ok ? 'ok' : 'warn' } size={ 44 }/></Box>
        <Box sx={ { minWidth: 0 } }>
          <Typography sx={ { fontSize: 20, fontWeight: 600, letterSpacing: '-0.02em' } }>{ h.headline }</Typography>
          <Typography sx={ { fontSize: 13, color: COLORS.textSecondary } }>{ h.subline }</Typography>
          <Typography sx={ { fontSize: 12, color: COLORS.textTertiary } }>
            In service { months } month{ months === 1 ? '' : 's' } (since { moment(h.inServiceSince).format('D MMM YYYY') })
          </Typography>
        </Box>
      </Box>
      <Box sx={ { display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1.75 } }>
        { h.components.map((c) => (
          <Box
            key={ c.id }
            component="a"
            href={ `#health-${c.id}` }
            sx={ {
              display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 12, pl: 1, pr: 1.25, py: 0.5, borderRadius: 999,
              border: `1px solid ${c.state === 'warn' ? '#5A4520' : COLORS.border}`, bgcolor: COLORS.raised,
              color: COLORS.textSecondary, textDecoration: 'none',
            } }
          >
            <StateIcon state={ c.state } size={ 14 }/>{ c.name }
          </Box>
        )) }
      </Box>
      <Box sx={ STATS_SX }>
        <Stat
          label="Next maintenance"
          value={ next ? (next.daysLeft as number) < 0 ? 'Overdue' : `${next.daysLeft} days` : '—' }
          note={ next ? `${next.name.toLowerCase()}, ${moment(next.nextDue).format('D MMM')}` : 'none scheduled' }
        />
        <Stat
          label="Restart check"
          value={ h.lastSelfTest ? moment(h.lastSelfTest.at).format('HH:mm') : '—' }
          note={ h.lastSelfTest
            ? `${moment(h.lastSelfTest.at).calendar(null, DAY_WORDS)} · ${h.lastSelfTest.ok ? 'as usual' : 'new messages'}`
            : 'not seen yet' }
        />
        <Stat label="Open issues" value={ String(issues) } note={ issues ? 'see below' : 'none' }/>
      </Box>
    </Section>
  );
};

const ComponentsCard = ({ h, celsius }: { h: HealthSummary; celsius: boolean }) => (
  <Section title="Components" aside="Compared with this Pod's own normal values">
    { h.components.map((c) => (
      <Box key={ c.id } id={ `health-${c.id}` } sx={ { scrollMarginTop: '16px' } }>
        <ComponentRow component={ c } celsius={ celsius }/>
      </Box>
    )) }
  </Section>
);

const TrendsCard = ({ h, celsius }: { h: HealthSummary; celsius: boolean }) => {
  const [days, setDays] = useState(30);
  const [more, setMore] = useState(false);
  const { data, isError } = useHealthHistory(days);
  const primary = data?.series.filter((s) => s.primary) ?? [];
  const others = data?.series.filter((s) => !s.primary && s.points.length > 0) ?? [];
  const since = h.collecting.since ? moment(h.collecting.since).format('D MMM') : null;
  return (
    <Section title="Trends" aside="Shaded: normal range">
      <ToggleButtonGroup
        size="small"
        exclusive
        value={ days }
        onChange={ (_e, v: number | null) => v && setDays(v) }
        sx={ { mb: 1.5, '& .MuiToggleButton-root': { fontSize: 12, px: 1.5, py: 0.5, textTransform: 'none' } } }
      >
        { RANGES.map((d) => <ToggleButton key={ d } value={ d }>{ d === 365 ? '1 year' : `${d} days` }</ToggleButton>) }
      </ToggleButtonGroup>
      { since && (
        <Typography sx={ { fontSize: 12, color: COLORS.textTertiary, mt: -0.75, mb: 1.5 } }>
          History since { since }: firmware data from the last ~6 days of logs, water and effort from the 30-day minute history
        </Typography>
      ) }
      { isError && <Alert severity="warning">Couldn&apos;t load the history.</Alert> }
      { !data && !isError && <Skeleton variant="rounded" height={ 200 } sx={ { bgcolor: COLORS.raised } }/> }
      <Box sx={ { display: 'grid', gap: 3 } }>
        { primary.map((s) => <HealthChart key={ s.id } series={ s } days={ days } celsius={ celsius }/>) }
        { more && others.map((s) => <HealthChart key={ s.id } series={ s } days={ days } celsius={ celsius }/>) }
      </Box>
      { others.length > 0 && (
        <Box component="button" onClick={ () => setMore(!more) } sx={ LINK_SX }>
          { more ? 'Fewer charts' : `More charts (${others.length})` }
        </Box>
      ) }
    </Section>
  );
};

const EventsCard = ({ events }: { events: HealthEvent[] }) => (
  <Section title="Health events" aside="Last 30 days">
    { events.length === 0 && <Typography sx={ { fontSize: 13, color: COLORS.textTertiary } }>Nothing yet</Typography> }
    { events.map((e) => (
      <Box
        key={ `${e.kind}-${e.at}` }
        sx={ EVENT_SX }
      >
        <Box sx={ { pt: '2px' } }><StateIcon state={ e.level }/></Box>
        <Typography sx={ { fontSize: 14, color: e.level === 'warn' ? STATE_COLOR.warn : COLORS.text } }>{ e.title }</Typography>
        <Typography sx={ { fontSize: 12, color: COLORS.textTertiary, whiteSpace: 'nowrap' } }>
          { moment(e.at).calendar(null, { sameDay: '[Today] HH:mm', lastDay: '[Yesterday] HH:mm', lastWeek: 'ddd HH:mm', sameElse: 'D MMM' }) }
        </Typography>
        { e.detail && <Typography sx={ { gridColumn: '2 / 4', fontSize: 12, color: COLORS.textTertiary } }>{ e.detail }</Typography> }
      </Box>
    )) }
  </Section>
);

export default function HealthPage() {
  const { data: h, isError } = useHealth();
  const { data: settings } = useSettings();
  const celsius = settings?.temperatureFormat === 'celsius';

  return (
    <PageContainer sx={ { maxWidth: '640px', alignItems: 'stretch', gap: 2, mt: 0 } }>
      <Header title="Pod health" icon={ <HealthAndSafetyOutlinedIcon/> }/>
      { isError && !h && <Alert severity="warning">Couldn&apos;t load Pod health from the Pod.</Alert> }
      { !h && !isError && (
        <>
          <Skeleton variant="rounded" height={ 220 } sx={ { borderRadius: '18px', bgcolor: COLORS.surface } }/>
          <Skeleton variant="rounded" height={ 320 } sx={ { borderRadius: '18px', bgcolor: COLORS.surface } }/>
        </>
      ) }
      { h && (
        <ErrorBoundary componentName="Pod health">
          <Box sx={ { display: 'grid', gap: 2 } }>
            <StatusCard h={ h }/>
            <MaintenanceCard maintenance={ h.maintenance }/>
            <ComponentsCard h={ h } celsius={ celsius }/>
            <TrendsCard h={ h } celsius={ celsius }/>
            <EventsCard events={ h.events }/>
          </Box>
        </ErrorBoundary>
      ) }
    </PageContainer>
  );
}
