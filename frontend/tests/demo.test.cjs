const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
class Element{
 constructor(){this.children=[];this.style={setProperty(){}};this.dataset={};this.firstChild={textContent:''};this.classList={add(){}};this.listeners={};this.textContent='';}
 replaceChildren(){this.children=[]} append(e){this.children.push(e)} setAttribute(){} addEventListener(name,f){this.listeners[name]=f} querySelector(){return null}
}
const elements={};const document={getElementById(id){return elements[id]??=new Element()},createElement(){return new Element()},activeElement:null};
const state=new Map();
const ctx=vm.createContext({window:{LUMINA_CONFIG:{mode:'demo',holdSeconds:300}},location:{search:''},URLSearchParams,document,localStorage:{getItem:k=>state.get(k)||null,setItem:(k,v)=>state.set(k,v),removeItem:k=>state.delete(k)},Date,Math,console,crypto:require('node:crypto').webcrypto,setTimeout:()=>0,clearTimeout(){},setInterval(){},CSS:{escape:s=>s}});
vm.runInContext(fs.readFileSync(require('node:path').join(__dirname,'../app.js'),'utf8'),ctx);
(async()=>{
 await new Promise(r=>setImmediate(r));
 assert.equal(elements.seats.children.length,100);
 assert.equal(elements['free-count'].textContent,100);
 elements.seats.children[14].listeners.click();await elements.reserve.listeners.click();
 assert.equal(elements['seat-number'].textContent,15);
 assert.match(elements['booking-id'].textContent,/Демо ID/);
 assert.equal(elements.pay.disabled,true);
 assert.equal(elements['held-count'].textContent,1);
 let conflict=false;try{await vm.runInContext("request('/bookings','POST',{seat_id:15})",ctx)}catch(e){conflict=e.status===409}assert.equal(conflict,true);
 await vm.runInContext("booking.expires_at=new Date(Date.now()-1000).toISOString();mockBookings[booking.id].expires_at=booking.expires_at;refresh()",ctx);
 assert.equal(elements['booking-status'].textContent,'Бронь истекла');assert.equal(elements['free-count'].textContent,100);
 elements['new-selection'].listeners.click();await new Promise(r=>setImmediate(r));
 assert.equal(elements['seat-number'].textContent,'—');assert.equal(elements.seats.children[14].disabled,false);
 console.log('PASS demo: 100 seats, create booking, 409, timer/expiry, seat freed, payment disabled');
})().catch(e=>{console.error(e);process.exitCode=1});
