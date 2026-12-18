// A small AppSync client: GraphQL over fetch, and live updates over AppSync's realtime
// WebSocket. Replaces the aws-amplify library in the browser (about 100 KB gzipped) for the
// few calls this app makes. Auth is the public API key.
declare const __API_URL__: string;
declare const __API_KEY__: string;

const URL_ = __API_URL__;
const KEY = __API_KEY__;
const HOST = new URL(URL_).host;
const REALTIME = URL_.replace("https://", "wss://").replace("appsync-api", "appsync-realtime-api");

export interface GqlResult<T> {
  data?: T;
  errors?: { message: string }[];
}

export async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<GqlResult<T>> {
  const res = await fetch(URL_, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": KEY },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok && res.status !== 400) throw new Error(`Server error (${res.status}). Try again in a moment.`);
  return (await res.json()) as GqlResult<T>;
}

/**
 * Subscribe to a GraphQL subscription. Reconnects with backoff if the socket drops.
 * Returns a function that stops it.
 */
export function subscribe<T>(
  query: string,
  variables: Record<string, unknown>,
  onData: (d: T) => void,
  onError: (e: unknown) => void,
): () => void {
  const auth = { host: HOST, "x-api-key": KEY };
  const id = crypto.randomUUID();
  let ws: WebSocket | null = null;
  let stopped = false;
  let retry = 0;
  let kaTimer: number | undefined;
  let kaTimeout = 300_000;

  const armKeepAlive = () => {
    window.clearTimeout(kaTimer);
    // No keep-alive from the server in time: the connection is dead, reconnect.
    kaTimer = window.setTimeout(() => ws?.close(), kaTimeout);
  };

  const connect = () => {
    if (stopped) return;
    const header = btoa(JSON.stringify(auth));
    ws = new WebSocket(`${REALTIME}?header=${header}&payload=e30=`, ["graphql-ws"]);
    ws.onopen = () => ws?.send(JSON.stringify({ type: "connection_init" }));
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      switch (msg.type) {
        case "connection_ack":
          kaTimeout = msg.payload?.connectionTimeoutMs ?? kaTimeout;
          armKeepAlive();
          ws?.send(
            JSON.stringify({
              id,
              type: "start",
              payload: { data: JSON.stringify({ query, variables }), extensions: { authorization: auth } },
            }),
          );
          break;
        case "start_ack":
          retry = 0;
          break;
        case "ka":
          armKeepAlive();
          break;
        case "data":
          if (msg.id === id) onData(msg.payload?.data as T);
          break;
        case "error":
        case "connection_error":
          onError(msg.payload?.errors ?? msg.payload);
          break;
      }
    };
    ws.onclose = () => {
      window.clearTimeout(kaTimer);
      if (stopped) return;
      retry++;
      window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry, 5)));
    };
  };
  connect();

  return () => {
    stopped = true;
    window.clearTimeout(kaTimer);
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, type: "stop" }));
    ws?.close();
  };
}
