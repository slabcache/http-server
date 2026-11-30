import type { Locals } from '../event.ts';
import type { Handler } from '../router.ts';

const encoder = new TextEncoder();
const HELLO = encoder.encode(': connected\n\n');
const RELOAD = encoder.encode('data: reload\n\n');

export const reload = <L extends Locals = Locals>(): Handler<L> => {
  const clients = new Set<ReadableStreamDefaultController>();

  return ({ method, respond }) => {
    if (method === 'POST') {
      for (const client of clients) {
        try {
          client.enqueue(RELOAD);
        } catch {
          clients.delete(client);
        }
      }

      return respond(new Response(null, { status: 204 }));
    }

    let client: ReadableStreamDefaultController | undefined;

    const body = new ReadableStream({
      start: (controller) => {
        client = controller;
        clients.add(controller);
        controller.enqueue(HELLO);
      },
      cancel: () => {
        if (client) clients.delete(client);
      },
    });

    respond({
      status: 200,
      body,
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      },
    });
  };
};
