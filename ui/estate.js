// An articulated surveyor, a terraced hillside and a timber mill. One unit per block.
import * as T from './vendor/three/three.module.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';

export function estate(host) {
  host.innerHTML = '<div class="mill-stage"></div><div class="mill-tools"><button>Wave</button><button>Walk</button><button>Outfit</button><button>Mill</button><button>Lanterns</button><button>Portrait</button><button>Reset view</button><button>Pause</button></div><p role="status">Drag to orbit. Pinch to zoom. Select the surveyor, mill, trees or water.</p>';
  const stage = host.firstChild, status = host.lastChild;
  const scene = new T.Scene(), camera = new T.OrthographicCamera(-20,20,20,-20,.1,300);
  let renderer;
  try { renderer = new T.WebGLRenderer({alpha:true}); }
  catch { host.textContent = 'This interactive model needs WebGL 2. Enable hardware acceleration and reload.'; return () => {}; }
  stage.append(renderer.domElement);
  const controls = new OrbitControls(camera,renderer.domElement);
  controls.enablePan = false;
  controls.minZoom = .6; controls.maxZoom = 4; controls.maxPolarAngle = Math.PI*.49;
  const cube = new T.BoxGeometry(), palette = new Map();
  function group(parent,x,y,z,action) {
    const g = new T.Group(); parent.add(g); g.position.set(x,y,z); g.userData.action=action; return g;
  }
  function box(parent,color,x,y,z,w,h,d) {
    if (!palette.has(color)) palette.set(color,new T.MeshStandardMaterial({color}));
    const b = new T.Mesh(cube,palette.get(color));
    b.scale.set(w,h,d); b.position.set(x,y,z); parent.add(b); return b;
  }
  const light = new T.DirectionalLight(0xffe2b7,2.6);
  light.position.set(10,22,14);
  scene.add(light,new T.HemisphereLight(0xfff2fa,0x8b77be,1.8));
  const ground = group(scene,0,0,0,6), wood=0x69383b, trim=0xffcc73, slate=0x353452;
  for(let i=0;i<3;i++) box(ground,[0x504354,0x936650,0x80a959][i],0,i-2.5,0,34+i*2,1,22+i*2);
  const brook=group(ground,0,0,10,3);
  box(brook,0x328eae,0,.14,0,38,.32,6);
  const ripples=Array.from({length:24},(_,i)=>box(brook,0x89dcda,i*11%36-18,.33,i*7%5-2,1+i%3,.08,.18));
  for(let i=0;i<12;i++) box(ground,0xd9ae78,i-5,.18,2,1,.38,4);
  for(const x of [-16,15,-11]) {
    const tree=group(ground,x,0,x===-11?-9:-3,4);
    box(tree,wood,0,4,0,1.6,8,1.5);
    for(let i=0;i<4;i++) box(tree,[0x964e73,0xd97394,0xffa3aa,0xffc0af][i],i%2,7+i*1.65,0,8-i*1.6,2,7-i);
  }
  const mill=group(ground,7,0,-3,3);
  box(mill,0xe5b987,0,4,0,9,8,8);
  for(const x of [-4,0,4]) box(mill,wood,x,4,4, .65,8.5,.6);
  for(const y of [1,5,8]) box(mill,wood,0,y,4,9.5,.5,.7);
  for(let i=0;i<6;i++) box(mill,i%2?0x443852:slate,0,8+i*.88,0,12-i*2,1,11);
  const lamps=group(mill,0,0,4.1,4);
  for(const x of [-2,2]) for(const y of [2.5,6.5]) {
    box(lamps,trim,x,y,0,2.2,1.9,.2);
    box(lamps,wood,x,y,.2,.21,2,.2);
  }
  const wheel=group(mill,3,3.7,5.5,3);
  for(let i=0;i<8;i++){
    const spoke=group(wheel,0,0,0); spoke.rotation.z=i*Math.PI/4;
    box(spoke,wood,0,2,0,.42,4,1);
    box(spoke,0xb96c43,0,3.8,0,3,.7,2);
  }
  box(wheel,trim,0,0,1,1.5,1.5,.6);
  const hero=group(scene,-7,0,4,0), hair=0x48263a, skin=0xf1ab79, coat=0x24647b;
  const arms=[], legs=[];
  for(const side of [-1,1]){
    const leg=group(hero,side*1.13,4,0,1); legs.push(leg);
    box(leg,slate,0,-1.8,0,2,3.6,2);
    box(leg,wood,0,-3.35,.35,2.1,1.25,2.9);
    const arm=group(hero,side*3,8,0,0); arms.push(arm);
    box(arm,coat,0,-1.45,0,1.6,3.4,2.2);
    box(arm,trim,0,-2.8,0,1.7,.5,2.3);
    box(arm,skin,0,-3.6,0,1.5,1.2,1.8);
  }
  const torso=group(hero,0,0,0,2);
  box(torso,coat,0,6,0,4.7,5,3);
  box(torso,wood,0,4.8,0,4.9,.8,3.2);
  box(torso,trim,0,4.8,1.7,1,.9,.3);
  box(torso,0xcf4641,0,8,0,5,1,3.5);
  for(let i=0;i<4;i++) box(torso,trim,1.7-i,7.65-i*.65,1.58,1,.8,.32);
  const head=group(hero,0,8.6,0,5);
  box(head,skin,0,2.2,0,5.6,4.8,4.7);
  box(head,hair,0,3,-1.5,6.4,5,3);
  box(head,hair,0,5,0,6.7,2.2,5.8);
  for(let i=0;i<7;i++){
    box(head,i%2?hair:0x743743,i-3,4.6,.5,1.04,1.7+((i*5)%4)*.7,4.5);
    box(head,hair,i-3,6+(i%3)*.45,-.5,1.1,1.1,4);
  }
  for(const side of [-1,1]){
    box(head,0xfff4df,side*1.5,2,2.37,1.4,.9,.16);
    box(head,0x23213b,side*1.35,2,2.49,.6,1,.15);
    box(head,hair,side*1.5,2.8,2.51,1.7,.34,.18).rotation.z=side*.22;
    box(head,skin,side*3,1.5,0,.7,1.3,1);
  }
  box(head,wood,.25,.77,2.39,1.45,.24,.16).rotation.z=.12;
  const tool=group(arms[0],0,-3.6,1,0);
  box(tool,wood,0,0,0,.46,8,.48);
  box(tool,0xc3cdd7,0,-4,0,2.1,1.7,.55);
  box(tool,0x7989a2,0,-5,0,1.3,.6,.5);
  let time=0, last=0, pose='', turning=true, night=false, outfit=0, paused=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const buttons=[...host.querySelectorAll('button')];
  function frame(close=false){
    controls.target.set(close?-7:0,close?8:5.8,close?4:0);
    camera.position.copy(controls.target).add(new T.Vector3(close?8:24,close?6:22,55));
    camera.zoom=close?2.15:1; camera.updateProjectionMatrix(); controls.update();
  }
  frame();
  function action(i){
    if(i<2){pose=pose===buttons[i].textContent?'':buttons[i].textContent;paused=false;}
    if(i===2) palette.get(coat).color.set([coat,0x9e3342,0x684ead,0x39784b][++outfit%4]);
    if(i===3){turning=!turning;if(turning) paused=false;}
    if(i===4){night=!night; light.intensity=night?.22:2.6; palette.get(trim).emissive.set(night?0xff8c27:0);stage.style.filter=night?'saturate(1.4)':'';}
    if(i===5||i===6)frame(i===5);
    if(i===7)paused=!paused;
    buttons[7].textContent=paused?'Play':'Pause';
    status.textContent=[pose||'At rest',pose||'At rest','Coat changed',turning?'Mill running':'Mill stopped',night?'Lanterns on':'Daylight','Character portrait','Full estate',paused?'Paused':'Playing'][i];
  }
  buttons.forEach((b,i)=>b.onclick=()=>action(i));
  buttons[7].textContent=paused?'Play':'Pause';
  const ray=new T.Raycaster(); let start;
  stage.onpointerdown=e=>{start=[e.clientX,e.clientY]};
  stage.onpointerup=e=>{
    if(!start||Math.hypot(e.clientX-start[0],e.clientY-start[1])>6)return;
    const r=stage.getBoundingClientRect();
    ray.setFromCamera({x:2*(e.clientX-r.left)/r.width-1,y:1-2*(e.clientY-r.top)/r.height},camera);
    let node=ray.intersectObjects(scene.children,true)[0]?.object;
    while(node&&node.userData.action==null)node=node.parent;
    if(node)action(node.userData.action);
  };
  const observer=new ResizeObserver(()=>{
    const w=stage.clientWidth,h=stage.clientHeight;if(!w||!h)return;
    const half=Math.max(14,24*h/w);
    Object.assign(camera,{top:half,bottom:-half,left:-half*w/h,right:half*w/h});
    camera.updateProjectionMatrix(); renderer.setSize(w,h);
  });
  observer.observe(stage);
  function draw(now){
    const dt=Math.min(.05,(now-last)/1000); last=now;
    if(!paused){
      time+=dt;
      if(turning)wheel.rotation.z-=dt*.76;
      const stride=pose==='Walk'?Math.sin(time*7)*.65:0;
      legs[0].rotation.x=stride;legs[1].rotation.x=-stride;
      arms[0].rotation.x=-stride;arms[1].rotation.x=stride;
      arms[1].rotation.z=pose==='Wave'?2.4+Math.sin(time*8)*.42:.1;
      head.rotation.y=Math.sin(time*1.5)*.16;
      hero.position.y=Math.abs(stride)*.5;
      ripples.forEach((b,i)=>b.position.x=(i*11+time*2)%36-18);
    }
    renderer.render(scene,camera);
  }
  const visible=new IntersectionObserver(([e])=>renderer.setAnimationLoop(e.isIntersecting?draw:null));
  visible.observe(stage);
  return ()=>{visible.disconnect();observer.disconnect();controls.dispose();renderer.setAnimationLoop(null);renderer.dispose();cube.dispose();palette.forEach(m=>m.dispose());};
}
