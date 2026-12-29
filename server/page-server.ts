/**
 * Serves the sidebar page of `ui/` to a browser on this machine. Claude Code opens it in its Browser
 * pane, so that both hosts run the same page. Only Claude Code's server starts this.
 *
 * The page can start agents and merge pull requests, so each request for data needs the token, which
 * reaches the page in the URL fragment and is never sent in a URL. The Host and Origin checks
 * keep other websites out.
 */
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const MAX_BODY = 4 * 1024 * 1024;
/** The sidebar mod collects messages every 3 seconds while its session is alive. */
const PICKUP_MS = 12_000;

export interface PageMessage {
  id: string;
  text: string;
  /** `user` when the person pressed something to send exactly this, else `sidebar`. */
  from: 'user' | 'sidebar';
}

export interface PageBackend {
  html(): string;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  readFile(file: string, workspaceRoot?: string): Promise<string>;
}

const HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; " +
    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Not JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new HttpError(400, 'Not an object');
  return body as Record<string, unknown>;
}

export class PageServer {
  private readonly token = randomBytes(32).toString('base64url');
  private readonly waiting = new Map<string, { message: PageMessage; pickup: NodeJS.Timeout }>();
  /** How each message ended: null once its turn started, or why it did not. */
  private readonly outcomes = new Map<string, string | null>();
  private started: Promise<string> | null = null;

  constructor(private readonly backend: PageBackend) {}

  /** The address of the page. The first call starts the server, which ends with this process. */
  open(): Promise<string> {
    this.started ??= new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => void this.handle(req, res));
      // The process must still end when Claude Code closes its input.
      server.on('connection', (socket) => socket.unref());
      server.once('error', (err) => {
        this.started = null;
        reject(err);
      });
      server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
      server.unref();
    });
    return this.started.then((origin) => `${origin}/#${this.token}`);
  }

  /** Hands over what the page wants said in the conversation. `settleMessage` tells how that went. */
  takeMessages(): PageMessage[] {
    const taken = [...this.waiting.values()];
    this.waiting.clear();
    return taken.map(({ message, pickup }) => {
      clearTimeout(pickup);
      return message;
    });
  }

  /** The turn started, or the reason why it did not. The page then keeps what it tried to send. */
  settleMessage(id: string, refused: string | null): void {
    this.outcomes.set(id, refused);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const reply = (status: number, type: string, body: string) => {
      res.writeHead(status, { ...HEADERS, 'Content-Type': type }).end(body);
    };
    try {
      const origin = await this.started;
      // A website whose name was pointed at 127.0.0.1 sends its own name here.
      if (`http://${req.headers.host}` !== origin) throw new HttpError(403, 'Forbidden');
      if (req.method === 'GET' && req.url === '/') {
        reply(200, 'text/html; charset=utf-8', this.backend.html());
        return;
      }
      if (req.method !== 'POST') throw new HttpError(404, 'Not found');
      if (req.headers.origin !== origin || !this.authorized(req.headers.authorization)) throw new HttpError(403, 'Forbidden');
      const result = await this.run(req.url ?? '', await readBody(req));
      reply(200, 'application/json', JSON.stringify(result ?? {}));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof Error ? err.message : String(err);
      reply(status, 'application/json', JSON.stringify({ error: message }));
    }
  }

  private authorized(header: string | undefined): boolean {
    const given = Buffer.from(header ?? '');
    const wanted = Buffer.from(`Bearer ${this.token}`);
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  private async run(url: string, body: Record<string, unknown>): Promise<unknown> {
    if (url === '/tool' && typeof body.name === 'string') {
      const args = typeof body.arguments === 'object' && body.arguments !== null ? body.arguments : {};
      return this.backend.callTool(body.name, args as Record<string, unknown>);
    }
    if (url === '/file' && typeof body.path === 'string') {
      const root = typeof body.workspaceRoot === 'string' ? body.workspaceRoot : undefined;
      return { text: await this.backend.readFile(body.path, root) };
    }
    if (url === '/message' && typeof body.text === 'string') {
      return this.say(body.text, body.from === 'user' ? 'user' : 'sidebar');
    }
    if (url === '/outcomes' && Array.isArray(body.ids)) {
      const ended = body.ids.filter((id): id is string => this.outcomes.has(id));
      return { outcomes: ended.map((id) => ({ id, refused: this.outcomes.get(id) })) };
    }
    throw new HttpError(404, 'Not found');
  }

  /**
   * Answers at once. The turn can take minutes to start, and a browser opens only six connections to
   * one address, so requests that wait for it would hold up everything else on the page.
   */
  private say(text: string, from: PageMessage['from']): { id: string } {
    const id = randomUUID();
    const pickup = setTimeout(() => {
      this.waiting.delete(id);
      this.settleMessage(id, 'The conversation did not take the message');
    }, PICKUP_MS);
    pickup.unref();
    this.waiting.set(id, { message: { id, text, from }, pickup });
    return { id };
  }
}
