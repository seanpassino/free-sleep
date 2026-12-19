// Wear of the Pod's eMMC flash (its only storage), from the kernel's JEDEC registers. Idea from upstream
// c6235c0 (2026-12-18). life_time: two codes (type A and B cells), 0x01-0x0a = 0-10% ... 90-100% of the
// rated life used, 0x0b = past it, 0x00 = not reported. pre_eol_info: spare blocks, 0x01 normal, 0x02 80%
// used, 0x03 90% used. This Pod read life 0x01 0x00, pre-EOL 0x01 on 2026-12-18.
import fs from 'fs';

const DEVICE = '/sys/block/mmcblk0/device/';
// Warn from 80-90% of the rated life: months of warning on a chip that took ~10 months to reach 0-10%
const LIFE_WARN_CODE = 0x09;

export type EmmcWear = { life: number | null; preEol: number | null };

const codes = (text: string) => text.trim().split(/\s+/).filter(v => /^0x[0-9a-f]{1,2}$/i.test(v)).map(v => parseInt(v, 16));

// The worse of the two life codes, and the pre-EOL code; null when not reported
export const parseEmmc = (lifeTime: string, preEolInfo: string): EmmcWear => {
  const life = codes(lifeTime).filter(c => c >= 0x01 && c <= 0x0b);
  const [preEol] = codes(preEolInfo);
  return { life: life.length ? Math.max(...life) : null, preEol: preEol >= 0x01 && preEol <= 0x03 ? preEol : null };
};

export const readEmmc = (): EmmcWear => {
  try {
    return parseEmmc(fs.readFileSync(`${DEVICE}life_time`, 'utf8'), fs.readFileSync(`${DEVICE}pre_eol_info`, 'utf8'));
  } catch {
    return { life: null, preEol: null };
  }
};

export const emmcLifeText = (life: number | null) => {
  if (life === null) return '—';
  return life === 0x0b ? 'past its rated life' : `${(life - 1) * 10}–${life * 10}% used`;
};

const SPARE_TEXT: Record<number, string> = { 1: 'spare blocks normal', 2: 'spare blocks 80% used', 3: 'spare blocks 90% used' };

export const emmcSpareText = (preEol: number | null) => SPARE_TEXT[preEol ?? 0] ?? 'spare blocks not reported';

export const emmcIssues = ({ life, preEol }: EmmcWear): string[] => [
  ...(life !== null && life >= LIFE_WARN_CODE
    ? [life === 0x0b ? 'Storage chip is past its rated life' : `Storage chip has used ${(life - 1) * 10}–${life * 10}% of its rated life`] : []),
  ...(preEol !== null && preEol >= 2 ? [`Storage chip: ${emmcSpareText(preEol)}`] : []),
];
