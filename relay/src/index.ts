// VirtuIA relay: a Worker plus one Durable Object per student id (contract: shared/relay.ts).
// The Durable Object forwards to the most recently connected device. It persists only sha256(secret)
// and the retirement flag, and logs no bodies or paths.

import { DurableObject } from "cloudflare:workers";
// The extension's 128 px icon, bundled as bytes (wrangler.toml rule "Data" for *.png).
import ICON from "../../extension/icons/icon128.png";
import {
  MAX_INFLIGHT,
  NOT_CONNECTED_BODY,
  PING,
  PONG,
  RATE_LIMIT_BODY,
  RELAY_PROTOCOL,
  RETIRED_BODY,
  TIMEOUT_BODY,
  TOO_MANY_INFLIGHT_BODY,
  type RelayRejected,
  type RelayRequest,
  type RelayResponse,
  type RelayWelcome,
} from "../../shared/relay.ts";
import {
  HELLO_TIMEOUT_MS,
  agentHttpResponse,
  bytesToBase64,
  contentLengthTooLarge,
  decodeResponseBody,
  isStale,
  parseHello,
  parseResponse,
  rateAllow,
  readCapped,
  requestHeaders,
  requestTimeout,
  route,
  sha256Hex,
  timingSafeEqual,
  type RateWindow,
} from "./logic.ts";

export interface Env {
  AGENTS: DurableObjectNamespace<AgentRoom>;
  /** Test-only (wrangler dev --var): lowers REQUEST_TIMEOUT_MS to force a 504. Never raises it. */
  TEST_REQUEST_TIMEOUT_MS?: string;
}

const HOME_PAGE =
  '<!doctype html><html lang="es"><head><meta charset="utf-8"><title>VirtuIA</title>' +
  '<link rel="icon" type="image/png" sizes="128x128" href="/icon.png"></head><body>' +
  '<p>VirtuIA: conecta tu Campus Virtual con tu IA. ' +
  '<a href="https://iyangarcia.github.io/virtu-ia/">Guía de instalación</a></p></body></html>';

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

const json = (status: number, body: string) =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const r = route(request.method, url.pathname, url.search);
    switch (r.kind) {
      case "health":
        // A tiny page whose <link rel="icon"> lets favicon services (and AI sites) find the connector icon.
        return new Response(HOME_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      case "icon":
        return new Response(ICON, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } });
      case "agent":
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return text(426, "Expected WebSocket");
        return env.AGENTS.get(env.AGENTS.idFromName(r.id)).fetch(request);
      case "mcp":
        return env.AGENTS.get(env.AGENTS.idFromName(r.id)).fetch(request);
      default:
        return text(404, "Not found");
    }
  },
} satisfies ExportedHandler<Env>;

interface Attachment {
  /** Stable socket id: WebSocket objects may be new wrappers after hibernation, so compare these. */
  sid: string;
  authed: boolean;
  device?: string;
  /** ms epoch when the socket was accepted (unauthed) or authenticated (authed). */
  at: number;
}

interface Pending {
  sid: string;
  resolve: (r: Response) => void;
  timer: ReturnType<typeof setTimeout>;
}

const HASH_KEY = "secretHash";
const MAX_DEVICES = 3;

const retiredLink = () =>
  new Response(RETIRED_BODY, { status: 410, headers: { "content-type": "application/json" } });

const notConnected = () =>
  new Response(NOT_CONNECTED_BODY, { status: 503, headers: { "content-type": "application/json" } });

