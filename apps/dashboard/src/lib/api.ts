import { YcsClient } from '@ycs/client';

export const API_URL = process.env.NEXT_PUBLIC_YCS_API_URL ?? 'http://127.0.0.1:4317/v1';
export const api = new YcsClient({ baseUrl: API_URL });
