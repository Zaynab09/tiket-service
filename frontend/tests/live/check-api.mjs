// Checks a real API through api.js. Not part of `npm test`: it books and pays for a seat.
//   LUMINA_API=http://127.0.0.1:8000 node tests/live/check-api.mjs <free seat> [succeeded|failed|processing]
// The second argument is the outcome the payment service is set to.
// With LUMINA_OUTCOME_FILE (stand only), "failed" also switches it to succeeded and retries.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createApi } from '../../api.js';

const base = process.env.LUMINA_API;
const seatId = Number(process.argv[2]);
const outcome = process.argv[3] || 'succeeded';
if (!base || !Number.isInteger(seatId) || !['succeeded', 'failed', 'processing'].includes(outcome)) {
  console.error('Usage: LUMINA_API=<url> node tests/live/check-api.mjs <seat> [succeeded|failed|processing]');
  process.exit(2);
}

let last = 0;
const api = createApi({ base, fetch: async (...args) => {
  const response = await fetch(...args);
  last = response.status;
  return response;
} });
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const step = text => console.log('ok  ' + text);
const seatStatus = async () => (await api.getSeats()).find(seat => seat.id === seatId)?.status;

async function waitFor(id, status, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(1000)) {
    const booking = await api.getBooking(id);
    if (booking.status === status) return booking;
  }
  assert.fail('booking did not become ' + status + ' in ' + seconds + ' s');
}

async function staysHeld(id, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(2000)) {
    assert.equal((await api.getBooking(id)).status, 'held');
  }
}

const seats = await api.getSeats();
assert.equal(seats.length, 100);
assert.equal(seats.find(seat => seat.id === seatId)?.status, 'free', 'the seat must be free');
step('GET /seats: 100 seats, seat ' + seatId + ' is free; clock offset ' + api.clockOffset + ' ms');

const booking = await api.createBooking(seatId);
assert.equal(last, 201);
assert.equal(booking.status, 'held');
step('POST /bookings: 201, ' + booking.id + ', expires ' + booking.expires_at);

await assert.rejects(api.createBooking(seatId), { status: 409 });
step('POST /bookings again: 409');
await assert.rejects(api.createBooking(1000000), { status: 404 });
step('POST /bookings for a missing seat: 404');
assert.equal((await api.getBooking(booking.id)).seat_id, seatId);
assert.equal(last, 200);
assert.equal(await seatStatus(), 'held');
step('GET /bookings/{id}: 200, seat is held');
await assert.rejects(api.getBooking('00000000-0000-0000-0000-000000000000'), { status: 404 });
step('GET unknown booking: 404');

const first = await api.pay(booking.id);
assert.equal(last, 202);
step('POST /pay: 202, status ' + first.status);
const repeats = await Promise.all(Array.from({ length: 5 }, () => api.pay(booking.id)));
assert.ok(repeats.every(item => item.id === booking.id));
step('5 parallel repeats of /pay: all accepted, statuses ' + [...new Set(repeats.map(item => item.status))]);

async function expectPaid() {
  await waitFor(booking.id, 'paid', 30);
  step('booking became paid');
  await assert.rejects(api.pay(booking.id), { status: 409 });
  step('POST /pay after paid: 409');
  assert.equal(await seatStatus(), 'sold');
  step('seat is sold');
}

if (outcome === 'succeeded') {
  await expectPaid();
} else {
  await staysHeld(booking.id, 12);
  step(outcome + ': booking is still held after 12 s');
  await api.pay(booking.id);
  assert.equal(last, 202);
  step('retry of /pay: 202');
  await staysHeld(booking.id, outcome === 'failed' ? 8 : 4);
  assert.equal(await seatStatus(), 'held');
  step('still held, seat is held');
  if (outcome === 'failed' && process.env.LUMINA_OUTCOME_FILE) {
    writeFileSync(process.env.LUMINA_OUTCOME_FILE, 'succeeded');
    await api.pay(booking.id);
    assert.equal(last, 202);
    step('outcome switched to succeeded, retry of /pay: 202');
    await expectPaid();
  }
}
console.log('PASS ' + outcome);
