import type { WebSocket } from "ws";

/**
 * Hands `said` each frame `socket` sends, whole, and sends it on as it was.
 * A long frame goes as the fragments of one message, `fin` on its last, so
 * one call to `send` may hold only a part of a frame.
 */
export function onSentFrame(
  socket: WebSocket,
  said: (frame: Record<string, unknown>) => void,
): void {
  const send = socket.send.bind(socket) as (...args: unknown[]) => void;
  let fragments: Buffer[] = [];
  socket.send = ((data: string | Buffer, sending?: { fin?: boolean }, ...rest: unknown[]) => {
    fragments.push(Buffer.from(data as Buffer));
    if (sending?.fin !== false) {
      said(JSON.parse(Buffer.concat(fragments).toString("utf8")));
      fragments = [];
    }
    return send(data, sending, ...rest);
  }) as typeof socket.send;
}
