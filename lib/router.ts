import type { Locals, ServerRequest } from './event.ts';

export type Deferer = () => Promise<void>;

export type Handler<L extends Locals = Locals> = (
  request: ServerRequest<L>,
  defer: Deferer,
) => unknown;

const with_slash = (path: string): string =>
  path.startsWith('/') ? path : `/${path}`;

export class ServerRouter<L extends Locals = Locals> {
  protected handlers: Handler<L>[];
  readonly base: string;

  constructor(base = '', handlers: Handler<L>[] = []) {
    this.handlers = handlers;
    this.base = base && with_slash(base);
  }

  handle = (method: string, route: string, ...handlers: Handler<L>[]): void => {
    const path = `${this.base}${route === '' && this.base ? '' : with_slash(route)}`;
    const pattern = new URLPattern({ pathname: path });

    const wrapped = handlers.map((handler) =>
      async (request: ServerRequest<L>, defer: Deferer) => {
        if (method !== 'ANY' && method !== request.method) return false;

        const groups = pattern.exec(request.href)?.pathname.groups;
        if (!groups) return false;

        request.params = new Map(Object.entries(groups));
        request.route = path;

        await handler(request, defer);
        return true;
      }
    );

    this.handlers.push(...wrapped);
  };

  get = this.handle.bind(this, 'GET');
  post = this.handle.bind(this, 'POST');
  put = this.handle.bind(this, 'PUT');
  patch = this.handle.bind(this, 'PATCH');
  delete = this.handle.bind(this, 'DELETE');

  [Symbol.iterator] = () => this.handlers[Symbol.iterator]();
}
