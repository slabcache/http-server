import type { Locals } from '../event.ts';
import type { Handler } from '../router.ts';

import { file } from './file.ts';

type StaticRules = {
  default?: {
    'access-control-allow-origin'?: string;
    'cache-control'?: string;
  };
  paths?: Record<string, string>;
};

const is_safe_path = (path: string): boolean =>
  !/[\\:\0]/.test(path) && !path.split('/').includes('..');

export const serve = <L extends Locals = Locals>(
  root: string,
  rules: StaticRules = {},
): Handler<L> => {
  const allow_origin = rules.default?.['access-control-allow-origin'];
  const cache_control = rules.default?.['cache-control'] ?? 'max-age=0';
  const paths = rules.paths ?? {};

  return async ({ href, headers: request_headers, respond, route }) => {
    const pattern = new URLPattern({ pathname: route ?? '/*' });
    const raw = pattern.exec(href)?.pathname.groups['0'];
    if (raw === undefined) return;

    let path: string;
    try {
      path = decodeURIComponent(raw);
    } catch {
      return respond({ status: 400 });
    }
    if (!is_safe_path(path)) return respond({ status: 404 });

    const response = await file(`${root}/${path}`);
    if (!response.headers) return respond(response);

    const { headers } = response;
    const etag = `"${headers.get('content-length')}-${
      headers.get('last-modified')
    }"`;

    headers.set('etag', etag);
    headers.set('cache-control', paths[`/${path}`] ?? cache_control);
    if (allow_origin) headers.set('access-control-allow-origin', allow_origin);

    if (request_headers.get('if-none-match') === etag) {
      headers.delete('content-length');
      return respond({ status: 304, headers });
    }

    respond({ ...response, headers });
  };
};
