import { inject, Injectable, signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { Session } from './api';

export type Room = { projectId: string } | { jobId: string };

/** The live connection to the API. Joins its rooms again after every reconnect. */
@Injectable({ providedIn: 'root' })
export class Live {
  private readonly session = inject(Session);
  private readonly rooms = new Map<string, { room: Room; users: number }>();
  private socket?: Socket;
  readonly connected = signal(false);

  connection(): Socket {
    if (this.socket) return this.socket;
    // The callback runs on every connection, so a reconnect always uses the current token.
    const socket = io({ path: '/api/live', transports: ['websocket'], auth: (send) => send({ token: this.session.token() }) });
    socket.on('connect', () => {
      this.connected.set(true);
      for (const { room } of this.rooms.values()) socket.emit('watch', room);
    });
    socket.on('disconnect', (reason) => {
      this.connected.set(false);
      // The server ends the connection when the token expires. The library reconnects by itself only after network errors.
      if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 1000);
    });
    socket.on('connect_error', () => { if (!socket.active) setTimeout(() => socket.connect(), 5000); });
    return (this.socket = socket);
  }

  /** Receives events of a room until the returned function is called. */
  watch(room: Room, handlers: Record<string, (data: any) => void>): () => void {
    const socket = this.connection();
    const key = JSON.stringify(room);
    const entry = this.rooms.get(key) ?? { room, users: 0 };
    this.rooms.set(key, entry);
    if (entry.users++ === 0 && socket.connected) socket.emit('watch', room);
    for (const [event, handler] of Object.entries(handlers)) socket.on(event, handler);
    return () => {
      for (const [event, handler] of Object.entries(handlers)) socket.off(event, handler);
      if (--entry.users === 0) { this.rooms.delete(key); socket.emit('unwatch', room); }
    };
  }
}
