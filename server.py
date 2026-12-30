#!/usr/bin/env python3
"""Serve Chronicle and persist its data in a local SQLite database."""
import base64
import hashlib
import json
import socket
import struct
import threading
from contextlib import closing
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get('CHRONICLE_DB', ROOT / 'chronicle.db'))
MAX_BODY = 20 * 1024 * 1024
# Serialize writes and notifications so clients observe committed updates in order.
write_lock = threading.Lock()
clients_lock = threading.Lock()
clients = set()


def websocket_frame(payload, opcode=1):
    length = len(payload)
    if length < 126:
        return bytes((0x80 | opcode, length)) + payload
    if length < 65536:
        return bytes((0x80 | opcode, 126)) + struct.pack('!H', length) + payload
    return bytes((0x80 | opcode, 127)) + struct.pack('!Q', length) + payload


def notify_clients():
    frame = websocket_frame(b'{"type":"state-changed"}')
    with clients_lock:
        for client in tuple(clients):
            try:
                client.sendall(frame)
            except OSError:
                clients.discard(client)
                try:
                    client.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass


def read_exact(stream, count):
    data = b''
    while len(data) < count:
        part = stream.read(count - len(data))
        if not part:
            raise EOFError
        data += part
    return data


def connect():
    db = sqlite3.connect(DB, timeout=10)
    db.execute('PRAGMA foreign_keys = ON')
    return db


def initialize():
    with closing(connect()) as db, db:
        db.executescript('''
        CREATE TABLE IF NOT EXISTS years (year INTEGER PRIMARY KEY CHECK(year BETWEEN 1 AND 9999));
        CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, year INTEGER NOT NULL REFERENCES years(year), month INTEGER, day INTEGER, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', image TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, from_year INTEGER NOT NULL REFERENCES years(year), to_year INTEGER NOT NULL REFERENCES years(year), note TEXT NOT NULL DEFAULT '', CHECK(from_year != to_year));
        CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        ''')


def read_state():
    with closing(connect()) as db, db:
        # Keep all SELECTs on one SQLite snapshot, even if another connection writes.
        db.execute("BEGIN")
        years = [row[0] for row in db.execute('SELECT year FROM years ORDER BY year')]
        events = [dict(zip(('id', 'year', 'month', 'day', 'title', 'notes', 'image'), row)) for row in db.execute('SELECT id, year, month, day, title, notes, image FROM events')]
        connections = [dict(zip(('id', 'from', 'to', 'note'), row)) for row in db.execute('SELECT id, from_year, to_year, note FROM connections')]
        initialized = db.execute("SELECT value FROM metadata WHERE key = 'initialized'").fetchone() is not None
        return {'years': years, 'events': events, 'connections': connections, 'initialized': initialized}


def write_state(data):
    years, events, connections = data['years'], data['events'], data['connections']
    if not all(isinstance(x, list) for x in (years, events, connections)):
        raise ValueError('Invalid collection')
    with closing(connect()) as db, db:
        db.execute('DELETE FROM connections')
        db.execute('DELETE FROM events')
        db.execute('DELETE FROM years')
        db.executemany('INSERT INTO years(year) VALUES (?)', [(y,) for y in years])
        db.executemany('INSERT INTO events(id, year, month, day, title, notes, image) VALUES (?, ?, ?, ?, ?, ?, ?)', [(e['id'], e['year'], e.get('month'), e.get('day'), e['title'], e.get('notes', ''), e.get('image', '')) for e in events])
        db.executemany('INSERT INTO connections(id, from_year, to_year, note) VALUES (?, ?, ?, ?)', [(c['id'], c['from'], c['to'], c.get('note', '')) for c in connections])
        db.execute("INSERT OR REPLACE INTO metadata(key, value) VALUES ('initialized', '1')")


class Handler(BaseHTTPRequestHandler):
    def send_data(self, status, content, content_type):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(content)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(content)

    def handle_websocket(self):
        key = self.headers.get('Sec-WebSocket-Key')
        if (self.headers.get('Upgrade', '').lower() != 'websocket'
                or 'upgrade' not in self.headers.get('Connection', '').lower()
                or self.headers.get('Sec-WebSocket-Version') != '13' or not key):
            self.send_error(400, 'WebSocket upgrade required')
            return
        # RFC 6455 specifies SHA-1 for this protocol handshake.
        accept = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii')).digest()).decode('ascii')
        self.send_response(101, 'Switching Protocols')
        self.send_header('Upgrade', 'websocket')
        self.send_header('Connection', 'Upgrade')
        self.send_header('Sec-WebSocket-Accept', accept)
        self.end_headers()
        self.wfile.flush()
        self.close_connection = True
        with clients_lock:
            clients.add(self.connection)
        try:
            while True:
                header = read_exact(self.rfile, 2)
                opcode, masked, length = header[0] & 15, header[1] & 128, header[1] & 127
                if not masked:
                    break
                if length == 126:
                    length = struct.unpack('!H', read_exact(self.rfile, 2))[0]
                elif length == 127:
                    length = struct.unpack('!Q', read_exact(self.rfile, 8))[0]
                if length > 1024:
                    break
                mask = read_exact(self.rfile, 4)
                payload = read_exact(self.rfile, length)
                payload = bytes(value ^ mask[i % 4] for i, value in enumerate(payload))
                if opcode == 8:
                    break
                if opcode == 9:
                    with clients_lock:
                        self.connection.sendall(websocket_frame(payload, 10))
        except (EOFError, OSError, ValueError):
            pass
        finally:
            with clients_lock:
                clients.discard(self.connection)

    def do_GET(self):
        if self.path == '/api/updates':
            self.handle_websocket()
            return
        if self.path == '/api/state':
            self.send_data(200, json.dumps(read_state()).encode(), 'application/json')
            return
        files = {'/': ('index.html', 'text/html; charset=utf-8'), '/index.html': ('index.html', 'text/html; charset=utf-8'), '/app.js': ('app.js', 'text/javascript; charset=utf-8'), '/style.css': ('style.css', 'text/css; charset=utf-8')}
        if self.path not in files:
            self.send_error(404)
            return
        name, kind = files[self.path]
        self.send_data(200, (ROOT / name).read_bytes(), kind)

    def do_PUT(self):
        if self.path != '/api/state':
            self.send_error(404)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if length <= 0 or length > MAX_BODY:
                raise ValueError('Request is empty or too large')
            data = json.loads(self.rfile.read(length))
            with write_lock:
                write_state(data)
                notify_clients()
        except (ValueError, KeyError, TypeError, sqlite3.Error) as exc:
            self.send_data(400, json.dumps({'error': str(exc)}).encode(), 'application/json')
            return
        self.send_data(200, b'{"ok":true}', 'application/json')


if __name__ == '__main__':
    initialize()
    port = int(os.environ.get('PORT', '8000'))
    server = ThreadingHTTPServer(('127.0.0.1', port), Handler)
    print(f'Chronicle is running at http://127.0.0.1:{port} (database: {DB})', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
