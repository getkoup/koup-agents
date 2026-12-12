import type { WebSocketHandler } from 'bun';
import type { Config } from '../config.ts';
import type { StreamSetup } from './http.ts';

export function livePort(cfg: Config): number | undefined {
  return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(cfg.host) ? cfg.port : undefined;
}

/** Created only after route authorization. The subscription starts on socket open
 * (or inside the SSE response), never on an unsuccessful upgrade. */
export class LiveStream {
  private cleanup?: () => void;
  closed = false;

  constructor(readonly setup: StreamSetup) {}

  async start(send: (frame: string) => number, close: (code: number) => void) {
    const stop = (code: number) => {
      this.stop();
      close(code);
    };
    try {
      const cleanup = await this.setup({
        close: () => stop(1008),
        closed: () => this.closed,
        send: (id, event, data) => {
          if (this.closed) return;
          // Bun buffers a -1 result. A dropped frame (0) requires cursor replay.
          try {
            if (send(JSON.stringify({ id: id === null ? null : String(id), event, data })) === 0) stop(1013);
          } catch { stop(1011); }
        },
      });
      if (this.closed) cleanup();
      else this.cleanup = cleanup;
    } catch { stop(1011); }
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    this.cleanup?.();
  }
}

export const liveSockets: WebSocketHandler<LiveStream> = {
  // Use control frames for heartbeats. There is no client application protocol.
  sendPings: true,
  idleTimeout: 45,
  maxPayloadLength: 1024,
  backpressureLimit: 1024 * 1024,
  closeOnBackpressureLimit: true,
  open(ws) { return ws.data.start(frame => ws.send(frame), code => ws.close(code)); },
  close(ws) { ws.data.stop(); },
  message(ws) { ws.data.stop(); ws.close(1008, 'Read only'); },
};
