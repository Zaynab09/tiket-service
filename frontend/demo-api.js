// Same methods as api.js, kept in localStorage. Never touches the network.
import { ApiError } from './api.js';

const STORE = 'lumina:demo:bookings';
const SEATS = 100;

export function createDemoApi({ storage, holdSeconds = 300 } = {}) {
  let memory = {}; // Fallback when storage is blocked.

  function load() {
    try {
      memory = JSON.parse(storage.getItem(STORE)) || memory;
    } catch { /* keep the in-memory copy */ }
    let changed = false;
    for (const booking of Object.values(memory)) {
      if (booking.status === 'held' && Date.parse(booking.expires_at) <= Date.now()) {
        booking.status = 'expired';
        changed = true;
      }
    }
    if (changed) save();
    return memory;
  }

  function save() {
    try {
      storage.setItem(STORE, JSON.stringify(memory));
    } catch { /* storage is optional */ }
  }

  const fail = (status, message) => new ApiError(message, 'http', status);
  const liveBooking = (bookings, seatId) => Object.values(bookings)
    .find(booking => booking.seat_id === seatId && ['held', 'paid'].includes(booking.status));
  const makeId = () => globalThis.crypto?.randomUUID?.()
    ?? 'demo-' + Date.now() + '-' + Math.random().toString(36).slice(2);

  return {
    clockOffset: 0,
    async getSeats() {
      const bookings = load();
      return Array.from({ length: SEATS }, (_, index) => {
        const booking = liveBooking(bookings, index + 1);
        return { id: index + 1, status: !booking ? 'free' : booking.status === 'paid' ? 'sold' : 'held' };
      });
    },
    async createBooking(seatId) {
      const bookings = load();
      if (!Number.isInteger(seatId) || seatId < 1 || seatId > SEATS) throw fail(404, 'Такого места нет.');
      if (liveBooking(bookings, seatId)) throw fail(409, 'Это место уже занято.');
      const booking = {
        id: makeId(),
        seat_id: seatId,
        status: 'held',
        expires_at: new Date(Date.now() + holdSeconds * 1000).toISOString(),
      };
      bookings[booking.id] = booking;
      save();
      return { ...booking };
    },
    async getBooking(id) {
      const bookings = load();
      if (!Object.hasOwn(bookings, id)) throw fail(404, 'Бронь не найдена.');
      return { ...bookings[id] };
    },
    async pay() {
      throw fail(404, 'В демонстрационном режиме оплаты нет.');
    },
  };
}
