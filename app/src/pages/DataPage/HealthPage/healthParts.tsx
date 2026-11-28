/* eslint-disable react/no-multi-comp */
import { Box, Typography } from '@mui/material';
import { HealthComponent, HealthFigure, HealthState, HealthUnit } from '@api/health.ts';
import { COLORS } from '../../../theme.ts';

export const WARN = '#FFC46B';
// Left/right series colours, checked for colour-blind separation and contrast on the card surface
export const SIDE_COLORS = { left: '#3987e5', right: '#d55181', value: '#3987e5' } as const;
export const sideName = (side: string) => (side === 'left' ? 'Left' : side === 'right' ? 'Right' : '');
const SWATCH_SX = { display: 'inline-block', width: 10, height: 3, borderRadius: 2, mr: 0.75, verticalAlign: 3 };
const FIGURE_VALUE_SX = {
  fontSize: 15, fontWeight: 600, letterSpacing: '-0.01em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
};
const ISSUE_SX = {
  fontSize: 13, color: '#FFE6BF', bgcolor: '#2B2212', border: '1px solid #5A4520', borderRadius: '8px', px: 1, py: 0.5, mb: 0.5,
};

// Values arrive in °F (and °F differences); shown in the user's unit
export const convert = (v: number, unit: HealthUnit, celsius: boolean) => {
  if (!celsius) return v;
  if (unit === 'F') return (v - 32) * 5 / 9;
  if (unit === 'dF' || unit === 'perMin') return v * 5 / 9;
  if (unit === 'pctPerF') return v * 9 / 5;
  return v;
};

export const formatValue = (v: number | null | undefined, unit: HealthUnit, celsius: boolean, compact = false): string => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const deg = celsius ? '°C' : '°F';
  const c = convert(v, unit, celsius);
  switch (unit) {
  case 'A': return `${c.toFixed(1)} A`;
  case 'rpm': return compact ? Math.round(c).toLocaleString() : `${Math.round(c).toLocaleString()} rpm`;
  case 'F': return `${c.toFixed(compact ? 0 : 1)}${deg}`;
  case 'dF': return `${c.toFixed(1)}${deg}`;
  case 'pct': return `${c < 1 ? c.toFixed(2) : c.toFixed(1)}%`;
  case 'pctPerF': return compact ? `${c.toFixed(2)}%` : `${c.toFixed(2)}%/${deg}`;
  case 'min': return `${Math.round(c)} min`;
  case 'GB': return `${c.toFixed(1)} GB`;
  case 'perMin': return compact ? c.toFixed(2) : `${c.toFixed(2)}${deg}/min`;
  case 'count': return Math.round(c).toLocaleString();
  default: return String(c);
  }
};

export const figureText = (f: HealthFigure, celsius: boolean) => (f.unit === 'text' ? f.text ?? '—' : formatValue(f.value, f.unit, celsius));

export const STATE_COLOR: Record<HealthState, string> = { ok: COLORS.ok, warn: WARN, info: COLORS.cool };

// Status icon: tick (normal), triangle (check), i (info); always next to a word, never colour alone
export const StateIcon = ({ state, size = 16 }: { state: HealthState; size?: number }) => {
  if (state === 'ok') {
    return (
      <svg width={ size } height={ size } viewBox="0 0 16 16" role="img" aria-label="Normal" style={ { flex: 'none' } }>
        <circle cx="8" cy="8" r="7" fill="#10251F" stroke={ COLORS.ok } strokeWidth="1.4"/>
        <path d="M4.8 8.2l2.1 2.1 4.3-4.4" fill="none" stroke={ COLORS.ok } strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    );
  }
  if (state === 'warn') {
    return (
      <svg width={ size } height={ size } viewBox="0 0 16 16" role="img" aria-label="Check" style={ { flex: 'none' } }>
        <path d="M8 1.6l6.6 12H1.4z" fill="#2B2212" stroke={ WARN } strokeWidth="1.4" strokeLinejoin="round"/>
        <path d="M8 6v3.6" stroke={ WARN } strokeWidth="1.6" strokeLinecap="round"/>
        <circle cx="8" cy="11.6" r=".9" fill={ WARN }/>
      </svg>
    );
  }
  return (
    <svg width={ size } height={ size } viewBox="0 0 16 16" role="img" aria-label="Info" style={ { flex: 'none' } }>
      <circle cx="8" cy="8" r="7" fill="#131C2B" stroke={ COLORS.cool } strokeWidth="1.4"/>
      <path d="M8 7.2v4" stroke={ COLORS.cool } strokeWidth="1.6" strokeLinecap="round"/>
      <circle cx="8" cy="4.9" r=".9" fill={ COLORS.cool }/>
    </svg>
  );
};

export const SideSwatch = ({ side }: { side?: string }) => (
  side === 'left' || side === 'right'
    ? <Box component="span" sx={ { ...SWATCH_SX, bgcolor: SIDE_COLORS[side] } }/>
    : null
);

export const HealthFigureView = ({ figure, celsius }: { figure: HealthFigure; celsius: boolean }) => (
  <Box sx={ { minWidth: 0 } }>
    <Typography sx={ { fontSize: 12, color: COLORS.textTertiary } }><SideSwatch side={ figure.side }/>{ figure.label }</Typography>
    <Typography sx={ FIGURE_VALUE_SX }>
      { figureText(figure, celsius) }
    </Typography>
    { figure.note && <Typography sx={ { fontSize: 11, color: COLORS.textTertiary, lineHeight: 1.35 } }>{ figure.note }</Typography> }
  </Box>
);

export const ComponentRow = ({ component, celsius }: { component: HealthComponent; celsius: boolean }) => (
  <Box
    sx={ {
      display: 'grid', gridTemplateColumns: '22px 1fr auto', columnGap: 1.25, rowGap: 0.5, py: 1.5,
      borderTop: `1px solid ${COLORS.divider}`, '&:first-of-type': { borderTop: 'none', pt: 0.25 },
    } }
  >
    <Box sx={ { pt: '2px' } }><StateIcon state={ component.state }/></Box>
    <Box sx={ { minWidth: 0 } }>
      <Typography sx={ { fontWeight: 600, fontSize: 14 } }>{ component.name }</Typography>
      <Typography sx={ { fontSize: 12, color: COLORS.textTertiary } }>{ component.description }</Typography>
    </Box>
    <Typography sx={ { fontSize: 12, color: STATE_COLOR[component.state], whiteSpace: 'nowrap', textAlign: 'right' } }>
      { component.stateLabel }
    </Typography>
    { component.issues.length > 0 && (
      <Box sx={ { gridColumn: '2 / 4', mt: 0.5 } }>
        { component.issues.map((issue) => (
          <Typography key={ issue } sx={ ISSUE_SX }>
            { issue }
          </Typography>
        )) }
      </Box>
    ) }
    <Box sx={ { gridColumn: '2 / 4', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', columnGap: 1.5, rowGap: 1, mt: 0.5 } }>
      { component.figures.map((f) => <HealthFigureView key={ f.label } figure={ f } celsius={ celsius }/>) }
    </Box>
  </Box>
);
