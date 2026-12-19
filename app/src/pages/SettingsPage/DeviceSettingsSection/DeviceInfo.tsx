import { Box, Chip, Typography } from '@mui/material';
import { useDeviceStatus } from '@api/deviceStatus.ts';
import { Version } from '@api/deviceStatusSchema';
import VersionStatus from '@components/VersionStatus.tsx';
import WifiStrength from './WifiStrength.tsx';
import RebootButton from './RebootButton.tsx';
import serverInfo from '../../../../../server/src/serverInfo.json';


export default function DeviceInfo() {
  const { data: deviceStatus, isLoading } = useDeviceStatus();
  if (isLoading || !deviceStatus) return null;
  const hideCover = deviceStatus.coverVersion === Version.NotFound;
  const hideHub = deviceStatus.hubVersion === Version.NotFound;

  return (
    <>
      <Box sx={ { display: 'flex', gap: 1, mb: 1 } }>
        <Typography variant='body2'>Device</Typography>
        {
          !hideCover && <Chip label={ `${deviceStatus.coverVersion} Cover` } size='small'/>
        }
        {
          !hideHub && <Chip label={ `${deviceStatus.hubVersion} Hub` } size='small'/>
        }
      </Box>
      <Box sx={ { display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: 1 } }>
        <Typography variant='body2'>Build</Typography>
        <Chip
          label={ serverInfo.repo }
          size='small'
          component='a'
          href={ `https://github.com/${serverInfo.repo}/tree/${deviceStatus?.freeSleep?.branch}` }
          target='_blank'
          rel='noopener'
          clickable
        />
        <Chip label={ deviceStatus?.freeSleep?.branch } size='small'/>
        <Chip label={ `v${deviceStatus?.freeSleep?.version}` } size='small'/>
      </Box>
      <Box sx={ { display: 'flex', gap: 1, mt: 1 } }>
        <RebootButton />
        <WifiStrength />
      </Box>
      <VersionStatus />
    </>
  );
}
