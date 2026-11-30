import type { ServerResponse } from '../event.ts';

import { stat } from 'node:fs/promises';

import { extension } from './extension.ts';

type FileResponse = Omit<ServerResponse, 'headers'> & { headers?: Headers };

export const file = async (path: string): Promise<FileResponse> => {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return { status: 404 };

  return {
    status: 200,
    body: Bun.file(path),
    headers: new Headers({
      'content-type': extension(path),
      'content-length': String(info.size),
      'last-modified': info.mtime.toUTCString(),
    }),
  };
};
