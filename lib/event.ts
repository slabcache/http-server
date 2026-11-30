import type { ServerWebSocket } from 'bun';

export type Locals = Record<string | number | symbol, unknown>;

export type Address = { hostname: string; port: number };

export type BodyLimits = { max_body_bytes: number; body_timeout_ms: number };

type ResponseBody =
  | null
  | string
  | BufferSource
  | FormData
  | Blob
  | ReadableStream<Uint8Array>;

export type ServerResponse = {
  body?: ResponseBody;
  headers?: Headers | Record<string, string>;
  status?: number;
};

export type SocketData<L extends Locals = Locals> = {
  handlers: SocketHandlers<L>;
  locals: Partial<L>;
  params: Map<string, string | undefined>;
  addr: Address;
};

export type Socket<L extends Locals = Locals> = ServerWebSocket<SocketData<L>>;

export type SocketHandlers<L extends Locals = Locals> = {
  open?: (ws: Socket<L>) => unknown;
  message?: (ws: Socket<L>, message: string | Buffer) => unknown;
  close?: (ws: Socket<L>, code: number, reason: string) => unknown;
  drain?: (ws: Socket<L>) => unknown;
};

export type Upgrader<L extends Locals = Locals> = (
  data: SocketData<L>,
  headers?: HeadersInit,
) => boolean;

export class ServerBodyError extends Error {
  constructor(readonly status: 400 | 408 | 413, message: string) {
    super(message);
  }
}

const decode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const parse_cookies = (header: string | null): Map<string, string> => {
  const cookies = new Map<string, string>();

  for (const crumb of header?.split(';') ?? []) {
    const at = crumb.indexOf('=');
    const key = (at < 0 ? crumb : crumb.slice(0, at)).trim();
    const value = at < 0 ? '' : crumb.slice(at + 1).trim();

    if (key) cookies.set(decode(key), decode(value));
  }

  return cookies;
};

export class ServerRequest<L extends Locals> {
  #request: Request;
  #respond: (response: Response) => void;
  #upgrade?: Upgrader<L>;
  #limits: BodyLimits;

  readonly addr: Address;
  readonly href: string;
  readonly method: string;
  readonly referrer: string;
  readonly headers: Headers;
  readonly query: URLSearchParams;
  readonly cookie: Map<string, string>;
  readonly body: ReadableStream<Uint8Array> | null;

  response: Required<Omit<ServerResponse, 'headers'>> & { headers: Headers } =
    { status: 404, headers: new Headers(), body: null };
  responded = false;
  locals: Partial<L> = {};
  params: Map<string, string | undefined> = new Map();
  route: string | null = null;

  constructor(
    request: Request,
    addr: Address,
    respond: (response: Response) => void,
    limits: BodyLimits = { max_body_bytes: 1 << 20, body_timeout_ms: 10_000 },
    upgrade?: Upgrader<L>,
  ) {
    this.#request = request;
    this.#respond = respond;
    this.#upgrade = upgrade;
    this.#limits = limits;

    this.addr = addr;
    this.href = request.url;
    this.method = request.method;
    this.referrer = request.referrer;
    this.headers = request.headers;
    this.query = new URL(request.url).searchParams;
    this.cookie = parse_cookies(request.headers.get('cookie'));
    this.body = request.body;
  }

  get consumed(): boolean {
    return this.#request.bodyUsed;
  }

  json = async <T = unknown>(max_bytes?: number): Promise<T> => {
    const text = await this.text(max_bytes);

    try {
      return JSON.parse(text);
    } catch {
      throw new ServerBodyError(400, 'invalid_json');
    }
  };

  text = async (max_bytes?: number): Promise<string> =>
    new TextDecoder().decode(await this.#read(max_bytes));

  buffer = async (max_bytes?: number): Promise<ArrayBuffer> =>
    (await this.#read(max_bytes)).buffer as ArrayBuffer;

  form = async (max_bytes?: number): Promise<FormData> =>
    await this.#as_response(await this.#read(max_bytes)).formData();

  blob = async (max_bytes?: number): Promise<Blob> =>
    await this.#as_response(await this.#read(max_bytes)).blob();

  respond = (response?: ServerResponse | Response): void => {
    if (this.responded) return;
    this.responded = true;

    if (response instanceof Response) return this.#respond(response);

    const {
      status = this.response.status,
      headers = this.response.headers,
      body = this.response.body,
    } = response ?? {};

    this.#respond(new Response(body, { status, headers }));
  };

  redirect = (url: string): void =>
    this.respond(
      new Response(null, { status: 302, headers: { location: url } }),
    );

  upgrade = (handlers: SocketHandlers<L>, headers?: HeadersInit): boolean => {
    if (this.responded || !this.#upgrade) return false;

    const { locals, params, addr } = this;
    const upgraded = this.#upgrade({ handlers, locals, params, addr }, headers);
    if (upgraded) this.responded = true;

    return upgraded;
  };

  #read = async (
    max_bytes = this.#limits.max_body_bytes,
  ): Promise<Uint8Array> => {
    const too_large = () => new ServerBodyError(413, 'body_too_large');
    const too_slow = () => new ServerBodyError(408, 'body_too_slow');

    if (Number(this.headers.get('content-length')) > max_bytes) {
      throw too_large();
    }
    if (!this.#request.body) return new Uint8Array();

    const reader = this.#request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let timed_out = false;

    const timer = setTimeout(() => {
      timed_out = true;
      reader.cancel();
    }, this.#limits.body_timeout_ms);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        size += value.length;
        if (size > max_bytes) {
          await reader.cancel();
          throw too_large();
        }
        chunks.push(value);
      }
      if (timed_out) throw too_slow();
    } catch (error) {
      throw error instanceof ServerBodyError ? error : too_slow();
    } finally {
      clearTimeout(timer);
    }

    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.length;
    }

    return body;
  };

  #as_response = (body: Uint8Array): Response =>
    new Response(body as BufferSource, { headers: this.headers });
}
