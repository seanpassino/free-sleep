import axios from './api';
import { useQuery } from '@tanstack/react-query';

// WARNING! - Any changes here MUST be the same between app/src/api & server/src/db/
import { HealthHistory, HealthSummary, MaintenanceItemId } from '../../../server/src/db/healthSchema.ts';
export * from '../../../server/src/db/healthSchema.ts';

export const HEALTH_QUERY_KEY = ['useHealth'];

// Status, components, maintenance and events (the server refreshes its data every 5-15 minutes)
export const useHealth = () => useQuery<HealthSummary>({
  queryKey: HEALTH_QUERY_KEY,
  queryFn: async () => (await axios.get<HealthSummary>('/health')).data,
  refetchInterval: 60_000,
});

// Just the overall status, for the badge on the Data tab; checked every few minutes
export const useHealthStatus = () => useQuery<HealthSummary, Error, HealthSummary['status']>({
  queryKey: HEALTH_QUERY_KEY,
  queryFn: async () => (await axios.get<HealthSummary>('/health')).data,
  select: (h) => h.status,
  staleTime: 5 * 60_000,
  refetchInterval: 10 * 60_000,
});

export const useHealthHistory = (days: number) => useQuery<HealthHistory>({
  queryKey: ['useHealthHistory', days],
  queryFn: async () => (await axios.get<HealthHistory>('/health/history', { params: { days } })).data,
  staleTime: 5 * 60_000,
  placeholderData: (previous) => previous,
});

export const postMaintenanceDone = (item: MaintenanceItemId, date: string, note?: string) => (
  axios.post<HealthSummary>(`/health/maintenance/${item}`, { date, ...(note ? { note } : {}) })
);

export const deleteMaintenanceEntry = (item: MaintenanceItemId, date: string) => (
  axios.delete<HealthSummary>(`/health/maintenance/${item}/${date}`)
);

export const patchMaintenance = (item: MaintenanceItemId, change: { intervalMonths?: number | null; remindDays?: number }) => (
  axios.patch<HealthSummary>(`/health/maintenance/${item}`, change)
);
