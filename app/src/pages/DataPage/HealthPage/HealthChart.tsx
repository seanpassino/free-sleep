// One Pod health trend: daily values over the selected range (dates without data leave a gap in
// time, so a new metric starts at the right edge), the normal range as a shaded band, left/right
// lines with end labels, a crosshair tooltip and a table view.
import { PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import moment from 'moment-timezone';
import { Box, Typography } from '@mui/material';
import { HealthSeries } from '@api/health.ts';
import { COLORS } from '../../../theme.ts';
import { convert, formatValue, SIDE_COLORS, sideName } from './healthParts.tsx';

type Key = 'left' | 'right' | 'value';
const HEIGHT = 170;
const M = { top: 8, right: 46, bottom: 22, left: 44 };
const DAY_MS = 86_400_000;
const BAND_FILL = 'rgba(163,169,184,0.10)';
const BAND_KEY_SX = { width: 14, height: 8, borderRadius: '2px', bgcolor: BAND_FILL, border: '1px solid #2c3244' };
const TABLE_SX = {
  width: '100%', fontSize: 12, borderCollapse: 'collapse', mt: 0.5, fontVariantNumeric: 'tabular-nums',
  '& td, & th': { py: 0.25, textAlign: 'right' }, '& th:first-of-type, & td:first-of-type': { textAlign: 'left' },
} as const;
type Values = Partial<Record<Key, number>>;

const niceTicks = (lo: number, hi: number, count = 4): number[] => {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 0.5) ?? 10 * mag;
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-9; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
  return ticks;
};

