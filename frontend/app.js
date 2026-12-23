// Booking and payment flow. The server is the only source of booking and seat statuses.
import { createApi } from './api.js';
import { createDemoApi } from './demo-api.js';

const PRICE = 100;
const SEATS_INTERVAL = 3000;
const PAYMENT_INTERVAL = 2000;
const REFUND_INTERVAL = 5000;
const REFUND_WATCH = 120000; // after expires_at
const MAX_INTERVAL = 15000;
const RETRY_AFTER = 30000;

const SEAT_LABELS = { free: 'свободно', held: 'забронировано', sold: 'продано' };
const TICKET_LABELS = {
  none: 'МЕСТО НЕ ВЫБРАНО',
  selected: 'МЕСТО ВЫБРАНО',
  held: 'ЗАБРОНИРОВАНО',
  pending: 'ОЖИДАЕТ ОПЛАТЫ',
  paid: 'ОПЛАЧЕНО',
  expired: 'БРОНЬ ИСТЕКЛА',
  refunded: 'ДЕНЬГИ ВОЗВРАЩЕНЫ',
};
const BOOKING_LABELS = { held: 'Бронь активна', paid: 'Оплачено', expired: 'Бронь истекла', refunded: 'Деньги возвращены' };

// The result of a request is unknown: the server may or may not have applied it.
const isUnclear = error => error.kind !== 'http' || error.status >= 500 || error.status === 408;

export function resolveMode(search, config) {
  const requested = new URLSearchParams(search).get('mode');
  if (requested === 'api' || requested === 'demo') return requested;
  return config.mode === 'demo' ? 'demo' : 'api';
}

// Only an http(s) page may receive the buyer: anything else (javascript:, a relative path) is ignored.
function parseCheckoutUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

