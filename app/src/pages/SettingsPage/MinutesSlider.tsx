import { useEffect, useState } from 'react';
import { Box, Slider, Typography } from '@mui/material';

export const formatMinutes = (minutes: number) => {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
};

type MinutesSliderProps = {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onCommit: (minutes: number) => void;
};

// A minutes setting: shows the value while dragging, saves once on release
export default function MinutesSlider({ label, value, min, max, step, disabled, onCommit }: MinutesSliderProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  return (
    <Box sx={ { px: 1, mb: 1 } }>
      <Box display='flex' justifyContent='space-between'>
        <Typography>{ label }</Typography>
        <Typography color='text.secondary'>{ formatMinutes(draft) }</Typography>
      </Box>
      <Slider
        value={ draft }
        min={ min }
        max={ max }
        step={ step }
        disabled={ disabled }
        onChange={ (_, newValue) => setDraft(newValue as number) }
        onChangeCommitted={ (_, newValue) => {
          if (newValue !== value) onCommit(newValue as number);
        } }
        aria-label={ label }
      />
    </Box>
  );
}