export default function HealthChart({ series, days, celsius }: { series: HealthSeries; days: number; celsius: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    if (!ref.current) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  const keys: Key[] = series.sided ? ['left', 'right'] : ['value'];
  const unit = series.unit;
  const end = moment().startOf('day').valueOf();
  const start = end - (days - 1) * DAY_MS;

  const { points, lo, hi } = useMemo(() => {
    const pts = series.points.map((p) => ({
      t: moment(p.date).valueOf(),
      date: p.date,
      v: Object.fromEntries(keys.map((k) => [k, p[k] === undefined ? undefined : convert(p[k] as number, unit, celsius)])) as Values,
    }));
    const values = pts.flatMap((p) => keys.map((k) => p.v[k]).filter((v): v is number => v !== undefined));
    for (const k of keys) {
      const band = series.bands[k];
      if (band) values.push(convert(band.low, unit, celsius), convert(band.high, unit, celsius));
    }
    let min = values.length ? Math.min(...values) : 0;
    let max = values.length ? Math.max(...values) : 1;
    const pad = (max - min || Math.abs(max) || 1) * 0.12;
    min -= pad;
    max += pad;
    if (min < 0 && values.every((v) => v >= 0)) min = 0;
    return { points: pts, lo: min, hi: max };
  }, [series, celsius]);

  const ticks = niceTicks(lo, hi);
  const yLo = Math.min(lo, ticks[0] ?? lo);
  const yHi = Math.max(hi, ticks[ticks.length - 1] ?? hi);
  const plotW = width - M.left - M.right;
  const x = (t: number) => M.left + (days <= 1 ? plotW : ((t - start) / (end - start)) * plotW);
  const y = (v: number) => M.top + (1 - (v - yLo) / (yHi - yLo || 1)) * (HEIGHT - M.top - M.bottom);
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  const tickDigits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const tickLabel = (v: number) => v.toLocaleString(undefined, { minimumFractionDigits: tickDigits, maximumFractionDigits: tickDigits });
  // Values are already converted, so format them without converting again
  const show = (v: number | undefined) => (v === undefined ? '—' : formatValue(v, unit, false).replace('°F', celsius ? '°C' : '°F'));

  const last = points[points.length - 1];
  const onMove = (e: PointerEvent<SVGRectElement>) => {
    if (!points.length) return;
    const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - box.left;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.t) - px) < Math.abs(x(points[best].t) - px)) best = i;
    });
    setHover(best);
  };

  const endLabels = (() => {
    if (!last) return [];
    const labels = keys.filter((k) => last.v[k] !== undefined).map((k) => ({ k, y: y(last.v[k] as number) }));
    if (labels.length === 2 && Math.abs(labels[0].y - labels[1].y) < 13) {
      const mid = (labels[0].y + labels[1].y) / 2;
      const upper = labels[0].y <= labels[1].y ? 0 : 1;
      labels[upper].y = mid - 7;
      labels[1 - upper].y = mid + 7;
    }
    return labels;
  })();

  const hovered = hover !== null ? points[hover] : null;

  return (
    <Box ref={ ref } sx={ { position: 'relative', minWidth: 0 } }>
      <Typography sx={ { fontSize: 13, fontWeight: 600 } }>{ series.title }</Typography>
      <Typography sx={ { fontSize: 12, color: COLORS.textTertiary, mb: 0.5 } }>{ series.subtitle }</Typography>
      <Box sx={ { display: 'flex', gap: 1.75, flexWrap: 'wrap', fontSize: 12, color: COLORS.textSecondary, mb: 0.25 } }>
        { series.sided && keys.map((k) => (
          <Box key={ k } component="span" sx={ { display: 'inline-flex', alignItems: 'center', gap: 0.75 } }>
            <Box component="span" sx={ { width: 14, height: 2, borderRadius: 1, bgcolor: SIDE_COLORS[k] } }/>{ sideName(k) }
          </Box>
        )) }
        { Object.keys(series.bands).length > 0 && (
          <Box component="span" sx={ { display: 'inline-flex', alignItems: 'center', gap: 0.75 } }>
            <Box component="span" sx={ BAND_KEY_SX }/>Normal
          </Box>
        ) }
      </Box>

      { points.length === 0 ? (
        <Typography sx={ { fontSize: 12, color: COLORS.textTertiary, py: 3, textAlign: 'center' } }>No data in this range yet</Typography>
      ) : (
        <svg width={ width } height={ HEIGHT } role="img" aria-label={ series.title } style={ { display: 'block', overflow: 'visible' } }>
          { keys.map((k) => {
            const band = series.bands[k];
            if (!band) return null;
            const top = y(convert(band.high, unit, celsius));
            const bottom = y(convert(band.low, unit, celsius));
            return (
              <rect
                key={ `band-${k}` }
                x={ M.left }
                width={ plotW }
                y={ top }
                height={ Math.max(0, bottom - top) }
                rx={ 2 }
                fill={ BAND_FILL }
              />
            );
          }) }
          { ticks.map((t) => (
            <g key={ t }>
              <line x1={ M.left } x2={ width - M.right } y1={ y(t) } y2={ y(t) } stroke={ COLORS.border } strokeWidth={ 1 }/>
              <text
                x={ M.left - 6 }
                y={ y(t) + 4 }
                textAnchor="end"
                fontSize={ 10.5 }
                fill={ COLORS.textTertiary }
                style={ { fontVariantNumeric: 'tabular-nums' } }
              >
                { tickLabel(t) }
              </text>
            </g>
          )) }
          { [start, (start + end) / 2, end].map((t, i) => (
            <text
              key={ t }
              x={ x(t) }
              y={ HEIGHT - 5 }
              fontSize={ 10.5 }
              fill={ COLORS.textTertiary }
              textAnchor={ (['start', 'middle', 'end'] as const)[i] }
            >
              { moment(t).format('D MMM') }
            </text>
          )) }
          { keys.map((k) => {
            const pts = points.filter((p) => p.v[k] !== undefined);
            const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v[k] as number).toFixed(1)}`).join('');
            return (
              <g key={ `line-${k}` }>
                <path d={ d } fill="none" stroke={ SIDE_COLORS[k] } strokeWidth={ 2 } strokeLinejoin="round" strokeLinecap="round"/>
                { pts.length <= 20 && pts.map((p) => (
                  <circle
                    key={ p.t }
                    cx={ x(p.t) }
                    cy={ y(p.v[k] as number) }
                    r={ 3 }
                    fill={ SIDE_COLORS[k] }
                    stroke={ COLORS.surface }
                    strokeWidth={ 1.5 }
                  />
                )) }
              </g>
            );
          }) }
          { last && keys.filter((k) => last.v[k] !== undefined).map((k) => (
            <circle
              key={ `end-${k}` }
              cx={ x(last.t) }
              cy={ y(last.v[k] as number) }
              r={ 4 }
              fill={ SIDE_COLORS[k] }
              stroke={ COLORS.surface }
              strokeWidth={ 2 }
            />
          )) }
          { endLabels.map(({ k, y: ly }) => (
            <text key={ `label-${k}` } x={ width - M.right + 8 } y={ ly + 4 } fontSize={ 11 } fill={ COLORS.textSecondary }>
              { series.sided ? sideName(k) : formatValue(last!.v[k], unit, false, true) }
            </text>
          )) }
          { hovered && (
            <line
              x1={ x(hovered.t) }
              x2={ x(hovered.t) }
              y1={ M.top }
              y2={ HEIGHT - M.bottom }
              stroke={ COLORS.textTertiary }
              strokeWidth={ 1 }
            />
          ) }
          <rect
            x={ M.left - 8 }
            y={ 0 }
            width={ plotW + 16 }
            height={ HEIGHT }
            fill="transparent"
            onPointerMove={ onMove }
            onPointerDown={ onMove }
            onPointerLeave={ () => setHover(null) }
          />
        </svg>
      ) }

      { hovered && (
        <Box
          sx={ {
            position: 'absolute', pointerEvents: 'none', top: 52, zIndex: 2,
            left: Math.min(width - 130, Math.max(0, x(hovered.t) + 10)),
            bgcolor: '#0F121A', border: `1px solid ${COLORS.border}`, borderRadius: '8px', px: 1.1, py: 0.75,
            fontSize: 12, whiteSpace: 'nowrap', boxShadow: '0 6px 20px rgba(0,0,0,.4)',
          } }
        >
          <Box sx={ { color: COLORS.textTertiary, mb: 0.25 } }>{ moment(hovered.date).format('ddd D MMM') }</Box>
          { keys.map((k) => (
            <Box key={ k } sx={ { display: 'flex', alignItems: 'center', gap: 0.75, fontVariantNumeric: 'tabular-nums' } }>
              <Box component="span" sx={ { width: 10, height: 3, borderRadius: 2, bgcolor: SIDE_COLORS[k] } }/>
              { series.sided ? `${sideName(k)} ` : '' }{ show(hovered.v[k]) }
            </Box>
          )) }
        </Box>
      ) }

      { points.length > 0 && (
        <Box
          component="button"
          onClick={ () => setShowTable(!showTable) }
          sx={ { font: 'inherit', fontSize: 12, color: COLORS.cool, background: 'none', border: 0, p: 0, mt: 0.5, cursor: 'pointer' } }
        >
          { showTable ? 'Hide table' : 'Show as table' }
        </Box>
      ) }
      { showTable && (
        <Box component="table" sx={ TABLE_SX }>
          <thead>
            <tr style={ { color: COLORS.textTertiary } }>
              <th>Date</th>{ keys.map((k) => <th key={ k }>{ series.sided ? sideName(k) : 'Value' }</th>) }
            </tr>
          </thead>
          <tbody>
            { [...points].reverse().map((p) => (
              <tr key={ p.date }>
                <td>{ moment(p.date).format('D MMM') }</td>
                { keys.map((k) => <td key={ k }>{ show(p.v[k]) }</td>) }
              </tr>
            )) }
          </tbody>
        </Box>
      ) }
    </Box>
  );
}
