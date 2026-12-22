import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
const V=(x,y,z)=>new THREE.Vector3(x,y,z);
const clamp=THREE.MathUtils.clamp;
const blend=THREE.MathUtils.lerp;
function material(color,roughness=.7,metalness=.05,emissive=0,emissiveIntensity=0){return new THREE.MeshStandardMaterial({color,roughness,metalness,emissive,emissiveIntensity})}
function textSprite(text,color='#c5a57d',size=0.6){
 const c=document.createElement('canvas');c.width=256;c.height=128;const ctx=c.getContext('2d');ctx.font='bold 62px Georgia';const measured=ctx.measureText(text).width;if(measured>238)ctx.font='bold '+Math.floor(62*238/measured)+'px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=color;ctx.fillText(text,128,64);
 const tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,transparent:true,depthWrite:false}));sprite.scale.set(size*2,size,1);return sprite;
}
function makeScene(){
 const scene=new THREE.Scene();scene.background=new THREE.Color('#110e18');scene.fog=new THREE.FogExp2('#17101f',.012);
 const mat={floor:material('#272131',.95),tier:material('#302638',.8),tierFront:material('#201a29'),gold:material('#bd9564',.35,.55,'#e6ae69',.26),edge:material('#ae7a55',.65,.1,'#f3b963',.65),wood:material('#5b3840',.8),stage:material('#5a454c',.55,.08),wall:material('#201626',.95),panel:material('#3c2b43',.85),arm:material('#71516d',.5,.25),frame:material('#241c29',.5,.3)};
 const geo={box:new THREE.BoxGeometry(1,1,1),seat:new RoundedBoxGeometry(1,1,1,2,.12),cyl:new THREE.CylinderGeometry(1,1,1,64),sphere:new THREE.SphereGeometry(1,16,12)};
 function mesh(g,m,x,y,z,sx=1,sy=1,sz=1,parent=scene){const o=new THREE.Mesh(g,m);o.position.set(x,y,z);o.scale.set(sx,sy,sz);parent.add(o);return o;}
 function box(m,x,y,z,w,h,d,parent=scene){return mesh(geo.box,m,x,y,z,w,h,d,parent)}
 function cyl(m,x,y,z,w,h,d,parent=scene){return mesh(geo.cyl,m,x,y,z,w,h,d,parent)}
 function linePath(points,m,r=.035){const curve=new THREE.CatmullRomCurve3(points);const tube=new THREE.TubeGeometry(curve,Math.max(24,points.length*3),r,6,false);const o=new THREE.Mesh(tube,m);scene.add(o);return o;}
 // Platform, stage, stepped auditorium.
 box(mat.floor,0,-.42,3,24,.8,35);
 cyl(mat.wood,0,.02,-4.2,8.6,.38,3.45);
 cyl(mat.gold,0,.24,-4.2,8.42,.09,3.3);
 cyl(mat.stage,0,.33,-4.2,8.3,.19,3.18);
 for(let i=-6;i<=6;i++)box(mat.wood,i*1.15,.432,-4.42,.018,.008,4.15);
 const stageTitle=textSprite('СЦЕНА','#e9cc9b',.8);stageTitle.position.set(0,.65,-3.3);scene.add(stageTitle);
 // Curved tiers. Front rail coordinates follow the bowed seating rows.
 function bow(x){return 1.12*(1-Math.min(1,(x/9.3)**2))}
 for(let row=0;row<10;row++){
  const z0=.25+row*1.27, y=row*.23, width=7.65+row*.16;
  const segments=36, vertices=[], indices=[];
  for(let i=0;i<=segments;i++){
   const x=-width+2*width*i/segments, z=z0+bow(x);
   vertices.push(x,y,z,x,y,z+1.30,x,-.03,z,x,-.03,z+1.30);
   if(i<segments){const a=i*4,b=a+4;indices.push(a,b,a+1,b,b+1,a+1,a+2,a,b+2,a,b,b+2,a+1,a+3,b+1,a+3,b+3,b+1)}
  }
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.setIndex(indices);g.computeVertexNormals();
  const sm=mat.tier.clone();sm.side=THREE.DoubleSide;
  scene.add(new THREE.Mesh(g,sm));
  const points=Array.from({length:21},(_,i)=>{const x=-width+i*width/10;return V(x,y+.017,z0+bow(x)+.025)});linePath(points,mat.edge,.027);
  // Side stair markers and row numbers.
  for(const x of [-width+.17,width-.17])box(mat.edge,x,y+.026,z0+bow(x)+.53,.17,.03,.47);
 }
 // Decorative facade stays behind the stage, leaving the hall unobstructed.
 box(mat.wall,0,4.8,-9.2,24,9.6,.55);
 for(let i=-5;i<=5;i++){
  const x=i*2.1;box(mat.panel,x,4.8,-8.88,1.87,9.2,.09);box(mat.gold,x-1.025,4.8,-8.76,.045,9.2,.045);
  if(Math.abs(i)>2){box(mat.edge,x,2.0,-8.72,.09,3.0,.06);box(mat.edge,x,6.9,-8.72,.09,3.0,.06)}
 }
 // A softly luminous architectural portal, layered with metallic rings.
 const backdrop=new THREE.Mesh(new THREE.CircleGeometry(3.68,96),material('#24152f',.7,.12,'#3a174e',.55));backdrop.position.set(0,4.2,-8.5);scene.add(backdrop);
 for(const [r,t,m,z] of [[3.72,.095,mat.gold,-8.43],[3.42,.025,mat.edge,-8.40],[2.9,.028,mat.gold,-8.38]]){
  const ring=new THREE.Mesh(new THREE.TorusGeometry(r,t,10,96),m);ring.position.set(0,4.2,z);scene.add(ring);
 }
 const stageMark=textSprite('L U M I N A','#f5dbb0',1.05);stageMark.position.set(0,4.35,-8.25);stageMark.scale.set(5.7,1.1,1);scene.add(stageMark);
 // Side wings, columns and sconces.
 for(const sign of [-1,1]){
  for(let j=0;j<4;j++){
   const z=-7+j*2.1,x=sign*(10.4+j*.12);
   const block=box(mat.wall,x,2.5,z,.7,5,2.0);block.rotation.y=sign*.12;
   cyl(mat.gold,x-sign*.38,2.45,z,.08,4.9,.08);
   mesh(geo.sphere,mat.edge,x-sign*.52,3.45,z,.15,.15,.15);
  }
  const led=Array.from({length:12},(_,i)=>V(sign*(8.1+i*.14),i*.22+.14,.8+i*1.2));linePath(led,mat.gold,.045);
 }
 scene.add(new THREE.HemisphereLight('#dec7ff','#6b4b67',2.25));
 const key=new THREE.DirectionalLight('#ffd6a0',2.1);key.position.set(-6,10,2);scene.add(key);
 const fill=new THREE.DirectionalLight('#bba3ff',2.25);fill.position.set(8,7,10);scene.add(fill);
 const warm=new THREE.PointLight('#ffba74',85,21,1.7);warm.position.set(0,5,-3);scene.add(warm);
 const purple=new THREE.PointLight('#ae78ff',55,20,1.7);purple.position.set(0,5,8);scene.add(purple);
 const chairs=new Map(),pick=[];
 const palettes={
  free:material('#765098',.88,.03),held:material('#ac7046',.8,.03),sold:material('#35303e',.9),missing:material('#292532',.95),
  selected:material('#dac18b',.52,.15,'#d9ac65',.17),mine:material('#4f987b',.65,.05,'#4dbe94',.18)
 };
 // Instanced geometry keeps the 100-seat model efficient on laptops and phones.
 const upholstery=material('#ffffff',.88,.03);
 const specs=[
  [geo.seat,upholstery,0,.48,0,.89,.20,.81,0,true],
  [geo.seat,upholstery,0,.94,.37,.94,.89,.22,-.10,true],
  [geo.seat,upholstery,0,1.30,.39,.78,.16,.26,0,true],
  [geo.box,mat.frame,-.48,.23,.10,.11,.46,.50,0,false],
  [geo.box,mat.frame,.48,.23,.10,.11,.46,.50,0,false],
  [geo.seat,mat.arm,-.49,.69,.04,.13,.15,.65,0,false],
  [geo.seat,mat.arm,.49,.69,.04,.13,.15,.65,0,false],
  [geo.box,mat.frame,0,.20,.07,.66,.13,.56,0,false]
 ];
 const instances=specs.map(([geometry,m,...rest])=>{const mesh=new THREE.InstancedMesh(geometry,m,100);scene.add(mesh);if(rest[7])pick.push(mesh);return mesh});
 const dummy=new THREE.Object3D(),matrix=new THREE.Matrix4();
 for(let row=0;row<10;row++)for(let col=0;col<10;col++){
  const id=row*10+col+1,side=col<5?-1:1,group=new THREE.Group(),x=(col-4.5)*(1.26+row*.023)+side*.48;
  group.position.set(x,row*.23+.03,.25+row*1.27+bow(x)+.65);group.rotation.y=-x*.025;group.updateMatrix();scene.add(group);
  specs.forEach((spec,i)=>{const [g,m,px,py,pz,sx,sy,sz,rx,selectable]=spec;dummy.position.set(px,py,pz);dummy.scale.set(sx,sy,sz);dummy.rotation.set(rx,0,0);dummy.updateMatrix();matrix.multiplyMatrices(group.matrix,dummy.matrix);instances[i].setMatrixAt(id-1,matrix);if(selectable)instances[i].setColorAt(id-1,palettes.free.color)});
  const plate=textSprite(String(id),'#e9d6f0',.24);plate.position.set(0,1.53,.19);plate.visible=false;group.add(plate);
  chairs.set(id,{group,plate,material:'free'});
 }
 for(const instance of instances){instance.instanceMatrix.needsUpdate=true;if(instance.instanceColor)instance.instanceColor.needsUpdate=true;instance.computeBoundingSphere()}
 return {scene,chairs,pick,palettes};
}
function rendererFor(canvas){
 const r=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'high-performance'});r.setPixelRatio(Math.min(devicePixelRatio||1,1.6));r.outputColorSpace=THREE.SRGBColorSpace;r.toneMapping=THREE.ACESFilmicToneMapping;r.toneMappingExposure=1.05;return r;
}
function fit(renderer,camera,canvas){const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return false;renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();return true;}
export function initTheatre(){
 const $=id=>document.getElementById(id);
 const map=$('map-2d'),view=$('theatre-view'),canvas=$('theatre-canvas'),introCanvas=$('intro-canvas');
 let data=window.LuminaBooking.snapshot(),mode='3d',introRenderer,renderer,model,controls,camera,heroCamera,ready=false,last='';let lastHover=null,tween=null,entered=false,frame=0,dragStart=null;let draw=()=>{};
 function switchView(modeNext){
  mode=modeNext;view.hidden=mode==='2d';map.hidden=mode!=='2d';$('view-3d').classList.toggle('active',mode==='3d');$('view-2d').classList.toggle('active',mode==='2d');$('view-3d').setAttribute('aria-pressed',String(mode==='3d'));$('view-2d').setAttribute('aria-pressed',String(mode==='2d'));
  if(mode==='3d'&&ready){fit(renderer,camera,canvas);draw();}
 }
 $('view-3d').addEventListener('click',()=>switchView('3d'));$('view-2d').addEventListener('click',()=>switchView('2d'));
 const fallback=()=>{switchView('2d');$('view-3d').disabled=true;$('hall-help').textContent='3D недоступно на этом устройстве. Выбирай место на схеме 2D.';introCanvas.hidden=true;};
 try{
  model=makeScene();renderer=rendererFor(canvas);introRenderer=rendererFor(introCanvas);
  camera=new THREE.PerspectiveCamera(42,1,.15,130);heroCamera=new THREE.PerspectiveCamera(44,1,.1,130);
  controls=new OrbitControls(camera,canvas);controls.enableDamping=false;controls.enablePan=false;controls.enableZoom=true;controls.minDistance=8;controls.maxDistance=60;controls.minPolarAngle=.08;controls.maxPolarAngle=1.29;controls.minAzimuthAngle=-Math.PI*.43;controls.maxAzimuthAngle=Math.PI*.43;controls.target.set(0,1.0,3.0);
  function overview(){const aspect=canvas.clientWidth/Math.max(1,canvas.clientHeight);return V(0,aspect<1?27:20,aspect<1?31:25)}
  camera.position.copy(overview());controls.update();
  ready=true;
  draw=()=>{if(!ready||mode!=='3d'||view.hidden)return;const r=view.getBoundingClientRect();if(r.bottom<0||r.top>innerHeight)return;renderer.render(model.scene,camera)};
  const scene=model.scene;
  function drawHero(){
   if(!ready)return;const el=$('intro');const bounds=el.getBoundingClientRect();if(bounds.bottom<0||bounds.top>innerHeight)return;const p=reduced?0:clamp(-bounds.top/(bounds.height*.85),0,1);
   const small=introCanvas.clientWidth<650;heroCamera.position.set(blend(small?2.0:7.5,0.0,p),blend(6.6,4.5,p),blend(21,13,p));
   heroCamera.lookAt(small?V(0,3,-4):V(-1.6,3,-4.5));introRenderer.render(scene,heroCamera);
  }
  function resize(){fit(renderer,camera,canvas);fit(introRenderer,heroCamera,introCanvas);draw();drawHero()}
  function schedule(){if(frame)return;frame=requestAnimationFrame(()=>{frame=0;draw();drawHero()})}
  controls.addEventListener('change',()=>{tween=null;schedule()});
  function animateTo(pos,target,duration=850){
   if(reduced){camera.position.copy(pos);controls.target.copy(target);controls.update();draw();return}
   tween={position:camera.position.clone(),target:controls.target.clone(),pos:pos.clone(),to:target.clone(),start:performance.now(),duration};
   const currentTween=tween;function step(now){const t=tween;if(!t||t!==currentTween)return;let p=clamp((now-t.start)/t.duration,0,1);p=p*p*(3-2*p);camera.position.lerpVectors(t.position,t.pos,p);controls.target.lerpVectors(t.target,t.to,p);camera.lookAt(controls.target);draw();if(p<1)requestAnimationFrame(step);else{tween=null;controls.update();}}
   requestAnimationFrame(step);
  }
  function reset(){animateTo(overview(),V(0,1,3),650)}
  $('reset-camera').addEventListener('click',reset);
  function zoom(f){const vec=camera.position.clone().sub(controls.target);vec.setLength(clamp(vec.length()*f,8,60));animateTo(controls.target.clone().add(vec),controls.target.clone(),350)}
  $('zoom-in').addEventListener('click',()=>zoom(.80));$('zoom-out').addEventListener('click',()=>zoom(1.25));
  const ray=new THREE.Raycaster(),pointer=new THREE.Vector2();
  function hit(event){const rect=canvas.getBoundingClientRect();pointer.set((event.clientX-rect.left)/rect.width*2-1,-(event.clientY-rect.top)/rect.height*2+1);ray.setFromCamera(pointer,camera);const result=ray.intersectObjects(model.pick,false)[0];return result?.instanceId==null?null:result.instanceId+1;}
  function choose(id){if(!id)return;const s=data.seats.find(s=>s.id===id);if(!data.online||data.busy||data.booking?.status==='held'||s?.status!=='free')return;window.LuminaBooking.chooseSeat(id);const chair=model.chairs.get(id);const target=chair.group.position.clone();target.y+=.6;
   const delta=camera.position.clone().sub(controls.target);delta.setLength(Math.min(delta.length(),23));animateTo(target.clone().add(delta),target,600);
  }
  canvas.addEventListener('pointerdown',e=>{dragStart={x:e.clientX,y:e.clientY};tween=null});
  canvas.addEventListener('pointerup',e=>{if(dragStart&&Math.hypot(e.clientX-dragStart.x,e.clientY-dragStart.y)<7)choose(hit(e));dragStart=null});
  canvas.addEventListener('pointercancel',()=>dragStart=null);
  canvas.addEventListener('pointermove',e=>{if(dragStart)return;const id=hit(e);if(id===lastHover)return;lastHover=id;const s=data.seats.find(s=>s.id===id);$('theatre-label').textContent=id?'Место '+id+' · '+({free:'свободно',held:'забронировано',sold:'продано'}[s?.status]||'недоступно'):data.selected?'Выбрано место '+data.selected:'Выбери кресло';canvas.style.cursor=s?.status==='free'&&data.online?'pointer':'grab';});
  canvas.addEventListener('pointerleave',()=>{lastHover=null;$('theatre-label').textContent=data.selected?'Выбрано место '+data.selected:'Выбери кресло'});
  window.LuminaTheatre={update(next){
   data=next;const state=next.seats.map(s=>s.id+':'+s.status).join(',')+'|'+next.selected+'|'+next.booking?.status+'|'+next.online;
   if(state===last)return;last=state;const lookup=new Map(next.seats.map(s=>[s.id,s.status]));for(const [id,c] of model.chairs){const status=lookup.get(id)||'missing';const key=id===next.booking?.seat_id&&['held','paid'].includes(next.booking?.status)?'mine':id===next.selected&&status==='free'?'selected':status;if(c.material!==key){c.material=key;for(const m of model.pick){m.setColorAt(id-1,model.palettes[key].color);m.instanceColor.needsUpdate=true}}c.plate.visible=id===next.selected;}
   $('theatre-label').textContent=data.selected?'Выбрано место '+data.selected:'Выбери кресло';if(next.seats.some(s=>s.id>100)){$('hall-help').textContent='В 3D показаны первые 100 мест. Для остальных используй 2D.'}schedule();
  }};
  window.LuminaTheatre.update(data);
  resize();
  new ResizeObserver(resize).observe(view);new ResizeObserver(resize).observe($('intro'));
  addEventListener('scroll',()=>{schedule()},{passive:true});
  new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)&&!entered){entered=true;if(!reduced){camera.position.set(8,11,23);controls.target.set(0,1,3);camera.lookAt(controls.target);animateTo(overview(),V(0,1,3),950);}}},{threshold:.24}).observe(view);
  for(const c of [canvas,introCanvas])c.addEventListener('webglcontextlost',e=>{e.preventDefault();fallback()});
 }catch(error){console.warn('3D недоступно:',error);fallback();}
}
