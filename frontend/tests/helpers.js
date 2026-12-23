// Minimal DOM, storage and backend fakes for the app tests.
import { startApp } from '../app.js';

export const START = Date.parse('2026-01-01T12:00:00Z');

class Element {
  constructor() {
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.listeners = {};
    this.attributes = {};
    this.textContent = '';
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.firstChild = { textContent: '' };
  }
  append(child) { this.children.push(child); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { (this.listeners[name] ??= []).push(handler); }
  removeEventListener(name, handler) {
    this.listeners[name] = (this.listeners[name] || []).filter(item => item !== handler);
  }
  fire(name = 'click') { return Promise.all((this.listeners[name] || []).map(handler => handler())); }
  // Like a user: a disabled or hidden button does nothing.
  click() { if (!this.disabled && !this.hidden) void this.fire(); }
}

export function fakeDocument() {
  const elements = {};
  const document = new Element();
  Object.assign(document, {
    body: new Element(),
    visibilityState: 'visible',
    getElementById: id => (elements[id] ??= new Element()),
    createElement: () => new Element(),
    createTextNode: text => ({ textContent: text }),
  });
  return document;
}

export function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  };
}

export function reply(status, data, date) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: name => (name === 'date' && date !== undefined ? new Date(date).toUTCString() : null) },
    json: async () => data,
  };
}

// skew: server clock minus client clock. override(method, path) may replace any answer.
export function fakeServer({ seats = 100, holdSeconds = 300, skew = 0 } = {}) {
  const server = { calls: [], bookings: new Map(), override: null, payRoute: true, skew };
  const now = () => Date.now() + server.skew;
  const effective = booking => {
    if (booking.status === 'held' && Date.parse(booking.expires_at) <= now()) booking.status = 'expired';
    return { ...booking };
  };
  server.count = (method, pattern) => server.calls
    .filter(call => call.method === method && pattern.test(call.path)).length;
  server.occupy = seatId => {
    const id = 'booking-' + (server.bookings.size + 1);
    const booking = { id, seat_id: seatId, status: 'held', expires_at: new Date(now() + holdSeconds * 1000).toISOString() };
    server.bookings.set(id, booking);
    return booking;
  };

  function route(method, path, body) {
    const live = seatId => [...server.bookings.values()]
      .map(effective).find(b => b.seat_id === seatId && ['held', 'paid'].includes(b.status));
    if (path === '/seats') {
      return reply(200, Array.from({ length: seats }, (_, i) => {
        const booking = live(i + 1);
        return { id: i + 1, status: !booking ? 'free' : booking.status === 'paid' ? 'sold' : 'held' };
      }), now());
    }
    if (path === '/bookings') {
      if (body.seat_id > seats) return reply(404, { detail: 'Seat not found' }, now());
      if (live(body.seat_id)) return reply(409, { detail: 'Seat unavailable' }, now());
      return reply(201, { ...server.occupy(body.seat_id) }, now());
    }
    const [, id, pay] = path.match(/^\/bookings\/([^/]+)(\/pay)?$/);
    const booking = server.bookings.get(id);
    if (!booking || (pay && !server.payRoute)) return reply(404, { detail: 'Not Found' }, now());
    const current = effective(booking);
    if (pay && current.status !== 'held') return reply(409, { detail: 'Booking cannot be paid' }, now());
    return reply(pay ? 202 : 200, current, now());
  }

  server.fetch = async (path, { method = 'GET', body, signal } = {}) => {
    server.calls.push({ method, path });
    const data = body ? JSON.parse(body) : undefined;
    const replaced = server.override?.(method, path, () => route(method, path, data));
    if (replaced === 'hang') { // Never answers, but honours the client's timeout.
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    return replaced ?? route(method, path, data);
  };
  return server;
}

export async function flush() {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
}

export function fakeTime(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: START });
  return async milliseconds => {
    for (let passed = 0; passed < milliseconds; passed += 500) {
      t.mock.timers.tick(500);
      await flush();
    }
  };
}

export async function launch(t, { server = fakeServer(), storage = fakeStorage(), config = {}, search = '', theatre, open } = {}) {
  const document = fakeDocument();
  const window = { LUMINA_CONFIG: { mode: 'api', apiBase: '', holdSeconds: 300, ...config }, location: { search }, LuminaTheatre: theatre, open };
  const app = startApp({ window, document, storage, fetch: server.fetch });
  t.after(() => app.stop());
  await flush();
  const $ = id => document.getElementById(id);
  return {
    app, window, document, server, storage, $,
    seat: id => $('seats').children[id - 1],
    async press(id) { $(id).click(); await flush(); },
    async book(seatId) {
      this.seat(seatId).click();
      $('reserve').click();
      await flush();
    },
  };
}
