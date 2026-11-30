import { DeepPartial } from 'ts-essentials';
import { CircularProgress, FormControlLabel, Switch, Typography } from '@mui/material';

import Section from './Section.tsx';
import MinutesSlider, { formatMinutes } from './MinutesSlider.tsx';
import { ALARM_OUT_OF_BED_MINUTES, ALARM_UNTIL_UP_MAX_MINUTES, Comfort, postComfort, useComfort } from '@api/comfort.ts';
import { useSettings } from '@api/settings.ts';
import { reportError, useAppStore } from '@state/appStore.tsx';

// Explanations under each control
const helpProps = { variant: 'body2', color: 'text.secondary', sx: { mt: -0.5, mb: 1.5, ml: 1 } } as const;

// comfortDB autoPower + presence (server jobs/autoPower.ts, 8sleep/bedControl.ts)
export default function BedPresenceSection() {
  const { data: comfort, refetch, isLoading } = useComfort();
  const { data: settings } = useSettings();
  const isUpdating = useAppStore(state => state.isUpdating);
  const setIsUpdating = useAppStore(state => state.setIsUpdating);

  const update = (change: DeepPartial<Comfort>) => {
    setIsUpdating(true);
    postComfort(change)
      .then(() => refetch())
      .catch(error => {
        reportError('save the bed presence setting', error);
        void refetch();
      })
      .finally(() => setIsUpdating(false));
  };

  if (isLoading) return <CircularProgress />;
  if (!comfort?.autoPower || !comfort?.presence) return null;

  const { stayOnWhileInBed, offWhenEmpty, emptyMinutes, maxExtraMinutes } = comfort.autoPower;
  const awaySide = settings?.left.awayMode ? 'left' : settings?.right.awayMode ? 'right' : null;
  const awayName = awaySide ? (settings?.[awaySide].name || awaySide) : null;

  return (
    <Section title='Bed presence'>
      <FormControlLabel
        control={
          <Switch
            disabled={ isUpdating }
            checked={ stayOnWhileInBed }
            onChange={ (event) => update({ autoPower: { stayOnWhileInBed: event.target.checked } }) }
          />
        }
        label='Stay on while I’m in bed'
      />
      <Typography { ...helpProps }>
        At the scheduled off time, the bed stays on while you’re still in it, and turns off once you’ve been up
        for { formatMinutes(emptyMinutes) } (at most { formatMinutes(maxExtraMinutes) } past the off time).
      </Typography>

      <FormControlLabel
        control={
          <Switch
            disabled={ isUpdating }
            checked={ offWhenEmpty }
            onChange={ (event) => update({ autoPower: { offWhenEmpty: event.target.checked } }) }
          />
        }
        label='Turn off after I get up'
      />
      <Typography { ...helpProps }>
        Outside the scheduled sleep hours (the bed turned on by hand, a nap), the bed turns off once you’ve been out
        of it for { formatMinutes(emptyMinutes) }. Getting up during the night never turns it off, and a bed warmed
        before you get in stays on.
      </Typography>

      <MinutesSlider
        label='Out of bed for'
        value={ emptyMinutes }
        min={ 5 }
        max={ 60 }
        step={ 5 }
        disabled={ isUpdating || (!stayOnWhileInBed && !offWhenEmpty) }
        onCommit={ (minutes) => update({ autoPower: { emptyMinutes: minutes } }) }
      />
      <MinutesSlider
        label='Stay on at most'
        value={ maxExtraMinutes }
        min={ 30 }
        max={ 480 }
        step={ 15 }
        disabled={ isUpdating || !stayOnWhileInBed }
        onCommit={ (minutes) => update({ autoPower: { maxExtraMinutes: minutes } }) }
      />
      <Typography { ...helpProps }>
        How long past the scheduled off time the bed may stay on, even if it still senses someone (a pet, a pile of
        bedding).
      </Typography>

      <FormControlLabel
        control={
          <Switch
            disabled={ isUpdating }
            checked={ comfort.presence.followToAwaySide }
            onChange={ (event) => update({ presence: { followToAwaySide: event.target.checked } }) }
          />
        }
        label='Follow me onto the away side'
      />
      <Typography { ...helpProps }>
        { awayName
          ? `The ${awayName} side is in away mode and its water follows yours. `
          : 'Applies while one side is in away mode, since its water follows the other side’s. ' }
        Rolling over onto it still counts as being in bed, and the bed temperature is read where you’re lying,
        so the bed doesn’t warm up as if it were empty.
      </Typography>

      <FormControlLabel
        control={
          <Switch
            disabled={ isUpdating }
            checked={ comfort.alarm?.untilOutOfBed === true }
            onChange={ (event) => update({ alarm: { untilOutOfBed: event.target.checked } }) }
          />
        }
        label='Alarm runs until I’m out of bed'
      />
      <Typography { ...helpProps }>
        While the alarm vibrates, the buttons and Dismiss don’t stop it. It stops once you’ve been out of bed for
        { ' ' }{ ALARM_OUT_OF_BED_MINUTES } min, or by itself after { ALARM_UNTIL_UP_MAX_MINUTES } min.
      </Typography>
    </Section>
  );
}
