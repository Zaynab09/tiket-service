import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
const V=(x,y,z)=>new THREE.Vector3(x,y,z);
const clamp=THREE.MathUtils.clamp;
// Shared palette; style.css declares the same values as custom properties.
const PAL={bg:'#0A0812',deep:'#241636',violet:'#9167E8',gold:'#D9B477',text:'#F2EBFF'};
// Semicircular stage: flat side against the back wall, curved edge facing the hall.
const STAGE={z:-8.8,r:8.2};
const AISLE=.62;
// Intro camera keyframes: far view, approach, flight over the rows, look at the stage.
const HERO={
 wide:{pos:[[9,9.5,25],[4.5,8.2,17],[-3,5.8,9.5],[0,3.9,4.6]],look:[[-3.2,2.2,-2],[-.6,1.8,-2.5],[.6,1.7,-4.5],[0,3.1,-8.5]]},
 tall:{pos:[[3.5,11,31],[2,9,21],[-1.6,6.4,12],[0,4.6,7.5]],look:[[0,-1.2,-1],[0,.6,-3],[0,1.8,-5],[0,3,-8.5]]}
};
function material(color,roughness=.7,metalness=.05,emissive=0,emissiveIntensity=0){return new THREE.MeshStandardMaterial({color,roughness,metalness,emissive,emissiveIntensity})}
function textSprite(text,color=PAL.gold,size=0.6){
 const c=document.createElement('canvas');c.width=256;c.height=128;const ctx=c.getContext('2d');ctx.font='bold 62px Georgia';const measured=ctx.measureText(text).width;if(measured>238)ctx.font='bold '+Math.floor(62*238/measured)+'px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=color;ctx.fillText(text,128,64);
 const tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,transparent:true,depthWrite:false}));sprite.scale.set(size*2,size,1);return sprite;
}
function makeScene(){
 const scene=new THREE.Scene();scene.background=new THREE.Color(PAL.bg);scene.fog=new THREE.FogExp2(PAL.bg,.012);
 const mat={floor:material('#171022',.95),tier:material(PAL.deep,.8),gold:material('#b8945c',.35,.55,PAL.gold,.22),edge:material('#8f6fd0',.6,.1,PAL.violet,.75),wood:material('#3a2450',.8),stage:material('#3d2a58',.55,.08),wall:material('#130d1f',.95),panel:material(PAL.deep,.85),arm:material('#6a5290',.5,.25),frame:material('#1b1428',.5,.3),carpet:material('#4a2f78',.95,0,PAL.violet,.12)};
 const geo={box:new THREE.BoxGeometry(1,1,1),seat:new RoundedBoxGeometry(1,1,1,2,.12),cyl:new THREE.CylinderGeometry(1,1,1,64),sphere:new THREE.SphereGeometry(1,16,12)};
 function mesh(g,m,x,y,z,sx=1,sy=1,sz=1,parent=scene){const o=new THREE.Mesh(g,m);o.position.set(x,y,z);o.scale.set(sx,sy,sz);parent.add(o);return o;}
 function box(m,x,y,z,w,h,d,parent=scene){return mesh(geo.box,m,x,y,z,w,h,d,parent)}
 function cyl(m,x,y,z,w,h,d,parent=scene){return mesh(geo.cyl,m,x,y,z,w,h,d,parent)}
 function linePath(points,m,r=.035){const curve=new THREE.CatmullRomCurve3(points);const tube=new THREE.TubeGeometry(curve,Math.max(24,points.length*3),r,6,false);const o=new THREE.Mesh(tube,m);scene.add(o);return o;}
 // Platform, stage, stepped auditorium.
 box(mat.floor,0,-.42,3,24,.8,35);
 const half=(m,y,r,h)=>{const o=new THREE.Mesh(new THREE.CylinderGeometry(r,r,h,72,1,false,-Math.PI/2,Math.PI),m);o.position.set(0,y,STAGE.z);scene.add(o);return o};
 half(mat.wood,.02,STAGE.r,.38);half(mat.gold,.24,STAGE.r-.18,.09);half(mat.stage,.33,STAGE.r-.3,.19);
 // Gold rim and footlights follow the curved edge.
 for(const [r,y,t] of [[STAGE.r,.21,.05],[STAGE.r-.3,.44,.025]]){const rim=new THREE.Mesh(new THREE.TorusGeometry(r,t,8,96,Math.PI),mat.gold);rim.rotation.x=Math.PI/2;rim.position.set(0,y,STAGE.z);scene.add(rim)}
 for(let i=1;i<24;i++){const a=Math.PI*i/24;mesh(geo.sphere,mat.gold,Math.cos(a)*(STAGE.r-.14),.3,STAGE.z+Math.sin(a)*(STAGE.r-.14),.07,.07,.07)}
 for(let i=-6;i<=6;i++){const x=i*1.15,len=Math.sqrt((STAGE.r-.4)**2-x*x);box(mat.wood,x,.43,STAGE.z+len/2,.018,.008,len)}
 const stageTitle=textSprite('СЦЕНА',PAL.gold,.8);stageTitle.position.set(0,.85,-2.6);scene.add(stageTitle);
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
  // Central aisle: carpet with gold borders between seats 5 and 6 of every row.
  const za=z0+bow(0)+.65;box(mat.carpet,0,y+.012,za,1.16,.024,1.28);
  for(const x of [-.6,.6])box(mat.gold,x,y+.03,za,.045,.02,1.28);
  // Side stair markers.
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
 const word=textSprite('L U M I N A','#f5dbb0',1).material.map;const stageMark=new THREE.Mesh(new THREE.PlaneGeometry(5.7,2.85),new THREE.MeshBasicMaterial({map:word,transparent:true,depthWrite:false}));stageMark.position.set(0,4.2,-8.3);scene.add(stageMark);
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
 scene.add(new THREE.HemisphereLight(PAL.text,PAL.deep,1.9));
 const key=new THREE.DirectionalLight('#ffe2b4',1.7);key.position.set(-6,10,2);scene.add(key);
 const fill=new THREE.DirectionalLight(PAL.violet,2.2);fill.position.set(8,7,10);scene.add(fill);
 const warm=new THREE.PointLight(PAL.gold,95,22,1.7);warm.position.set(0,5,-3);scene.add(warm);
 const purple=new THREE.PointLight(PAL.violet,80,22,1.7);purple.position.set(0,5,8);scene.add(purple);
 const chairs=new Map(),pick=[];
 const palettes={
  free:material(PAL.violet),held:material('#c4603f'),sold:material('#3a3442'),missing:material('#4a3d63'),
  selected:material('#ffd98f'),mine:material('#35c592'),hover:material('#c3a6ff')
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
  const id=row*10+col+1,side=col<5?-1:1,group=new THREE.Group(),x=(col-4.5)*(1.26+row*.023)+side*AISLE;
  group.position.set(x,row*.23+.03,.25+row*1.27+bow(x)+.65);group.rotation.y=x*.025;group.updateMatrix();scene.add(group);
  specs.forEach((spec,i)=>{const [g,m,px,py,pz,sx,sy,sz,rx,selectable]=spec;dummy.position.set(px,py,pz);dummy.scale.set(sx,sy,sz);dummy.rotation.set(rx,0,0);dummy.updateMatrix();matrix.multiplyMatrices(group.matrix,dummy.matrix);instances[i].setMatrixAt(id-1,matrix);if(selectable)instances[i].setColorAt(id-1,palettes.free.color)});
  chairs.set(id,{group,material:'free'});
 }
 for(const instance of instances){instance.instanceMatrix.needsUpdate=true;if(instance.instanceColor)instance.instanceColor.needsUpdate=true;instance.computeBoundingSphere()}
 return {scene,chairs,pick,palettes,markers:makeMarkers(scene)};
}
// Selection glow, number badge and hover ring; one set, moved between chairs.
function makeMarkers(scene){
 const root=new THREE.Group();scene.add(root);
 const glowCanvas=document.createElement('canvas');glowCanvas.width=glowCanvas.height=128;
 const g=glowCanvas.getContext('2d'),gradient=g.createRadialGradient(64,64,4,64,64,63);
 gradient.addColorStop(0,'rgba(255,220,150,.95)');gradient.addColorStop(.45,'rgba(217,180,119,.4)');gradient.addColorStop(1,'rgba(217,180,119,0)');g.fillStyle=gradient;g.fillRect(0,0,128,128);
 const glow=new THREE.CanvasTexture(glowCanvas);glow.colorSpace=THREE.SRGBColorSpace;
 const halo=new THREE.Sprite(new THREE.SpriteMaterial({map:glow,transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,opacity:.7}));halo.scale.set(2.7,2.7,1);
 const badgeCanvas=document.createElement('canvas');badgeCanvas.width=160;badgeCanvas.height=96;
 const badgeTexture=new THREE.CanvasTexture(badgeCanvas);badgeTexture.colorSpace=THREE.SRGBColorSpace;
 const badge=new THREE.Sprite(new THREE.SpriteMaterial({map:badgeTexture,transparent:true,depthTest:false,depthWrite:false,sizeAttenuation:false,toneMapped:false,fog:false}));badge.scale.set(.085,.051,1);badge.center.set(.5,0);badge.renderOrder=10;
 const ringGeometry=new THREE.TorusGeometry(.72,.045,8,48);
 const flat=color=>{const o=new THREE.Mesh(ringGeometry,new THREE.MeshBasicMaterial({color,toneMapped:false}));o.rotation.x=Math.PI/2;return o};
 const ring=flat(PAL.gold),hoverRing=flat(PAL.text);
 const light=new THREE.PointLight(PAL.gold,0,4,1.6);
 root.add(halo,badge,ring,hoverRing,light);
 halo.visible=badge.visible=ring.visible=hoverRing.visible=false;
 let shown='';
 function select(chair,id,mine){
  halo.visible=badge.visible=ring.visible=Boolean(chair);light.intensity=chair?7:0;
  if(!chair)return;
  const p=chair.group.position;halo.position.set(p.x,p.y+.9,p.z);badge.position.set(p.x,p.y+1.75,p.z);ring.position.set(p.x,p.y+.1,p.z);light.position.set(p.x,p.y+1.9,p.z);
  const color=mine?'#35c592':PAL.gold;ring.material.color.set(color);
  if(shown===id+color)return;shown=id+color;
  const ctx=badgeCanvas.getContext('2d');ctx.clearRect(0,0,160,96);ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(12,4,136,68,22);ctx.fill();ctx.beginPath();ctx.moveTo(66,70);ctx.lineTo(80,92);ctx.lineTo(94,70);ctx.fill();
  ctx.fillStyle=PAL.bg;ctx.font='bold 48px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(id),80,40);badgeTexture.needsUpdate=true;
 }
 function hover(chair){hoverRing.visible=Boolean(chair);if(chair){const p=chair.group.position;hoverRing.position.set(p.x,p.y+.14,p.z)}}
 return {root,select,hover};
}
function rendererFor(canvas){
 const r=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'high-performance'});r.outputColorSpace=THREE.SRGBColorSpace;r.toneMapping=THREE.ACESFilmicToneMapping;r.toneMappingExposure=1.05;return r;
}
// Cap device pixel ratio and total pixel count, so full-screen canvases stay cheap.
function fit(renderer,camera,canvas){const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return false;renderer.setPixelRatio(Math.min(devicePixelRatio||1,1.6,Math.max(1,Math.sqrt(2.8e6/(w*h)))));renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();return true;}
export function initTheatre(){
 const $=id=>document.getElementById(id);
 const map=$('map-2d'),view=$('theatre-view'),canvas=$('theatre-canvas'),introCanvas=$('intro-canvas'),intro=$('intro'),sticky=intro.querySelector('.intro-sticky'),label=$('theatre-label');
 let data=window.LuminaBooking.snapshot(),mode='3d',ready=false,renderer,introRenderer,model,controls,camera,heroCamera;
 let frame=0,lastTime=0,dirtyHero=true,dirtyHall=true,heroVisible=true,hallVisible=false,lastRendered='',progress=0;
 let tween=null,zoomGoal=null,entered=false,userMoved=false,hoverId=null,armed=false,press=null,stateKey='';
 const pointers=new Set();
 function invalidate(){if(ready&&!frame)frame=requestAnimationFrame(tick)}
 let tick=()=>{};
 function switchView(next){
  mode=next;view.hidden=mode==='2d';map.hidden=mode!=='2d';
  for(const [id,m] of [['view-3d','3d'],['view-2d','2d']]){$(id).classList.toggle('active',mode===m);$(id).setAttribute('aria-pressed',String(mode===m))}
  if(mode==='3d'&&ready){fit(renderer,camera,canvas);dirtyHall=true;invalidate()}
 }
 $('view-3d').addEventListener('click',()=>switchView('3d'));$('view-2d').addEventListener('click',()=>switchView('2d'));
 // No WebGL or a lost context: keep the page usable with the 2D map and a CSS backdrop.
 function fallback(){
  ready=false;cancelAnimationFrame(frame);frame=0;controls?.dispose();
  switchView('2d');$('view-3d').disabled=true;$('hall-help').textContent='3D недоступно на этом устройстве. Выбирай место на схеме 2D.';
  introCanvas.hidden=true;document.body.classList.add('no-webgl');intro.classList.remove('past','finale');intro.style.removeProperty('--p');
  window.LuminaTheatre={update(){},seatScreenPosition:()=>null};
 }
 const status=id=>data.seats.find(s=>s.id===id)?.status;
 const myBooking=()=>['held','paid'].includes(data.booking?.status)?data.booking.seat_id:null;
 function caption(){
  if(hoverId){const word=hoverId===myBooking()?'твоё место':hoverId===data.selected?'выбрано':({free:'свободно',held:'забронировано',sold:'продано'}[status(hoverId)]||'недоступно');return 'Место '+hoverId+' · '+word}
  return myBooking()?'Твоё место '+myBooking():data.selected?'Выбрано место '+data.selected:'Выбери кресло';
 }
 try{
  if(!document.createElement('canvas').getContext('webgl2'))throw new Error('WebGL2 is not available');
  model=makeScene();renderer=rendererFor(canvas);introRenderer=rendererFor(introCanvas);
  const scene=model.scene;
  camera=new THREE.PerspectiveCamera(42,1,.15,130);heroCamera=new THREE.PerspectiveCamera(44,1,.1,130);
  controls=new OrbitControls(camera,canvas);controls.enableDamping=!reduced;controls.enablePan=false;controls.minDistance=8;controls.maxDistance=60;controls.minPolarAngle=.08;controls.maxPolarAngle=1.29;controls.minAzimuthAngle=-Math.PI*.43;controls.maxAzimuthAngle=Math.PI*.43;
  // OrbitControls sets "none"; keep vertical swipes scrolling the page.
  canvas.style.touchAction='pan-y';
  const home=V(0,1,2.2);controls.target.copy(home);
  // Corners of every chair's bounding box, relative to the look-at point.
  const corners=[];
  for(const chair of model.chairs.values())for(const x of [-.57,.57])for(const y of [0,1.48])for(const z of [-.45,.56])corners.push(new THREE.Vector3(x,y,z).applyMatrix4(chair.group.matrix).sub(home));
  // Default view: the closest distance at which all corners stay inside the canvas with a pixel margin.
  function overview(){
   const w=Math.max(1,canvas.clientWidth),h=Math.max(1,canvas.clientHeight),dir=(w<h*1.05?V(0,.74,.67):V(0,.64,.77)).normalize();
   const forward=dir.clone().negate(),right=forward.clone().cross(V(0,1,0)).normalize(),up=right.clone().cross(forward);
   const tanY=Math.tan(THREE.MathUtils.degToRad(camera.fov/2)),tanX=tanY*w/h,edge=12;
   let distance=28;
   for(const p of corners){const depth=p.dot(forward);distance=Math.max(distance,Math.abs(p.dot(right))/(tanX*(1-2*edge/w))-depth,Math.abs(p.dot(up))/(tanY*(1-2*edge/h))-depth)}
   controls.maxDistance=Math.max(60,distance);
   return home.clone().addScaledVector(dir,distance);
  }

  const curves=Object.fromEntries(Object.entries(HERO).map(([name,set])=>[name,{pos:new THREE.CatmullRomCurve3(set.pos.map(p=>V(...p))),look:new THREE.CatmullRomCurve3(set.look.map(p=>V(...p)))}]));
  const look=new THREE.Vector3();
  function scrollProgress(){if(reduced)return 0;const r=intro.getBoundingClientRect(),range=r.height-sticky.offsetHeight;return range>1?clamp(-r.top/range,0,1):0}
  function introUi(){intro.style.setProperty('--p',progress.toFixed(3));intro.classList.toggle('past',progress>.42);intro.classList.toggle('finale',progress>.74)}
  function renderHero(){
   const c=curves[heroCamera.aspect<1?'tall':'wide'];c.pos.getPoint(progress,heroCamera.position);c.look.getPoint(progress,look);heroCamera.lookAt(look);
   model.markers.root.visible=false;introRenderer.render(scene,heroCamera);model.markers.root.visible=true;lastRendered='hero';
  }
  function renderHall(){renderer.render(scene,camera);lastRendered='hall'}
  // Single on-demand loop: runs only while something moves or a canvas is stale.
  tick=now=>{
   frame=0;const dt=lastTime?clamp((now-lastTime)/1000,0,.25):1/60;lastTime=now;let more=false;
   if(heroVisible){
    const goal=scrollProgress(),diff=goal-progress;
    if(diff!==0){progress=reduced||Math.abs(diff)<.001?goal:progress+diff*(1-Math.exp(-dt*6));dirtyHero=true;introUi();if(progress!==goal)more=true}
   }
   const hallOn=hallVisible&&mode==='3d';
   if(hallOn){
    if(tween){
     tween.time+=dt;let p=clamp(tween.time/tween.duration,0,1);p=p*p*(3-2*p);
     camera.position.lerpVectors(tween.from,tween.to,p);controls.target.lerpVectors(tween.fromTarget,tween.toTarget,p);camera.lookAt(controls.target);dirtyHall=true;
     if(p<1)more=true;else{tween=null;controls.update()}
    }else{
     if(zoomGoal!==null){
      const offset=camera.position.clone().sub(controls.target),length=offset.length();
      let next=length+(zoomGoal-length)*(1-Math.exp(-dt*12));if(Math.abs(zoomGoal-next)<.02){next=zoomGoal;zoomGoal=null}else more=true;
      camera.position.copy(controls.target).add(offset.setLength(next));dirtyHall=true;
     }
     // Exponential damping, independent of the frame rate.
     if(controls.enableDamping)controls.dampingFactor=1-Math.exp(-dt*12);
     if(controls.update()){dirtyHall=true;more=true}
    }
   }
   // At most one canvas per frame; alternate when both are stale.
   const heroDue=dirtyHero&&heroVisible,hallDue=dirtyHall&&hallOn;
   if(heroDue&&!(hallDue&&lastRendered==='hero')){renderHero();dirtyHero=false;if(hallDue)more=true}
   else if(hallDue){renderHall();dirtyHall=false;if(heroDue)more=true}
   if(more)invalidate();else lastTime=0;
  };
  // Stop residual damping before a programmatic camera move.
  function settle(){const damping=controls.enableDamping;controls.enableDamping=false;controls.update();controls.enableDamping=damping}
  function animateTo(to,toTarget,duration=.8){
   settle();zoomGoal=null;
   if(reduced){tween=null;camera.position.copy(to);controls.target.copy(toTarget);controls.update();dirtyHall=true}
   else tween={from:camera.position.clone(),fromTarget:controls.target.clone(),to:to.clone(),toTarget:toTarget.clone(),time:0,duration};
   invalidate();
  }
  function zoom(factor){
   const current=zoomGoal??camera.position.distanceTo(controls.target);tween=null;userMoved=true;zoomGoal=clamp(current*factor,controls.minDistance,controls.maxDistance);
   if(reduced){const offset=camera.position.clone().sub(controls.target).setLength(zoomGoal);camera.position.copy(controls.target).add(offset);zoomGoal=null;dirtyHall=true}
   invalidate();
  }
  controls.addEventListener('start',()=>{tween=null;zoomGoal=null;userMoved=true});
  controls.addEventListener('change',()=>{dirtyHall=true;invalidate()});
  $('reset-camera').addEventListener('click',()=>{userMoved=false;animateTo(overview(),home,.7)});
  $('zoom-in').addEventListener('click',()=>zoom(.8));$('zoom-out').addEventListener('click',()=>zoom(1.25));
  // Wheel zooms only after a click on the hall or with Ctrl; otherwise the page scrolls.
  view.addEventListener('wheel',e=>{
   e.stopPropagation();if(!(armed||e.ctrlKey||e.metaKey))return;
   e.preventDefault();const delta=e.deltaY*(e.deltaMode===1?32:e.deltaMode===2?400:1);zoom(Math.exp(clamp(delta*(e.ctrlKey?.01:.0012),-.3,.3)));
  },{capture:true,passive:false});
  view.addEventListener('pointerleave',()=>armed=false);
  document.addEventListener('pointerdown',e=>{if(!view.contains(e.target))armed=false},true);

  const ray=new THREE.Raycaster(),pointer=new THREE.Vector2();
  function idAt(x,y){pointer.set(x,y);ray.setFromCamera(pointer,camera);const result=ray.intersectObjects(model.pick,false)[0];return result?.instanceId==null?null:result.instanceId+1}
  function hit(e){const r=canvas.getBoundingClientRect();return idAt((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1)}
  function paint(id){
   const chair=model.chairs.get(id);if(!chair)return;const key=chair.material,color=id===hoverId&&key==='free'&&data.online?model.palettes.hover.color:model.palettes[key].color;
   for(const m of model.pick){m.setColorAt(id-1,color);m.instanceColor.needsUpdate=true}
  }
  function setHover(id){
   if(id===hoverId)return;const old=hoverId;hoverId=id;if(old)paint(old);if(id)paint(id);
   model.markers.hover(id&&id!==data.selected?model.chairs.get(id):null);
   label.textContent=caption();canvas.style.cursor=id&&status(id)==='free'&&data.online?'pointer':'';
   dirtyHall=true;invalidate();
  }
  function choose(id){
   if(!id)return;window.LuminaBooking.chooseSeat(id);
   if(window.LuminaBooking.snapshot().selected!==id||myBooking())return;
   model.markers.hover(null);
   // Narrow screens keep the whole hall in view; wider ones lean towards the chosen chair.
   if(camera.aspect<1.05)return;
   const target=controls.target.clone().lerp(model.chairs.get(id).group.position,.3),offset=camera.position.clone().sub(controls.target);userMoved=true;
   animateTo(target.clone().add(offset.multiplyScalar(.95).clampLength(controls.minDistance,controls.maxDistance)),target,.65);
  }
  canvas.addEventListener('pointerdown',e=>{pointers.add(e.pointerId);if(e.pointerType==='mouse')armed=true;press=pointers.size===1&&e.button===0?{id:e.pointerId,x:e.clientX,y:e.clientY,moved:false}:null});
  canvas.addEventListener('pointermove',e=>{
   if(press&&e.pointerId===press.id&&Math.hypot(e.clientX-press.x,e.clientY-press.y)>(e.pointerType==='mouse'?5:9))press.moved=true;
   if(!pointers.size&&e.pointerType==='mouse')setHover(hit(e));
  });
  canvas.addEventListener('pointerup',e=>{pointers.delete(e.pointerId);if(press&&press.id===e.pointerId&&!press.moved)choose(hit(e));press=null});
  for(const type of ['pointercancel','lostpointercapture'])canvas.addEventListener(type,e=>{pointers.delete(e.pointerId);if(press?.id===e.pointerId)press=null});
  canvas.addEventListener('pointerleave',()=>setHover(null));

  const spot=new THREE.Vector3();
  window.LuminaTheatre={
   update(next){
    data=next;const mine=myBooking();
    const state=next.seats.map(s=>s.id+':'+s.status).join(',')+'|'+next.selected+'|'+mine+'|'+next.booking?.status+'|'+next.online;
    if(state===stateKey)return;stateKey=state;
    const lookup=new Map(next.seats.map(s=>[s.id,s.status]));
    for(const [id,chair] of model.chairs){const s=lookup.get(id)||'missing';chair.material=id===mine?'mine':id===next.selected&&s==='free'?'selected':s;paint(id)}
    const marked=mine??(next.selected&&lookup.get(next.selected)==='free'?next.selected:null);
    model.markers.select(model.chairs.get(marked),marked,Boolean(mine));
    label.textContent=caption();if(next.seats.some(s=>s.id>100))$('hall-help').textContent='В 3D показаны первые 100 мест. Для остальных используй 2D.';
    dirtyHero=dirtyHall=true;invalidate();
   },
   // CSS viewport coordinates of a point on the chair that a click resolves to this seat.
   seatScreenPosition(id){
    const chair=model.chairs.get(id);if(!ready||mode!=='3d'||!chair)return null;
    const r=canvas.getBoundingClientRect();if(!r.width)return null;camera.updateMatrixWorld();
    let first=null;
    for(const [x,y,z] of [[0,1.3,.5],[0,1.05,.5],[0,.6,0],[0,1.42,.4],[.3,1.2,.5],[-.3,1.2,.5]]){
     spot.set(x,y,z).applyMatrix4(chair.group.matrix).project(camera);
     if(Math.abs(spot.x)>1||Math.abs(spot.y)>1||spot.z>1)continue;
     const point={x:r.left+(spot.x+1)/2*r.width,y:r.top+(1-spot.y)/2*r.height};
     if(idAt(spot.x,spot.y)===id)return point;
     first??=point;
    }
    return first;
   }
  };
  function resize(){
   if(!ready)return;
   if(fit(introRenderer,heroCamera,introCanvas)){heroCamera.fov=heroCamera.aspect<1?56:44;heroCamera.updateProjectionMatrix();dirtyHero=true}
   if(fit(renderer,camera,canvas)){if(!userMoved&&!tween){camera.position.copy(overview());controls.target.copy(home);controls.update()}dirtyHall=true}
   invalidate();
  }
  ready=true;camera.position.copy(overview());controls.update();
  window.LuminaTheatre.update(data);
  progress=scrollProgress();introUi();resize();
  const observer=new ResizeObserver(resize);observer.observe(view);observer.observe(sticky);
  new IntersectionObserver(entries=>{heroVisible=entries.at(-1).isIntersecting;if(heroVisible){dirtyHero=true;invalidate()}}).observe(intro);
  new IntersectionObserver(entries=>{
   const entry=entries.at(-1);hallVisible=entry.isIntersecting;if(!hallVisible)return;dirtyHall=true;
   if(!entered&&entry.intersectionRatio>=.24){entered=true;if(!reduced&&!userMoved){camera.position.copy(overview()).add(V(9,-4,1));controls.target.copy(home);camera.lookAt(home);animateTo(overview(),home,1.1)}}
   invalidate();
  },{threshold:[0,.25]}).observe(view);
  addEventListener('scroll',()=>{if(heroVisible)invalidate()},{passive:true});
  for(const c of [canvas,introCanvas])c.addEventListener('webglcontextlost',e=>{e.preventDefault();fallback()});
 }catch(error){console.warn('3D недоступно:',error.message);fallback();}
}
