/** Sync-Verbindung zu `/ws/{session_id}` (docs/SPEC.md, Sync-Protokoll). */

export type ServerMessage =
  | { type: "state"; book_id: string; page: number; peers: number; shelf: boolean }
  | { type: "point"; x: number; y: number }
  | { type: "wave" }
  | { type: "wish"; book_id: string }
  | { type: "error"; code: string }
  | { type: "bye"; reason: string };

export type ClientMessage =
  | { type: "turn"; page: number }
  | { type: "point"; x: number; y: number }
  | { type: "wave" }
  | { type: "shelf" }
  | { type: "open"; book_id: string }
  | { type: "wish"; book_id: string }
  | { type: "bye"; reason: string };

/** Nach diesen Fehlern verbindet sich der Client nicht neu (Sync-Regel 8). */
const FINAL_ERRORS = new Set(["invalid_token", "expired_token", "session_closed"]);

const FIRST_DELAY_MS = 1000;
const MAX_DELAY_MS = 10_000;

export interface SyncOptions {
  sessionId: string;
  token: string;
  onMessage: (message: ServerMessage) => void;
  /** `true`, sobald die Verbindung steht; `false`, wenn sie abbricht. */
  onConnection: (connected: boolean) => void;
  /** Der Server hat die Sitzung beendet; es folgt kein neuer Verbindungsversuch. */
  onEnd: (reason: string) => void;
}

export interface Sync {
  send: (message: ClientMessage) => void;
  /** Verlässt die Sitzung geordnet (`bye`) und verbindet sich nicht neu. */
  leave: () => void;
}

function socketUrl(sessionId: string): string {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${window.location.host}/ws/${encodeURIComponent(sessionId)}`;
}

function parse(data: unknown): ServerMessage | null {
  if (typeof data !== "string") {
    return null;
  }
  try {
    const value: unknown = JSON.parse(data);
    if (typeof value === "object" && value !== null && "type" in value) {
      return value as ServerMessage;
    }
  } catch {
    // Kein JSON: wie eine unbekannte Nachricht behandeln.
  }
  return null;
}

export function connectSync(options: SyncOptions): Sync {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = FIRST_DELAY_MS;
  let ended = false;

  const finish = (reason: string) => {
    if (ended) {
      return;
    }
    ended = true;
    clearTimeout(timer);
    options.onEnd(reason);
  };

  const open = () => {
    const current = new WebSocket(socketUrl(options.sessionId));
    socket = current;
    current.addEventListener("open", () => {
      // Der Token steht nur hier, nie in der Adresse (Sync-Regel 7).
      current.send(JSON.stringify({ type: "join", token: options.token }));
    });
    current.addEventListener("message", (event: MessageEvent) => {
      if (ended || socket !== current) {
        return;
      }
      const message = parse(event.data);
      if (message === null) {
        return;
      }
      if (message.type === "state") {
        delay = FIRST_DELAY_MS;
        options.onConnection(true);
      }
      options.onMessage(message);
      if (message.type === "bye") {
        finish(message.reason);
      } else if (message.type === "error" && FINAL_ERRORS.has(message.code)) {
        finish(message.code);
      }
    });
    current.addEventListener("close", () => {
      if (socket !== current) {
        return;
      }
      socket = null;
      if (ended) {
        return;
      }
      options.onConnection(false);
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, MAX_DELAY_MS);
    });
  };

  open();

  return {
    send(message) {
      if (socket !== null && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    },
    leave() {
      if (ended) {
        return;
      }
      if (socket !== null && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "bye", reason: "closed" }));
      }
      ended = true;
      clearTimeout(timer);
      socket?.close(1000);
      socket = null;
    },
  };
}