export function startApp({
  window: win = globalThis.window,
  document: doc = globalThis.document,
  storage,
  fetch,
} = {}) {
  const config = win.LUMINA_CONFIG || {};
  const mode = resolveMode(win.location.search, config);
  const demo = mode === 'demo';
  const base = String(config.apiBase || '').replace(/\/+$/, '');
  const holdSeconds = Number(config.holdSeconds) || 300;
  // Empty means the payment provider has no page of its own.
  const checkoutUrl = demo ? '' : parseCheckoutUrl(config.checkoutUrl);
  let store = storage;
  if (!store) {
    try { store = win.localStorage; } catch { store = null; }
  }
  const api = demo ? createDemoApi({ storage: store, holdSeconds }) : createApi({ base, fetch });
  const $ = id => doc.getElementById(id);
  const serverNow = () => Date.now() + api.clockOffset;

  // ---- State ----
  const recordKey = 'lumina:' + mode + ':' + base + ':booking';
  let record = readRecord(); // { id, holdMs, payment: null | { sentAt, state } }
  let seats = [];
  let selected = null;
  let booking = null;
  let busy = false;
  let online = false;
  let connectionError = '';
  let notice = { text: record ? 'Восстанавливаем бронь…' : '', type: '' };
  // Responses are applied only in the order their requests were started.
  let seatsSent = 0, seatsApplied = 0, bookingSent = 0, bookingApplied = 0;
  let timeKey = '';
  let stopped = false;

  function readRecord() {
    let raw = null;
    try { raw = store?.getItem(recordKey); } catch { /* storage is optional */ }
    if (!raw) return null;
    let saved;
    try { saved = JSON.parse(raw); } catch { saved = { id: raw }; } // Older builds stored the bare id.
    if (typeof saved?.id !== 'string') return null;
    // A reload while POST /pay was in flight leaves the outcome unknown.
    if (saved.payment?.state === 'sending') saved.payment.state = 'uncertain';
    return saved;
  }

  function saveRecord() {
    try {
      if (record) store?.setItem(recordKey, JSON.stringify(record));
      else store?.removeItem(recordKey);
    } catch { /* storage is optional */ }
  }

  function forgetBooking() {
    booking = null;
    record = null;
    saveRecord();
    bookingApplied = ++bookingSent; // Drop responses still in flight.
  }

  const say = (text, type = '') => { notice = { text, type }; };
  const restoring = () => Boolean(record && !booking);
  const remainingMs = () => booking ? Date.parse(booking.expires_at) - serverNow() : 0;
  const payment = () => record?.payment || null;
  const awaitingRefund = () => booking?.status === 'expired' && Boolean(payment())
    && serverNow() < Date.parse(booking.expires_at) + REFUND_WATCH;
  const retryAllowed = () => booking?.status === 'held' && Boolean(payment())
    && payment().state !== 'sending' && Date.now() - payment().sentAt >= RETRY_AFTER && remainingMs() > 0;
  const seatStatus = id => seats.find(seat => seat.id === id)?.status;
  const canSelect = () => online && !busy && !restoring() && booking?.status !== 'held';

  // ---- Polling ----
  const visible = () => doc.visibilityState !== 'hidden';

  function createPoller(task, interval) {
    let timer = null, generation = 0, failures = 0;
    async function run() {
      clearTimeout(timer);
      if (stopped || !visible()) return;
      const current = ++generation;
      const ok = await task();
      if (current !== generation || stopped) return; // A newer run owns the schedule.
      failures = ok ? 0 : failures + 1;
      schedule();
    }
    function schedule() {
      clearTimeout(timer);
      const delay = interval();
      if (stopped || delay === null || !visible()) return;
      timer = setTimeout(run, Math.min(delay * 2 ** failures, MAX_INTERVAL));
    }
    return { run, schedule, cancel: () => clearTimeout(timer) };
  }

  async function loadSeats() {
    const sequence = ++seatsSent;
    let data, failure;
    try { data = await api.getSeats(); } catch (error) { failure = error; }
    if (sequence <= seatsApplied) return !failure;
    seatsApplied = sequence;
    if (failure) {
      online = false;
      connectionError = 'Не удалось получить данные сервера. ' + failure.message;
    } else {
      seats = data;
      online = true;
      connectionError = '';
      if (selected !== null && !booking && !busy && seatStatus(selected) !== 'free') {
        selected = null;
        say('Выбранное место больше не свободно.', 'error');
      }
    }
    render();
    return !failure;
  }

  async function loadBooking() {
    const id = record?.id;
    if (!id) return true;
    const sequence = ++bookingSent;
    let data, failure;
    try { data = await api.getBooking(id); } catch (error) { failure = error; }
    if (sequence <= bookingApplied || record?.id !== id) return !failure;
    bookingApplied = sequence;
    if (failure?.status === 404) {
      forgetBooking();
      selected = null;
      say('Бронь больше не существует. Выбери новое место.');
    } else if (failure) {
      if (restoring()) say('Не удалось восстановить бронь. Повторим проверку. ' + failure.message, 'error');
    } else {
      applyBooking(data);
    }
    render();
    return !failure || failure.status === 404;
  }

  function applyBooking(next) {
    const previous = booking?.status;
    booking = next;
    selected = next.status === 'held' || next.status === 'paid' ? next.seat_id : null; // a released seat is not a choice
    if ((next.status === 'paid' || next.status === 'refunded') && record.payment) {
      record.payment = null;
      saveRecord();
    }
    if (previous === next.status) return;
    if (next.status === 'held') say(demo ? 'Демо-бронь активна.' : 'Бронь подтверждена сервером.');
    if (next.status === 'paid') say('Оплата подтверждена сервером.', 'success');
    if (next.status === 'refunded') say('Деньги возвращены.');
    if (next.status === 'expired') {
      say(record.payment
        ? 'Бронь истекла. Если деньги списаны поздно, сервер их вернёт.'
        : 'Время бронирования истекло. Выбери место заново.', 'error');
    }
    if (previous) void seatsPoller.run();
  }

  const seatsPoller = createPoller(loadSeats, () => SEATS_INTERVAL);
  const bookingPoller = createPoller(loadBooking, () => {
    if (!record) return null;
    if (!booking) return SEATS_INTERVAL;
    if (booking.status === 'held') return payment() || remainingMs() <= 0 ? PAYMENT_INTERVAL : SEATS_INTERVAL;
    return awaitingRefund() ? REFUND_INTERVAL : null;
  });

  // ---- Payment page ----
  const checkoutPage = id => {
    const url = new URL(checkoutUrl);
    url.searchParams.set('order_id', id);
    return url.href;
  };

  // Must run inside the click, before any await, or the popup blocker stops it.
  // The tab only helps: payment has to work when it is blocked or already closed.
  function openTab() {
    if (!checkoutUrl) return null;
    let tab = null;
    try { tab = win.open('', '_blank'); } catch { /* blocked */ }
    try { if (tab) tab.opener = null; } catch { /* not essential */ }
    return tab;
  }

  function showPaymentPage(tab, id) {
    try { tab?.location.replace(checkoutPage(id)); } catch { /* the link stays on the page */ }
  }

  function closeTab(tab) {
    try { tab?.close(); } catch { /* already gone */ }
  }

  // ---- User actions ----
  function chooseSeat(id) {
    if (!canSelect() || seatStatus(id) !== 'free') return;
    if (booking) forgetBooking();
    selected = id;
    say('Место ' + id + ' выбрано. Подтверди бронь.');
    render();
  }

  async function reserve() {
    if (busy || booking || restoring() || selected === null || !online) return;
    busy = true;
    const seatId = selected;
    seatsApplied = ++seatsSent; // Seat lists requested before this booking are outdated.
    say('');
    render();
    try {
      const created = await api.createBooking(seatId);
      const holdMs = Date.parse(created.expires_at) - serverNow();
      record = { id: created.id, holdMs: holdMs > 0 ? holdMs : holdSeconds * 1000, payment: null };
      saveRecord();
      booking = created;
      selected = created.seat_id;
      bookingApplied = ++bookingSent;
      say(demo ? 'Демо-бронь создана. Реальные деньги не списываются.'
        : 'Место забронировано. Оплати до окончания таймера.', 'success');
    } catch (error) {
      selected = null;
      if (isUnclear(error)) {
        // Never repeat the POST: it may already hold the seat.
        say('Результат бронирования неизвестен. Место могло удержаться за тобой до истечения срока брони. '
          + 'Проверь схему зала. ' + error.message, 'error');
      } else {
        say(error.message + ' Выбери другое место.', 'error');
      }
    } finally {
      busy = false;
      render();
      bookingPoller.schedule();
      await seatsPoller.run();
    }
  }

  async function sendPayment() {
    const id = booking.id;
    const previous = record.payment;
    const sequence = ++bookingSent;
    const tab = openTab();
    busy = true;
    record.payment = { sentAt: Date.now(), state: 'sending' };
    saveRecord(); // Saved before sending, so a reload cannot lose the fact.
    say('');
    render();
    // False once the booking was replaced or the server already reported a final status.
    const stillWaiting = () => record?.id === id && booking.status === 'held';
    const restore = () => {
      if (record?.id !== id) return;
      record.payment = previous;
      saveRecord();
    };
    try {
      const result = await api.pay(id);
      showPaymentPage(tab, id);
      if (stillWaiting() && sequence > bookingApplied) {
        bookingApplied = sequence;
        record.payment.state = 'pending';
        saveRecord();
        applyBooking(result);
      }
    } catch (error) {
      // An unclear payment may exist, and the payment page waits for it.
      if (isUnclear(error)) showPaymentPage(tab, id);
      else closeTab(tab);
      if (!stillWaiting()) return;
      if (isUnclear(error)) {
        record.payment.state = 'uncertain';
        saveRecord();
        say('Результат неизвестен, проверяем. ' + error.message, 'error');
      } else if (error.status === 404) {
        restore();
        await explainMissingPayment(id);
      } else {
        restore();
        say(error.message, 'error');
        if (error.status === 409) await loadBooking();
      }
    } finally {
      if (record?.id === id && record.payment?.state === 'sending') {
        record.payment.state = 'pending';
        saveRecord();
      }
      busy = false;
      render();
      await bookingPoller.run();
    }
  }

  // 404 on /pay: either the booking is gone or this server has no payment route yet.
  async function explainMissingPayment(id) {
    try {
      const current = await api.getBooking(id);
      if (record?.id !== id) return;
      bookingApplied = ++bookingSent;
      applyBooking(current);
      say('Оплата на сервере ещё не подключена. Бронь действует до окончания таймера.', 'error');
    } catch (error) {
      if (error.status !== 404) {
        say('Не удалось отправить оплату и проверить бронь. ' + error.message, 'error');
        return;
      }
      forgetBooking();
      selected = null;
      say('Бронь не найдена. Выбери место заново.', 'error');
    }
  }

  const payable = () => !demo && !busy && online && booking?.status === 'held' && remainingMs() > 0;

  function pay() {
    if (payable() && !payment()) return sendPayment();
  }

  function retryPayment() {
    if (payable() && retryAllowed()) return sendPayment();
  }

  function newSelection() {
    if (busy || booking?.status === 'held') return;
    forgetBooking();
    selected = null;
    say('');
    render();
    void seatsPoller.run();
  }

  function refresh() {
    return Promise.all([seatsPoller.run(), bookingPoller.run()]);
  }

  // ---- Rendering ----
  const setText = (element, text) => {
    if (element.textContent !== text) element.textContent = text;
  };
  // Buttons keep their arrow <span>, so only the leading text node changes.
  const setLabel = (button, text) => {
    if (button.firstChild.textContent !== text) button.firstChild.textContent = text;
  };
  const seatButtons = new Map();
  let seatLayout = '';

  function renderSeats() {
    const layout = seats.map(seat => seat.id).join(',');
    if (layout !== seatLayout) {
      seatLayout = layout;
      seatButtons.clear();
      $('seats').replaceChildren();
      for (const { id } of seats) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.dataset.seat = String(id);
        button.textContent = String(id);
        button.addEventListener('click', () => chooseSeat(id));
        seatButtons.set(id, { button, state: '' });
        $('seats').append(button);
      }
    }
    for (const seat of seats) {
      const entry = seatButtons.get(seat.id);
      const mine = booking?.seat_id === seat.id && ['held', 'paid'].includes(booking.status);
      const chosen = !mine && selected === seat.id && seat.status === 'free';
      const disabled = !canSelect() || seat.status !== 'free';
      const state = [seat.status, mine, chosen, disabled].join();
      if (entry.state === state) continue;
      entry.state = state;
      const { button } = entry;
      button.className = 'seat ' + seat.status + (mine ? ' mine' : chosen ? ' selected' : '');
      button.disabled = disabled;
      button.setAttribute('aria-label', 'Место ' + seat.id + ', ' + (mine ? 'твоё' : SEAT_LABELS[seat.status]));
      button.setAttribute('aria-pressed', String(mine || chosen));
    }
    for (const status of Object.keys(SEAT_LABELS)) {
      setText($(status + '-count'), seats.length ? String(seats.filter(seat => seat.status === status).length) : '—');
    }
  }

  function paymentView() {
    const current = payment();
    if (!current) return { state: 'idle', text: '' };
    if (awaitingRefund()) {
      return { state: 'pending', text: 'Проверяем платёж. Если деньги списаны поздно, сервер их вернёт.' };
    }
    if (booking?.status !== 'held') return { state: 'idle', text: '' };
    const uncertain = current.state === 'uncertain';
    let text = uncertain ? 'Результат неизвестен, проверяем'
      : current.state === 'sending' ? 'Отправляем запрос оплаты…'
        : checkoutUrl ? 'Ожидаем оплату на странице оплаты в другой вкладке' : 'Ожидаем подтверждение оплаты';
    if (retryAllowed()) {
      text += (checkoutUrl
        ? '. Если платёж там отклонён или отменён, повтори запрос оплаты и оплати снова.'
        : '. Платёж мог не пройти.')
        + ' Повторный запрос безопасен: пока прежний платёж обрабатывается, сервер не спишет деньги второй раз.';
    }
    return { state: uncertain ? 'uncertain' : 'pending', text };
  }

  function ticketStatus() {
    if (!booking) return selected === null ? 'none' : 'selected';
    return booking.status === 'held' && payment() ? 'pending' : booking.status;
  }

  function renderSummary() {
    const status = booking?.status;
    const held = status === 'held';
    const expiring = held && remainingMs() <= 0;
    const ticket = ticketStatus();
    $('ticket').dataset.status = ticket;
    setText($('ticket-status'), (demo ? 'ДЕМО · ' : '') + TICKET_LABELS[ticket]);
    setText($('seat-number'), String(booking?.seat_id ?? selected ?? '—'));
    setText($('total'), (booking || selected !== null ? PRICE : 0) + ' TJS');

    $('booking-details').hidden = !booking;
    setText($('booking-status'), expiring ? 'Проверяем статус брони' : BOOKING_LABELS[status] || '');
    setText($('booking-id'), booking ? (demo ? 'Демо ID: ' : 'ID: ') + booking.id : '');

    const view = paymentView();
    $('payment-state').dataset.state = view.state;
    $('payment-state').hidden = view.state === 'idle';
    setText($('payment-state'), view.text);

    $('reserve').hidden = Boolean(booking);
    $('reserve').disabled = busy || !online || restoring() || selected === null || seatStatus(selected) !== 'free';
    setLabel($('reserve'), busy && !booking ? 'Бронируем… ' : 'Забронировать ');
    $('pay').hidden = !held;
    $('pay').disabled = !payable() || Boolean(payment());
    setLabel($('pay'), demo ? 'Оплата недоступна в демо ' : payment() ? 'Обработка платежа… ' : 'Перейти к оплате ');
    const link = $('checkout-link');
    link.hidden = !(checkoutUrl && held && payment() && !expiring);
    if (!link.hidden) link.href = checkoutPage(booking.id);
    $('pay-retry').hidden = !retryAllowed();
    $('pay-retry').disabled = !payable();
    $('new-selection').hidden = !booking || held;

    const text = [notice.text, connectionError].filter(Boolean).join(' ');
    setText($('notice'), text || (booking ? '' : 'Выбери свободное место на схеме.'));
    $('notice').className = 'notice ' + (connectionError ? 'error' : notice.type);
    renderTimer();
  }

  function renderTimer() {
    if (!booking) return;
    const held = booking.status === 'held';
    const seconds = Math.max(0, Math.ceil(remainingMs() / 1000));
    const clock = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
    setText($('timer'), held ? clock : booking.status === 'paid' ? '✓' : '—');
    const total = record?.holdMs || holdSeconds * 1000;
    $('timer-bar').style.width = (held ? Math.min(100, Math.max(0, remainingMs() / total * 100)) : 0) + '%';
  }

  let connectionState = '';
  function renderConnection() {
    const state = demo ? 'demo' : online ? 'live' : 'offline';
    if (state === connectionState) return;
    connectionState = state;
    $('connection').className = 'connection ' + state;
    const label = { demo: ' Демо', live: ' API онлайн', offline: ' API недоступен' }[state];
    $('connection').replaceChildren(doc.createElement('span'), doc.createTextNode(label));
  }

  function snapshot() {
    return {
      seats: seats.map(seat => ({ ...seat })),
      selected,
      booking: booking && { ...booking },
      busy,
      online,
    };
  }

  function render() {
    renderConnection();
    renderSeats();
    renderSummary();
    try {
      win.LuminaTheatre?.update(snapshot());
    } catch (error) {
      console.warn('3D update failed:', error);
    }
  }

  // Time-driven changes: the countdown reaching zero and the retry button appearing.
  function tick() {
    const expiring = booking?.status === 'held' && remainingMs() <= 0;
    const key = [expiring, retryAllowed(), awaitingRefund()].join();
    if (key === timeKey) return renderTimer();
    timeKey = key;
    render();
    if (expiring) void bookingPoller.run();
  }

  const onVisibility = () => {
    if (visible()) void refresh();
    else {
      seatsPoller.cancel();
      bookingPoller.cancel();
    }
  };

  $('reserve').addEventListener('click', reserve);
  $('pay').addEventListener('click', pay);
  $('pay-retry').addEventListener('click', retryPayment);
  $('new-selection').addEventListener('click', newSelection);
  $('refresh').addEventListener('click', refresh);
  doc.addEventListener('visibilitychange', onVisibility);

  doc.body.dataset.mode = mode;
  setText($('mode-banner'), demo
    ? 'Демонстрационный режим: данные хранятся в браузере. Реальные брони и платежи не создаются.'
    : 'Режим API: места и статусы броней получаются с сервера.');
  $('mode-switch').href = demo ? '?mode=api' : '?mode=demo';
  setText($('mode-switch'), demo ? 'Подключить API' : 'Открыть демо');

  win.LuminaBooking = { chooseSeat, snapshot };
  const ticker = setInterval(tick, 500);
  render();
  void refresh();

  return {
    stop() {
      stopped = true;
      clearInterval(ticker);
      seatsPoller.cancel();
      bookingPoller.cancel();
      doc.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
