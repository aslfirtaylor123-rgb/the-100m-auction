// Minimal, dependency-free RFC 6455 WebSocket server.
// Handles the HTTP upgrade handshake, masked client frames, fragmentation,
// ping/pong and close. Only text messages are used by the game.
'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 64 * 1024; // game messages are tiny; cap to avoid abuse

class Socket extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.fragments = [];
    this.open = true;
    this.isAlive = true;
    sock.setNoDelay(true);
    sock.on('data', (d) => this._onData(d));
    sock.on('close', () => this._closed());
    sock.on('error', () => this._closed());
  }

  _closed() {
    if (!this.open) return;
    this.open = false;
    this.emit('close');
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.open) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0], b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); off = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return this.terminate();
        len = Number(big); off = 10;
      }
      if (len > MAX_MESSAGE) return this.terminate();
      if (!masked) return this.terminate(); // clients must mask
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      this._frame(fin, opcode, payload);
    }
  }

  _frame(fin, opcode, payload) {
    switch (opcode) {
      case 0x0: // continuation
      case 0x1: // text
      case 0x2: { // binary
        this.fragments.push(payload);
        const total = this.fragments.reduce((n, f) => n + f.length, 0);
        if (total > MAX_MESSAGE) return this.terminate();
        if (fin) {
          const msg = Buffer.concat(this.fragments).toString('utf8');
          this.fragments = [];
          this.emit('message', msg);
        }
        break;
      }
      case 0x8: // close
        this._write(0x8, payload.subarray(0, 2));
        this.sock.end();
        this._closed();
        break;
      case 0x9: // ping
        this._write(0xA, payload);
        break;
      case 0xA: // pong
        this.isAlive = true;
        break;
      default:
        this.terminate();
    }
  }

  _write(opcode, payload) {
    if (!this.open) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
    }
    try { this.sock.write(Buffer.concat([header, payload])); } catch { this._closed(); }
  }

  send(obj) {
    this._write(0x1, Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'));
  }

  ping() { this._write(0x9, Buffer.alloc(0)); }

  close() {
    this._write(0x8, Buffer.from([0x03, 0xe8]));
    try { this.sock.end(); } catch {}
    this._closed();
  }

  terminate() {
    try { this.sock.destroy(); } catch {}
    this._closed();
  }
}

// A WebSocket endpoint that isn't tied to one HTTP server: call handleUpgrade
// from any 'upgrade' listener (the games hub routes /chain/ws here).
function createEndpoint(onConnection) {
  const clients = new Set();
  function handleUpgrade(req, sock) {
    const key = req.headers['sec-websocket-key'];
    if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    sock.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    const ws = new Socket(sock);
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    onConnection(ws, req);
  }

  // Heartbeat: drop dead connections so reconnect logic kicks in.
  const timer = setInterval(() => {
    for (const ws of clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);
  timer.unref();
  return { handleUpgrade, clients, stop: () => clearInterval(timer) };
}

// Stand-alone use: this server answers WebSocket upgrades on one path.
function attach(server, path, onConnection) {
  const ep = createEndpoint(onConnection);
  server.on('upgrade', (req, sock) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== path) { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    ep.handleUpgrade(req, sock);
  });
  return ep;
}

module.exports = { attach, createEndpoint };