export class AgentRoom extends DurableObject<Env> {
  private retired = false;
  private pending = new Map<string, Pending>();
  private rate: RateWindow = { start: 0, count: 0 };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.retired = (await ctx.storage.get<boolean>("retired")) === true;
    });
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const r = route(request.method, url.pathname, url.search);
    if (r.kind === "agent") return this.acceptAgent();
    if (r.kind === "mcp") return this.forward(request, r.path);
    return text(404, "Not found");
  }

  // ---- agent sockets ----

  private acceptAgent(): Response {
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ sid: crypto.randomUUID(), authed: false, at: Date.now() } satisfies Attachment);
    // Best effort: lost if the object hibernates, in which case the age check in webSocketMessage applies.
    setTimeout(() => {
      if (!this.attachment(server).authed) this.reject(server, "bad-hello");
    }, HELLO_TIMEOUT_MS);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private attachment(ws: WebSocket): Attachment {
    const a = ws.deserializeAttachment() as Attachment | null;
    return a ?? { sid: "", authed: false, at: 0 };
  }

  /** Ping timestamps survive hibernation, as do the authentication attachments. */
  private agents() {
    const agents = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const a = this.attachment(ws);
      if (!a.authed) continue;
      const lastPing = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      agents.push({ ws, device: a.device, connectedAt: a.at, lastSeen: Math.max(lastPing, a.at) });
    }
    return agents.sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /**
   * The computer that connected most recently answers, and keeps answering until it disconnects:
   * pings arrive from every computer every 20 s, so choosing by ping would switch computers (and their
   * data) between two questions of the same chat. Closes the stale sockets it finds on the way.
   */
  private answering(): WebSocket | undefined {
    const live = this.agents().filter(({ ws, lastSeen }) => !this.dead(ws, lastSeen));
    return live.sort((a, b) => b.connectedAt - a.connectedAt)[0]?.ws;
  }

  private disconnect(ws: WebSocket, reason: "replaced" | "stale" | "retired") {
    const { sid } = this.attachment(ws);
    try {
      ws.close(1000, reason);
    } catch {
      // already closed
    }
    this.failPending(sid);
  }

  private reject(ws: WebSocket, reason: RelayRejected["reason"]) {
    try {
      ws.send(JSON.stringify({ type: "rejected", reason } satisfies RelayRejected));
      ws.close(1008, reason);
    } catch {
      // already closed
    }
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const a = this.attachment(ws);
    if (a.authed) {
      if (this.retired || ws.readyState !== WebSocket.OPEN) return;
      const res = parseResponse(message);
      if (res?.type === "retire") {
        this.retired = true;
        await this.ctx.storage.put("retired", true);
        for (const other of this.ctx.getWebSockets()) this.disconnect(other, "retired");
      } else if (res) this.settle(a.sid, res);
      return;
    }
    if (this.retired) return this.reject(ws, "retired");
    if (Date.now() - a.at > HELLO_TIMEOUT_MS) return this.reject(ws, "bad-hello");
    const hello = parseHello(message);
    if (!hello.ok) return this.reject(ws, hello.reason);

    const hash = await sha256Hex(hello.hello.secret);
    if (this.retired) return this.reject(ws, "retired");
    // No other await between get and put: the input gate keeps two first hellos from racing.
    const stored = await this.ctx.storage.get<string>(HASH_KEY);
    if (stored === undefined) await this.ctx.storage.put(HASH_KEY, hash);
    else if (!timingSafeEqual(stored, hash)) return this.reject(ws, "bad-secret");

    if (ws.readyState !== WebSocket.OPEN || this.attachment(ws).authed) return;
    const { device } = hello.hello;
    let count = 1; // Reserve a slot for this hello, including on timestamp ties.
    for (const other of this.agents()) {
      if (!device || other.device === device || count >= MAX_DEVICES) this.disconnect(other.ws, "replaced");
      else count++;
    }
    ws.serializeAttachment({ sid: a.sid, authed: true, at: Date.now(), device } satisfies Attachment);
    ws.send(JSON.stringify({ type: "welcome", v: RELAY_PROTOCOL } satisfies RelayWelcome));
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // already closed
    }
    this.failPending(this.attachment(ws).sid);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.failPending(this.attachment(ws).sid);
  }

  private failPending(sid: string) {
    for (const [rid, p] of this.pending) {
      if (p.sid !== sid) continue;
      clearTimeout(p.timer);
      this.pending.delete(rid);
      p.resolve(this.retired ? retiredLink() : notConnected());
    }
  }

  private settle(sid: string, res: RelayResponse) {
    const p = this.pending.get(res.rid);
    if (!p || p.sid !== sid) return;
    clearTimeout(p.timer);
    this.pending.delete(res.rid);
    // The entry is gone from `pending` now, so every path below must resolve, or the AI's request
    // would hang (no timer left to answer it).
    const body = decodeResponseBody(res.body);
    if (!body) return p.resolve(text(502, "Response too large"));
    p.resolve(agentHttpResponse(res, body) ?? text(502, "Bad response from the extension"));
  }

  /**
   * Closes `ws` and fails its pending requests if it has gone silent (no auto-answered ping lately).
   * The extension notices too (missed pongs) and reconnects; until then the AI gets the fast 503.
   */
  private dead(ws: WebSocket, lastSeen: number): boolean {
    if (!isStale(lastSeen, Date.now())) return false;
    this.disconnect(ws, "stale");
    return true;
  }

  // ---- HTTP forwarding ----

  private async forward(request: Request, path: string): Promise<Response> {
    if (this.retired) return retiredLink();
    if (!rateAllow(this.rate, Date.now())) return json(429, RATE_LIMIT_BODY);
    if (!this.answering()) return notConnected();
    if (this.pending.size >= MAX_INFLIGHT) return json(503, TOO_MANY_INFLIGHT_BODY);
    if (contentLengthTooLarge(request.headers.get("content-length"))) return text(413, "Request body too large");
    const body = await readCapped(request.body);
    if (this.retired) return retiredLink();
    if (!body) return text(413, "Request body too large");
    // A computer may have disconnected or connected while we read the body.
    const ws = this.answering();
    if (!ws) return notConnected();

    const rid = crypto.randomUUID();
    const msg: RelayRequest = {
      type: "request",
      rid,
      method: request.method,
      path,
      headers: requestHeaders(request.headers),
      ...(body.byteLength ? { body: bytesToBase64(body) } : {}),
    };
    return new Promise<Response>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(rid);
        resolve(json(504, TIMEOUT_BODY));
      }, requestTimeout(this.env.TEST_REQUEST_TIMEOUT_MS));
      this.pending.set(rid, { sid: this.attachment(ws).sid, resolve, timer });
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        clearTimeout(timer);
        this.pending.delete(rid);
        resolve(notConnected());
      }
    });
  }
}
