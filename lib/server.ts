import type { Address, Locals, SocketData } from './event.ts';
import type { Deferer, Handler } from './router.ts';

import { ServerBodyError, ServerRequest } from './event.ts';
import { ServerRouter } from './router.ts';

export type ServerRules = {
  max_body_bytes?: number;
  body_timeout_ms?: number;
  max_url_length?: number;
  handler_timeout_ms?: number;
  idle_timeout_s?: number;
  methods?: string[];
  trust_proxy?: boolean;
  websocket?: {
    max_payload_bytes?: number;
    idle_timeout_s?: number;
    send_pings?: boolean;
  };
};

type ServerOptions<L extends Locals = Locals> = {
  port?: number;
  hostname?: string;
  tls?: { key: string; cert: string };
  signal?: AbortSignal;
  rules?: ServerRules;
  on_error?: (error: unknown, request: ServerRequest<L>) => void;
};

type PublishData = Parameters<Bun.Server<unknown>['publish']>[1];

const fail = (status: number, error: string): Response =>
  Response.json({ ok: false, error }, { status });

const log_error = (
  error: unknown,
  request: { method: string; href: string },
): void =>
  console.error(`${request.method} ${request.href}:`, error);

const guarded = async (event: string, run: () => unknown): Promise<void> => {
  try {
    await run();
  } catch (error) {
    console.error(`websocket ${event}:`, error);
  }
};

export class Server<L extends Locals = Locals> extends ServerRouter<L> {
  #served?: Bun.Server<SocketData<L>>;

  constructor() {
    super();
  }

  listen = (options: ServerOptions<L>): Address => {
    const { port, hostname, tls, signal, rules = {}, on_error = log_error } =
      options;
    const {
      max_body_bytes = 1 << 20,
      body_timeout_ms = 10_000,
      max_url_length = 8 << 10,
      handler_timeout_ms = 0,
      idle_timeout_s = 0,
      trust_proxy = false,
      websocket = {},
    } = rules;
    const methods = rules.methods &&
      new Set(rules.methods.map((method) => method.toUpperCase()));

    const served = Bun.serve<SocketData<L>, never>({
      port,
      hostname,
      tls,
      idleTimeout: idle_timeout_s,

      websocket: {
        maxPayloadLength: websocket.max_payload_bytes ?? 1 << 20,
        idleTimeout: websocket.idle_timeout_s ?? 120,
        sendPings: websocket.send_pings ?? true,
        open: (ws) => guarded('open', () => ws.data.handlers.open?.(ws)),
        message: (ws, message) =>
          guarded('message', () => ws.data.handlers.message?.(ws, message)),
        close: (ws, code, reason) =>
          guarded('close', () => ws.data.handlers.close?.(ws, code, reason)),
        drain: (ws) => guarded('drain', () => ws.data.handlers.drain?.(ws)),
      },

      fetch: async (raw, server) => {
        if (raw.url.length > max_url_length) return fail(414, 'url_too_long');
        if (methods && !methods.has(raw.method)) {
          return fail(405, 'method_not_allowed');
        }

        const ip = server.requestIP(raw);
        const forwarded = trust_proxy &&
          raw.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
        const addr = {
          hostname: forwarded || ip?.address || '',
          port: ip?.port ?? 0,
        };

        const { promise: response, resolve: respond } = Promise.withResolvers<
          Response | undefined
        >();

        const upgrade = (data: SocketData<L>, headers?: HeadersInit) => {
          const upgraded = server.upgrade(raw, { data, headers });
          if (upgraded) respond(undefined);
          return upgraded;
        };

        const request = new ServerRequest<L>(
          raw,
          addr,
          respond,
          { max_body_bytes, body_timeout_ms },
          upgrade,
        );

        const timer = handler_timeout_ms > 0
          ? setTimeout(
            () => request.respond(fail(503, 'handler_timeout')),
            handler_timeout_ms,
          )
          : undefined;

        this.#run(request, on_error).finally(() => clearTimeout(timer));

        return await response;
      },
    });

    this.#served = served;
    signal?.addEventListener('abort', this.close);

    return { hostname: served.hostname ?? '', port: served.port ?? 0 };
  };

  publish = (topic: string, data: PublishData): number =>
    this.#served?.publish(topic, data) ?? 0;

  close = (): void => {
    this.#served?.stop(true);
  };

  use = (...handlers: Handler<L>[]): void => {
    const wrapped = handlers.map((handler) =>
      async (request: ServerRequest<L>, defer: Deferer) => {
        request.params = new Map();
        request.route = null;

        await handler(request, defer);
        return true;
      }
    );

    this.handlers.push(...wrapped);
  };

  #run = async (
    request: ServerRequest<L>,
    on_error: NonNullable<ServerOptions<L>['on_error']>,
  ): Promise<void> => {
    const handlers = [...this.handlers];

    const defer = async (): Promise<void> => {
      const handler = handlers.shift();
      if (!handler || request.responded) return;
      if (!await handler(request, defer)) await defer();
    };

    try {
      while (handlers.length && !request.responded) await defer();
    } catch (error) {
      if (error instanceof ServerBodyError) {
        request.respond(fail(error.status, error.message));
      } else {
        on_error(error, request);
        request.respond(fail(500, 'internal_error'));
      }
    }

    request.respond(request.response);
  };
}
