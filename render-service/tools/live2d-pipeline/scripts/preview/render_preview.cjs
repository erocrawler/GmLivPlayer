// Preview renderer for a rebuilt Live2D bundle (runs on the render host next to player/ service/ fixed.js).
// env: MODEL (default Plana), DIST (bundle dir, default dist), MODE=video|stills, OUT (default frames),
//      STILLS (json, default stills.json), BG (canvas colour; use a bright one for the see-through / seam test)
// Poses are plain parameter maps; hand_wave / hand_wave_left are the stock motions.
const {chromium}=require('./service/node_modules/playwright-core'),fs=require('fs');
const MODEL=process.env.MODEL||'Plana',DIST=process.env.DIST||'dist',MODE=process.env.MODE||'video',OUT=process.env.OUT||'frames';
const BASE={ParamAngleX:0,ParamAngleY:0,ParamAngleZ:0,ParamBodyAngleX:0,ParamBodyAngleY:0,ParamBodyAngleZ:0,ParamBreath:0,ParamEyeLOpen:1,ParamEyeROpen:1};
// stills: name, pose overrides, optional motion started at frame 0 and number of steps to advance
const BGC=process.env.BG||'#283a54';
const STILLS=JSON.parse(fs.readFileSync(process.env.STILLS||'stills.json','utf8'));
(async()=>{
const b=await chromium.launch({args:['--no-sandbox','--use-gl=angle','--use-angle=gl-egl','--enable-gpu','--ignore-gpu-blocklist','--disable-gpu-sandbox']});
try{
const open=async()=>{const p=await b.newPage();
p.on('pageerror',e=>console.log(String(e).slice(0,200)));
await p.route('**/*',async r=>{
const f='player'+new URL(r.request().url()).pathname;
if(!fs.existsSync(f))return r.abort();
if(f.endsWith('render-live2d-layer.mjs'))return r.fulfill({contentType:'text/javascript',body:fs.readFileSync(f,'utf8').replace('lastPose = Object.fromEntries','for(let z=0;z<p.ids.length;z++){const id=p.ids[z];if(id in window.framePose)setTemp(z,window.framePose[id]);else if(/^ParamHair/.test(id))setTemp(z,0)} lastPose = Object.fromEntries')});
if(f.endsWith('mLkFVdhR.js'))return r.fulfill({contentType:'text/javascript',body:fs.readFileSync('fixed.js','utf8').replace('u.update(),n.viewport','u.update(),(()=>{for(const vs of u._model.drawables.vertexPositions)for(let i=0;i<vs.length;i++)vs[i]*=.75})(),n.viewport')});
if(f.endsWith('texture_00.png'))return r.fulfill({path:DIST+'/'+MODEL+'/'+MODEL+'.4096/texture_00.png'});
if(f.endsWith(MODEL+'.moc3'))return r.fulfill({path:DIST+'/'+MODEL+'/'+MODEL+'.moc3'});
return r.fulfill({path:f,...(f.endsWith('.mjs')?{contentType:'text/javascript'}:{})})});
await p.goto('http://127.0.0.1:29352/render-live2d-layer.html?model='+MODEL+'&res=1440&seed=1');
await p.waitForFunction(()=>window.ready||window.err,null,{timeout:12000});
return p};
let p=await open();
fs.mkdirSync(OUT,{recursive:true});
const shot=async(w,h,dx,dy,scale,q)=>p.evaluate(([w,h,dx,dy,scale,q,BGC])=>{
 let c=document.createElement('canvas');c.width=w;c.height=h;let ctx=c.getContext('2d');ctx.fillStyle=BGC;ctx.fillRect(0,0,w,h);
 const src=document.querySelector('canvas');ctx.drawImage(src,dx,dy,w*scale,w*scale*src.height/src.width);return c.toDataURL('image/jpeg',q).split(',')[1]},[w,h,dx,dy,scale,q,BGC]);
if(MODE==='video'){
 // 8 s @24 fps: rest 0.5 s, right wave, left wave, right elbow bent to 90 deg (0.82 of the 110 deg key)
 for(let i=0;i<192;i++){
  const t=i/24;
  const bq=Math.max(0,Math.min(1,(t-6.4)/0.9)),be=.5-.5*Math.cos(Math.PI*bq)*(1)+0;
  const bend=(t>=6.3)?0.82*(.5-.5*Math.cos(Math.PI*Math.min(1,(t-6.3)/0.9))):0;
  const pose=Object.assign({},BASE);
  if(bend>0){pose.ParamArmRElbow=bend}
  const img=await p.evaluate(([i,pose])=>{
   window.framePose=pose;
   if(i===12)window.startMotion('hand_wave',2);if(i===84)window.startMotion('hand_wave_left',2);
   window.stepLayer({mouth:0,dt:1/24});return 1},[i,pose]);
  fs.writeFileSync(OUT+'/'+String(i).padStart(3,'0')+'.jpg',Buffer.from(await shot(960,960,0,-118,1,.98),'base64'));
 }
}else{
 for(const s of STILLS){
  await p.close();p=await open();
  const pose=Object.assign({},BASE,s.pose||{});
  await p.evaluate(([pose,m])=>{window.framePose=pose;if(m)window.startMotion(m.name,2);return 1},[pose,s.motion||null]);
  for(let k=0;k<(s.steps||6);k++)await p.evaluate(()=>{window.stepLayer({mouth:0,dt:1/24});return 1});
  fs.writeFileSync(OUT+'/'+s.name+'.jpg',Buffer.from(await shot(1440,1440,0,-177,1,.97),'base64'));
 }
}
await p.close();
}finally{await b.close()}})()
