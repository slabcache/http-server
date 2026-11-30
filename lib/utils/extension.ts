import { MIME_TYPES } from './mime-types.ts';

export const extension = (path: string): string =>
  MIME_TYPES[path.split('.').pop() ?? ''] ?? MIME_TYPES.txt;
