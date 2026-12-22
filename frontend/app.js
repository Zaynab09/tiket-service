'use strict';
const cfg = window.LUMINA_CONFIG || {};
const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'api' ? 'api' : params.get('mode') === 'demo' ? 'demo' : (cfg.mode === 'api' ? 'api' : 'demo');
const demo = mode === 'demo';
const base = String(cfg.apiBase || '').replace(/\/$/, '');
const $ = id => document.getElementById(id);
let seats = [], selected = null, booking = null, busy = false, online = false, paymentPending = false, refreshing = false, requestVersion = 0;
let message = '', messageType = '';
const storage = {get(k){try{return localStorage.getItem(k)}catch{return null}},set(k,v){try{localStorage.setItem(k,v)}catch{}},remove(k){try{localStorage.removeItem(k)}catch{}}};
const key = 'lumina:' + mode + ':' + base + ':booking';
let savedId = storage.get(key);
let mockBookings = {};
try{mockBookings = JSON.parse(storage.get('lumina:demo:bookings') || '{}') || {}}catch{}
const mockSave = () => storage.set('lumina:demo:bookings', JSON.stringify(mockBookings));
function expireMock(){let changed=false;for(const b of Object.values(mockBookings)){if(b.status==='held'&&Date.parse(b.expires_at)<=Date.now()){b.status='expired';changed=true}}if(changed)mockSave()}
function makeId(){if(globalThis.crypto?.randomUUID)return crypto.randomUUID();return 'demo-'+Date.now()+'-'+Math.random().toString(36).slice(2)}
async function mockRequest(path, method){
 expireMock();
 if(path==='/seats')return Array.from({length:100},(_,i)=>{const id=i+1;const b=Object.values(mockBookings).find(b=>b.seat_id===id&&['held','paid'].includes(b.status));return {id,status:b?.status==='paid'?'sold':b?'held':'free'}});
 if(path==='/bookings'&&method==='POST')throw new Error('Invalid demo call');
 const m=path.match(/^\/bookings\/([^/]+)(\/pay)?$/);
 if(m){const b=mockBookings[m[1]];if(!b)throw Object.assign(new Error('Бронь не найдена'),{status:404});if(m[2])throw new Error('Реальная оплата доступна после интеграции с Student 2.');return {...b}}
 throw new Error('Неизвестный маршрут');
}
async function request(path, method='GET', body){
 if(demo){if(path==='/bookings'&&method==='POST'){expireMock();const id=Number(body.seat_id);if(!Number.isInteger(id)||id<1||id>100)throw Object.assign(new Error('Место не найдено'),{status:404});if(Object.values(mockBookings).some(b=>b.seat_id===id&&['held','paid'].includes(b.status)))throw Object.assign(new Error('Место уже занято'),{status:409});const b={id:makeId(),seat_id:id,status:'held',expires_at:new Date(Date.now()+Number(cfg.holdSeconds||300)*1000).toISOString()};mockBookings[b.id]=b;mockSave();return {...b}}return mockRequest(path,method)}
 const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),30000);
 try{const res=await fetch(base+path,{method,headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,signal:controller.signal,cache:'no-store'});let data;try{data=await res.json()}catch{}
 if(!res.ok){const label={404:'Ресурс не найден или маршрут ещё не реализован',409:'Место занято либо бронь недоступна',401:'Доступ запрещён',503:'Сервис временно недоступен'}[res.status]||('Ошибка сервера: '+res.status);throw Object.assign(new Error(label),{status:res.status})}return data
 }catch(e){if(e.name==='AbortError')throw new Error('Сервер не ответил за 30 секунд. Проверь статус брони.');throw e}finally{clearTimeout(timeout)}
}
function setNotice(t,type=''){message=t;messageType=type;renderSummary()}
function chooseSeat(id){
 if(!online||busy||(booking&&booking.status==='held')||seats.find(s=>s.id===id)?.status!=='free')return;
 selected=id;if(booking){savedId=null;storage.remove(key)}booking=null;paymentPending=false;setNotice('Место '+id+' выбрано. Подтверди бронь.');renderSeats();
}
function snapshot(){return {seats,selected,booking,busy,online}}
function renderSeats(){
 const grid=$('seats');const focused=document.activeElement?.dataset?.seat;grid.replaceChildren();
 for(const seat of seats){const button=document.createElement('button');button.type='button';button.className='seat '+seat.status;button.dataset.seat=String(seat.id);button.textContent=seat.id;const mine=booking&&booking.seat_id===seat.id&&['held','paid'].includes(booking.status);if(mine)button.classList.add('mine');else if(seat.status==='free'&&selected===seat.id)button.classList.add('selected');button.disabled=!online||busy||Boolean(booking&&booking.status==='held')||seat.status!=='free';button.setAttribute('aria-label','Место '+seat.id+', '+({free:'свободно',held:'забронировано',sold:'продано'}[seat.status]||'недоступно'));button.setAttribute('aria-pressed',String(selected===seat.id));button.addEventListener('click',()=>chooseSeat(seat.id));grid.append(button)}
 for(const s of ['free','held','sold'])$(s+'-count').textContent=seats.filter(x=>x.status===s).length;
 window.LuminaTheatre?.update(snapshot());
 if(focused)grid.querySelector('[data-seat="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
}
function renderSummary(){
 const status=booking?.status, active=status==='held', finished=Boolean(booking&&!active);
 $('seat-number').textContent=booking?.seat_id??selected??'—';$('total').textContent=(selected!==null||booking?'100':'0')+' TJS';
 $('booking-details').hidden=!booking;$('booking-status').textContent=({held:paymentPending?'Ожидаем оплату':'Бронь активна',paid:'Оплачено',expired:'Бронь истекла',refunded:'Деньги возвращены'})[status]||'';
 $('booking-id').textContent=booking?(demo?'Демо ID: ':'ID: ')+booking.id:'';
 $('reserve').hidden=Boolean(booking);$('reserve').disabled=busy||!online||selected===null||seats.find(s=>s.id===selected)?.status!=='free';$('reserve').firstChild.textContent=busy&&!booking?'Бронируем… ':'Забронировать ';
 $('pay').hidden=!active;$('pay').disabled=busy||paymentPending||!online||demo||Date.parse(booking?.expires_at)<=Date.now();$('pay').firstChild.textContent=demo?'Оплата недоступна в демо ':paymentPending?'Обработка платежа… ':'Перейти к оплате ';
 $('new-selection').hidden=!finished;$('notice').textContent=message||'Выбери свободное место на схеме.';$('notice').className='notice '+messageType;
 updateTimer();
}
function updateTimer(){
 if(!booking)return;const active=booking.status==='held';const seconds=Math.max(0,Math.ceil((Date.parse(booking.expires_at)-Date.now())/1000));
 $('timer').textContent=active?String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0'):booking.status==='paid'?'✓':'—';
 $('timer-bar').style.width=(active?Math.min(100,seconds/Number(cfg.holdSeconds||300)*100):0)+'%';
 if(active&&seconds===0){$('pay').disabled=true}
}
function connection(ok){online=ok;$('connection').className='connection '+(ok?'live':'offline');$('connection').innerHTML='<span></span> '+(demo?'Демо':ok?'API онлайн':'API недоступен')}
async function refresh(){
 if(refreshing||busy)return;refreshing=true;const version=requestVersion;
 try{const data=await request('/seats');if(version!==requestVersion)return;if(!Array.isArray(data)||data.some(x=>!Number.isInteger(x.id)||!['free','held','sold'].includes(x.status)))throw new Error('API вернул неожиданный формат мест');seats=data;connection(true);
 if(savedId){try{const b=await request('/bookings/'+encodeURIComponent(savedId));if(version!==requestVersion)return;const old=booking?.status;booking=b;selected=b.seat_id;if(b.status!=='held')paymentPending=false;if(old!==b.status){const text={held:demo?'Демо-бронь активна.':'Бронь подтверждена сервером.',paid:'Оплата подтверждена сервером.',expired:'Время бронирования истекло. Выбери место заново.',refunded:'Деньги возвращены.'}[b.status];if(text){message=text;messageType=b.status==='paid'?'success':''}}}
 catch(e){if(e.status===404){storage.remove(key);savedId=null;booking=null;selected=null;paymentPending=false;message='Бронь больше не существует. Выбери новое место.';messageType=''}else throw e}}
 if(selected!==null&&!booking&&seats.find(s=>s.id===selected)?.status!=='free'){selected=null;message='Выбранное место больше не свободно.';messageType='error'}
 }catch(e){connection(false);message=demo?e.message:'Не удалось получить данные API. '+e.message;messageType='error'}
 finally{refreshing=false;renderSeats();renderSummary()}
}
$('reserve').addEventListener('click',async()=>{if(busy||selected===null||!online)return;busy=true;requestVersion++;renderSeats();renderSummary();try{booking=await request('/bookings','POST',{seat_id:selected});savedId=booking.id;storage.set(key,savedId);message=demo?'Демо-бронь создана. Реальные деньги не списываются.':'Место забронировано. Оплати до окончания таймера.';messageType='success'}catch(e){message=e.message;messageType='error';if(e.status===409)selected=null}finally{busy=false;renderSeats();renderSummary();await refresh()}});
$('pay').addEventListener('click',async()=>{if(demo||!booking||busy||paymentPending||booking.status!=='held'||Date.parse(booking.expires_at)<=Date.now())return;busy=true;requestVersion++;renderSummary();try{booking=await request('/bookings/'+encodeURIComponent(booking.id)+'/pay','POST');paymentPending=booking.status==='held';if(paymentPending){const pendingId=booking.id;setTimeout(()=>{if(booking?.id===pendingId&&paymentPending){paymentPending=false;renderSummary()}},10000)}message=paymentPending?'Запрос оплаты принят. Проверяем статус брони.':'Статус оплаты обновлён.';messageType='success'}catch(e){message=e.message+(e.status===404?' — Возможно, Student 2 ещё не подключил оплату.':'');messageType='error'}finally{busy=false;renderSummary();await refresh()}});
// The booking contract has no payment-status field. Permit an explicit retry after 10s;
// the backend must implement idempotency per the specification, including processing requests.

$('refresh').addEventListener('click',refresh);
$('new-selection').addEventListener('click',()=>{if(booking?.status==='held')return;booking=null;selected=null;savedId=null;paymentPending=false;storage.remove(key);setNotice('Выбери свободное место на схеме.');renderSeats();void refresh()});
$('mode-banner').textContent=demo?'Демонстрационный режим: данные хранятся в браузере. Реальные брони и платежи не создаются.':'Режим API: места и статус брони получаются из FastAPI. Оплата зависит от готовности платёжного модуля.';
$('mode-switch').href=demo?'?mode=api':'?mode=demo';$('mode-switch').textContent=demo?'Подключить API':'Открыть демо';
window.LuminaBooking={chooseSeat,snapshot};
connection(false);renderSummary();void refresh();setInterval(refresh,3000);setInterval(updateTimer,1000);
