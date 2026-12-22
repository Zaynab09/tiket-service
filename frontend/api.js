// HTTP client for the booking API. demo-api.js implements the same methods.
export class ApiError extends Error {
  constructor(message, kind, status = null) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind; // 'http' | 'network' | 'timeout' | 'format'
    this.status = status;
  }
}

const SEAT_STATUSES = ['free', 'held', 'sold'];
const BOOKING_STATUSES = ['held', 'paid', 'expired', 'refunded'];
const UNAVAILABLE = [502, 503, 504];

function httpError(status, messages) {
  let text = messages[status];
  if (!text && status === 422) text = 'Сервер отклонил данные запроса (422).';
  if (!text && UNAVAILABLE.includes(status)) text = 'Сервер временно недоступен (' + status + ').';
  if (!text && status >= 500) text = 'Внутренняя ошибка сервера (' + status + ').';
  return new ApiError(text || 'Ошибка сервера: ' + status + '.', 'http', status);
}

const formatError = status => new ApiError('Сервер вернул неожиданный ответ.', 'format', status);

export function isSeatList(data) {
  return Array.isArray(data)
    && data.every(seat => Number.isInteger(seat?.id) && seat.id > 0 && SEAT_STATUSES.includes(seat.status))
    && new Set(data.map(seat => seat.id)).size === data.length;
}

export function isBooking(data) {
  return typeof data?.id === 'string' && data.id !== ''
    && Number.isInteger(data.seat_id)
    && BOOKING_STATUSES.includes(data.status)
    && typeof data.expires_at === 'string' && !Number.isNaN(Date.parse(data.expires_at));
}

export function createApi({ base = '', fetch: fetchImpl = (...args) => globalThis.fetch(...args), timeout = 30000 } = {}) {
  const root = String(base).replace(/\/+$/, '');
  let clockOffset = 0;

  // The Date header has one-second precision, so assume the middle of that second.
  function syncClock(response, sentAt) {
    const header = response.headers?.get('date');
    const serverTime = header ? Date.parse(header) : NaN;
    if (Number.isNaN(serverTime)) return;
    const offset = serverTime + 500 - (sentAt + Date.now()) / 2;
    if (Math.abs(offset - clockOffset) > 1000) clockOffset = offset;
  }

  async function request(path, { method = 'GET', body, messages = {}, valid }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const lost = () => controller.signal.aborted
      ? new ApiError('Сервер не ответил за ' + Math.round(timeout / 1000) + ' секунд.', 'timeout')
      : new ApiError('Нет связи с сервером. Проверь подключение.', 'network');
    try {
      const sentAt = Date.now();
      let response;
      try {
        response = await fetchImpl(root + path, {
          method,
          headers: body ? { 'Content-Type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
          cache: 'no-store',
        });
      } catch {
        throw lost();
      }
      syncClock(response, sentAt);
      if (!response.ok) throw httpError(response.status, messages);
      let data;
      try {
        data = await response.json();
      } catch (error) {
        throw error instanceof SyntaxError ? formatError(response.status) : lost();
      }
      if (!valid(data)) throw formatError(response.status);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  const bookingPath = id => '/bookings/' + encodeURIComponent(id);
  const sameBooking = id => data => isBooking(data) && data.id === id;

  return {
    get clockOffset() { return clockOffset; },
    getSeats: () => request('/seats', { valid: isSeatList }),
    createBooking: seatId => request('/bookings', {
      method: 'POST',
      body: { seat_id: seatId },
      messages: { 404: 'Такого места нет.', 409: 'Это место уже занято.' },
      valid: data => isBooking(data) && data.seat_id === seatId,
    }),
    getBooking: id => request(bookingPath(id), {
      messages: { 404: 'Бронь не найдена.' },
      valid: sameBooking(id),
    }),
    pay: id => request(bookingPath(id) + '/pay', {
      method: 'POST',
      messages: { 404: 'Бронь или маршрут оплаты не найдены.', 409: 'Эту бронь уже нельзя оплатить.' },
      valid: sameBooking(id),
    }),
  };
}
