import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { YjsProvider } from './yjsProvider';

type Listener = ((event: unknown) => void) | null;

/** Minimal WebSocket double: records frames and lets tests drive open/close. */
class FakeSocket {
  static instances: FakeSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
  onopen: Listener = null;
  onmessage: Listener = null;
  onerror: Listener = null;
  onclose: Listener = null;
  sent: Uint8Array[] = [];
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }

  send(data: Uint8Array) { this.sent.push(data); }
  close() { this.readyState = 3; }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
}

function provider(readOnly: boolean, extra: Record<string, unknown> = {}) {
  return new YjsProvider({
    noteId: 'note-1',
    readOnly,
    offline: false,
    websocketFactory: FakeSocket as unknown as typeof WebSocket,
    user: { name: 'tester', color: '#000' },
    ...extra,
  });
}

describe('YjsProvider', () => {
  it('opens a socket and sends sync step1 for editors', async () => {
    FakeSocket.instances = [];
    const p = provider(false);
    await p.connect();
    const socket = FakeSocket.instances[0];
    expect(socket.url).toContain('/notes/note-1/collab');
    socket.open();
    expect(socket.sent.length).toBeGreaterThan(0);
    // onopen sends awareness first, then sync step1.
    expect(socket.sent.map(frame => frame[0])).toContain(0);
    expect(socket.sent.map(frame => frame[0])).toContain(1);
    p.disconnect();
  });

  it('view connections seed REST content but never send document sync', async () => {
    FakeSocket.instances = [];
    const p = provider(true, { getInitialContent: () => ({ blocks: [{ id: 'b1', type: 'paragraph' }] }) });
    await p.connect();
    const socket = FakeSocket.instances[0];
    socket.open();
    expect(socket.sent.every(frame => frame[0] !== 0)).toBe(true);
    expect(p.doc.share.size).toBeGreaterThan(0);
    p.disconnect();
  });

  it('treats its own origin as remote (no echo back to socket)', async () => {
    FakeSocket.instances = [];
    const p = provider(false);
    await p.connect();
    const socket = FakeSocket.instances[0];
    socket.open();
    const before = socket.sent.length;
    // Provider as origin marks its own writes as remote-origin so they are not
    // re-broadcast; other origins are local and would be sent.
    expect(p.isRemoteOrigin(p)).toBe(true);
    expect(p.isRemoteOrigin('someone-else')).toBe(false);
    p.applyUpdate(new Uint8Array([0, 0, 0]), p);
    expect(socket.sent.length).toBe(before);
    p.disconnect();
  });

  it('stops reconnecting after an intentional disconnect', async () => {
    FakeSocket.instances = [];
    const p = provider(false);
    await p.connect();
    const socket = FakeSocket.instances[0];
    socket.open();
    p.disconnect();
    socket.onclose?.({ code: 1006, reason: '', wasClean: false });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(FakeSocket.instances.length).toBe(1);
  });
});
