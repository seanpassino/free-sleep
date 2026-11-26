import axios from './api';
import { useQuery } from '@tanstack/react-query';
import { DeepPartial } from 'ts-essentials';

// WARNING! - Any changes here MUST be the same between app/src/api & server/src/db/
import { Comfort } from '../../../server/src/db/comfortSchema.ts';
export * from '../../../server/src/db/comfortSchema.ts';

export const useComfort = () => useQuery<Comfort>({
  queryKey: ['useComfort'],
  queryFn: async () => {
    const response = await axios.get<Comfort>('/comfort');
    return response.data;
  },
});

export const postComfort = (comfort: DeepPartial<Comfort>) => axios.post<Comfort>('/comfort', comfort);
