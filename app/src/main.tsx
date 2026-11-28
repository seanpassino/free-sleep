// Bundled font (the Pod blocks internet, and it avoids a render-blocking Google Fonts request)
/* eslint-disable no-restricted-imports */
import '@fontsource/inter/latin-300.css';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
/* eslint-enable no-restricted-imports */

import { BrowserRouter, Navigate, Routes, Route } from 'react-router-dom';
import { createRoot } from 'react-dom/client';
import { CssBaseline } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { theme } from './theme.ts';

import ControlTempPage from './pages/ControlTempPage/ControlTempPage';
import SettingsPage from './pages/SettingsPage/SettingsPage';
import Layout from './components/Layout';
import { AppStoreProvider } from '@state/appStore.tsx';
import SchedulePage from './pages/SchedulePage/SchedulePage.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import { GlobalStyles } from '@mui/material';
import SleepPage from './pages/DataPage/SleepPage/SleepPage.tsx';
import TelemetryPage from './pages/TelemetryPage/TelemetryPage.tsx';
import DataPage from './pages/DataPage/DataPage.tsx';
import VitalsPage from './pages/DataPage/VitalsPage/VitalsPage.tsx';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterMoment } from '@mui/x-date-pickers/AdapterMoment';
import LogsPage from './pages/DataPage/LogsPage/LogsPage.tsx';
import HealthPage from './pages/DataPage/HealthPage/HealthPage.tsx';
import StatusPage from './pages/DataPage/StatusPage/StatusPage.tsx';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 3,
    },
  },
});

const App = () => {
  return (

    <QueryClientProvider client={ queryClient }>
      <ThemeProvider theme={ theme }>
        <LocalizationProvider dateAdapter={ AdapterMoment }>

          <AppStoreProvider>
            <CssBaseline/>
            <GlobalStyles
              styles={ {
                ':root': {
                  '--safe-bottom': 'env(safe-area-inset-bottom, 0px)',
                },
                'html, body': {
                  overscrollBehavior: 'none', // Prevent rubber-banding
                  // Stops double-tap zoom on the +/- buttons while still allowing pinch zoom
                  touchAction: 'manipulation',
                },
              } }
            />
            <BrowserRouter basename="/">
              <Routes>
                <Route path="/" element={ <Layout/> }>
                  <Route index element={ <ControlTempPage/> }/>
                  <Route path="temperature" element={ <ControlTempPage/> }/>
                  <Route path="left" element={ <ControlTempPage/> }/>
                  <Route path="right" element={ <ControlTempPage/> }/>
                  <Route path="telemetry" element={ <TelemetryPage/> }/>

                  <Route path="data" element={ <DataPage /> }>
                    <Route path="sleep" element={ <SleepPage/> }/>
                    <Route path="health" element={ <HealthPage/> }/>
                    <Route path="logs" element={ <LogsPage/> }/>
                    <Route path="status" element={ <StatusPage /> }/>
                    <Route path="vitals" element={ <VitalsPage/> }/>
                    { /* Old address, in case it's bookmarked */ }
                    <Route path="telemetry" element={ <Navigate to="/telemetry" replace/> }/>
                  </Route>
                  { /* Old address, in case it's bookmarked */ }
                  <Route path="status" element={ <Navigate to="/data/status" replace/> }/>

                  <Route path="settings" element={ <SettingsPage/> }/>
                  <Route path="schedules" element={ <SchedulePage/> }/>
                </Route>
              </Routes>
            </BrowserRouter>
          </AppStoreProvider>
        </LocalizationProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
};


async function enableMocking() {
  if (import.meta.env.VITE_ENV !== 'demo') {
    return;
  }
  // eslint-disable-next-line no-console
  console.info('Enabling MSW worker!');

  const { worker } = await import('./mocks/browser');

  // `worker.start()` returns a Promise that resolves
  // once the Service Worker is up and ready to intercept requests.
  return worker.start();
}

enableMocking().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary componentName='App'>
        <App />
      </ErrorBoundary>
    </StrictMode>
  );
});
