import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@fauve/shared';

export type FauveSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

let socketInstance: FauveSocket | null = null;

export function getFauveSocket(): FauveSocket {
  if (!socketInstance) {
    socketInstance = io('/', {
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 4000,
    });
  }
  return socketInstance;
}

export function resetFauveSocket(): void {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}
