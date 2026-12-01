// render-service: GPU frame-stepped VRM renderer behind a small HTTP API (one job at a time).
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process'; import { chromium } from 'playwright-core';
import { checkBg3dConfig, roomView } from './bg3d-config.mjs';
import { createScenes } from './scenes.mjs';   // POST /scenes (arona-scene/1): several VRM actors in one WebGL scene; /jobs is not touched by it
const ROOT=process.env.RENDER_ROOT||'/workspace/plana-render', PLAYER=ROOT+'/player', ASSETS=ROOT+'/assets', JOBS=ROOT+'/jobs';
const PORT=+(process.env.PORT||18189), INTERNAL=+(process.env.INTERNAL_PORT||18190);
const KEY=fs.readFileSync(ROOT+'/.key','utf8').trim();
const SHM=process.env.SHM_DIR||'/dev/shm/arona-render', MIN_SHM_MB=1000;
const NO_CHARACTERS=new Set(['p03']); // Pen: LivLiv holds no rights, never rendered
const CC_BY_NC_SA=new Set(['p01','p02']); // Kujira / Kujira Q: CC BY-NC-SA 4.0, attribution required
const creditFor=id=>CC_BY_NC_SA.has(id)?'Kujira: 上善无形、ZipZipPipe (CC BY-NC-SA 4.0); model: LivLiv':'角色: LivLiv (livliv.ai)';
const VRM_CREDIT={'BlueFatFish.vrm':'模型: 蓝色小肥鱼Deepseek by 木子恶魔 (非商用; 禁止再分发/修改)'};
// Live2D (M4): models are PRE-PLACED under PLAYER/Resources/<name>/ (never
// uploaded via the API — the service must not become a model distribution
// point). Credit is fixed server-side per model and cannot be overridden or
// disabled by the request (plan §1 acceptance 4). M0 final wording still
// pending; this is the plan's draft credit.
const LIVE2D_CREDIT={DSGongpi:'模型: 大肥鱼 DeepSeek-chan by 神宫凉子 / 霓虹猫_NeonNeko（免费公皮，禁止再分发）'};
const creditForLive2d=id=>LIVE2D_CREDIT[id]||`模型: ${id} (Live2D)`;
const live2dDir=name=>`${PLAYER}/Resources/${name}`;
const live2dModelFile=name=>`${live2dDir(name)}/${name}.model3.json`;
const live2dConfig=name=>{ try{ return JSON.parse(fs.readFileSync(`${live2dDir(name)}/${name}.config.json`,'utf8')) }catch{ return null } };
const live2dModels=()=>{ try{ return fs.readdirSync(`${PLAYER}/Resources`).filter(d=>{ try{ return fs.statSync(live2dModelFile(d)).isFile() }catch{ return false } }) }catch{ return [] } };
// ---- Live2D motion upload/delete -------------------------------------------------------------
// Only *motions* can be added through the API; nothing else under Resources/<model>/ is ever written.
// A motion = motions/<alias>.motion3.json + an entry in <Model>.config.json "motions" (the render page
// reads that alias table at load, model3.json is never touched). Motions added through the API are
// recorded in Resources/<model>/.uploaded_motions.json; only those may be deleted/overwritten.
const L2D_MOTION_MAX=2e6, L2D_UPLOAD_CAP=64, L2D_BAK_KEEP=5;
const l2dSidecarFile=m=>`${live2dDir(m)}/.uploaded_motions.json`;
const l2dSidecar=m=>{ try{ const o=JSON.parse(fs.readFileSync(l2dSidecarFile(m),'utf8')); return o&&typeof o==='object'&&!Array.isArray(o)?o:{} }catch{ return {} } };
const writeAtomic=(file,data)=>{ const tmp=`${file}.${process.pid}.tmp`; try{ fs.writeFileSync(tmp,data); fs.renameSync(tmp,file) }catch(e){ try{ fs.rmSync(tmp,{force:true}) }catch{} throw e } };
// Parameter / part ids the model really has (from its .cdi3.json); null when it cannot be read.
function l2dKnownIds(model){ try{ const mj=JSON.parse(fs.readFileSync(live2dModelFile(model),'utf8')); const di=mj?.FileReferences?.DisplayInfo; if(typeof di!=='string') return null;
  const f=path.normalize(path.join(live2dDir(model),di)); if(!f.startsWith(live2dDir(model)+path.sep)) return null;
  const c=JSON.parse(fs.readFileSync(f,'utf8')); return { params:new Set((c.Parameters||[]).map(p=>p.Id)), parts:new Set((c.Parts||[]).map(p=>p.Id)) } }catch{ return null } }
// Strict motion3.json check. Throws Error(message) => 400. Returns {meta, warnings}.
function checkMotion3(text,known){
  let m; try{ m=JSON.parse(text) }catch{ throw new Error('not valid JSON') }
  const fin=x=>typeof x==='number'&&Number.isFinite(x);
  if(!m||typeof m!=='object'||Array.isArray(m)||m.Version!==3) throw new Error('not a motion3.json (Version must be 3)');
  const me=m.Meta; if(!me||typeof me!=='object'||Array.isArray(me)) throw new Error('Meta missing');
  if(!fin(me.Duration)||me.Duration<=0||me.Duration>120) throw new Error('Meta.Duration must be a number in (0,120]');
  if(!fin(me.Fps)||me.Fps<=0||me.Fps>240) throw new Error('Meta.Fps must be a number in (0,240]');
  if(typeof me.Loop!=='boolean') throw new Error('Meta.Loop must be a boolean');
  if(!Array.isArray(m.Curves)||!m.Curves.length||m.Curves.length>2000) throw new Error('Curves must be a non-empty array (<=2000)');
  if(me.CurveCount!==m.Curves.length) throw new Error(`Meta.CurveCount (${me.CurveCount}) != Curves.length (${m.Curves.length})`);
  let seg=0, pt=0; const unknown=new Set();
  m.Curves.forEach((c,ci)=>{ const w=`Curves[${ci}]`;
    if(!c||typeof c!=='object') throw new Error(`${w}: not an object`);
    if(!['Parameter','PartOpacity','Model'].includes(c.Target)) throw new Error(`${w}.Target must be Parameter, PartOpacity or Model`);
    if(typeof c.Id!=='string'||!c.Id||c.Id.length>128||/[\u0000-\u001f]/.test(c.Id)) throw new Error(`${w}.Id must be a non-empty string`);
    const S=c.Segments; if(!Array.isArray(S)||S.length<2||S.length>200000||!S.every(fin)) throw new Error(`${w}.Segments must be an array of finite numbers (>=2)`);
    pt++; let i=2; while(i<S.length){ const t=S[i]; seg++;
      if(t===1){ if(i+7>S.length) throw new Error(`${w}.Segments: truncated bezier segment`); pt+=3; i+=7 }
      else if(t===0||t===2||t===3){ if(i+3>S.length) throw new Error(`${w}.Segments: truncated segment`); pt+=1; i+=3 }
      else throw new Error(`${w}.Segments: bad segment type ${t}`) }
    if(known&&c.Target==='Parameter'&&!known.params.has(c.Id)) unknown.add(c.Id);
    if(known&&c.Target==='PartOpacity'&&!known.parts.has(c.Id)) unknown.add(`part:${c.Id}`) });
  // the Cubism loader sizes its arrays from these Meta counters, so they must be right
  if(me.TotalSegmentCount!==seg) throw new Error(`Meta.TotalSegmentCount (${me.TotalSegmentCount}) != actual ${seg}`);
  if(me.TotalPointCount!==pt) throw new Error(`Meta.TotalPointCount (${me.TotalPointCount}) != actual ${pt}`);
  const warnings=[]; if(!known) warnings.push('could not read the model\'s .cdi3.json: curve ids not verified');
  if(unknown.size) warnings.push(`curve ids not found in the model (ignored by the renderer): ${[...unknown].slice(0,20).join(', ')}${unknown.size>20?' ...':''}`);
  return { meta:{duration:me.Duration,fps:me.Fps,loop:me.Loop,curves:m.Curves.length}, warnings };
}
// Handles /live2d/<model>/motions[/<alias>]: GET list, PUT upload (raw body = motion3.json), DELETE.
async function live2dMotionRoute(req,res,u,parts){
  const model=parts[1], alias=parts[3], isItem=parts.length===4;
  if(parts.length>4) return json(res,404,{error:'not found'});
  if(!/^[A-Za-z0-9_-]{1,40}$/.test(model)) return json(res,400,{error:'bad model name'});
  if(isItem&&!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(alias)) return json(res,400,{error:'bad motion alias (letters, digits, underscore; must start with a letter; <=40)'});
  const m=req.method; if(!(m==='GET'&&!isItem)&&!(isItem&&(m==='PUT'||m==='DELETE'))) return json(res,405,{error:'method not allowed'});
  if(!live2dModels().includes(model)) return json(res,404,{error:'unknown live2d model'});
  const dir=live2dDir(model), cfgPath=`${dir}/${model}.config.json`, mDir=`${dir}/motions`, scPath=l2dSidecarFile(model);
  let body=null;
  if(m==='PUT'){ // consume the body first (also when we are about to refuse it, so the client gets a clean reply)
    const chunks=[]; let n=0, over=false; for await(const c of req){ n+=c.length; if(n>L2D_MOTION_MAX){ over=true; chunks.length=0; if(n>16e6){ req.destroy(); break } } else if(!over) chunks.push(c) }
    if(over) return json(res,413,{error:`motion file too large (max ${L2D_MOTION_MAX} bytes)`});
    body=Buffer.concat(chunks); if(!body.length) return json(res,400,{error:'empty body (send the motion3.json as the raw request body)'});
  }
  let cfgText; try{ cfgText=fs.readFileSync(cfgPath,'utf8') }catch{ return json(res,409,{error:'model has no config.json (alias table)'}) }
  let cfg; try{ cfg=JSON.parse(cfgText) }catch{ return json(res,500,{error:'config.json is not valid JSON'}) }
  if(!cfg||typeof cfg!=='object'||Array.isArray(cfg)) return json(res,500,{error:'config.json has an unexpected shape'});
  if(cfg.motions===undefined) cfg.motions={}; if(!cfg.motions||typeof cfg.motions!=='object'||Array.isArray(cfg.motions)) return json(res,500,{error:'config.json "motions" has an unexpected shape'});
  const sidecar=l2dSidecar(model), mine=isItem&&Object.hasOwn(sidecar,alias), inCfg=isItem&&Object.hasOwn(cfg.motions,alias);
  if(m==='GET') return json(res,200,{model,cap:L2D_UPLOAD_CAP,uploadedCount:Object.keys(sidecar).length,
    motions:Object.entries(cfg.motions).map(([a,v])=>({alias:a,file:v?.file,loop:!!v?.loop,uploaded:Object.hasOwn(sidecar,a),...(Object.hasOwn(sidecar,a)?{bytes:sidecar[a].bytes,at:sidecar[a].at}:{})}))});
  const mFile=`${mDir}/${alias}.motion3.json`, relFile=`motions/${alias}.motion3.json`;
  const backupConfig=()=>{ const ts=new Date().toISOString().replace(/[-:.]/g,'').replace('Z',''), pre=`${model}.config.json.bak-`;
    fs.writeFileSync(`${dir}/${pre}${ts}`,cfgText);
    const olds=fs.readdirSync(dir).filter(f=>f.startsWith(pre)).sort(); for(const f of olds.slice(0,Math.max(0,olds.length-L2D_BAK_KEEP))) fs.rmSync(`${dir}/${f}`,{force:true}) };
  const undo=[]; const rollback=()=>{ for(const f of undo.reverse()){ try{ f() }catch(e){ log('l2d motion rollback step failed',String(e)) } } };
  const prevSc=fs.existsSync(scPath)?fs.readFileSync(scPath):null;
  const putSidecar=sc=>{ if(Object.keys(sc).length) writeAtomic(scPath,JSON.stringify(sc,null,2)+'\n'); else fs.rmSync(scPath,{force:true}); undo.push(()=>{ if(prevSc) writeAtomic(scPath,prevSc); else fs.rmSync(scPath,{force:true}) }) };
  if(m==='DELETE'){
    if(!mine) return inCfg?json(res,403,{error:'native motion (not uploaded through the API): refusing to delete'}):json(res,404,{error:'no such motion'});
    try{
      backupConfig();
      const prevMotion=fs.existsSync(mFile)?fs.readFileSync(mFile):null;
      delete cfg.motions[alias]; writeAtomic(cfgPath,JSON.stringify(cfg,null,2)+'\n'); undo.push(()=>writeAtomic(cfgPath,cfgText));
      if(Object.hasOwn(JSON.parse(fs.readFileSync(cfgPath,'utf8')).motions||{},alias)) throw new Error('config.json still has the alias after write');
      const rest={...sidecar}; delete rest[alias]; putSidecar(rest);
      if(prevMotion){ fs.rmSync(mFile,{force:true}); undo.push(()=>{ fs.mkdirSync(mDir,{recursive:true}); writeAtomic(mFile,prevMotion) }) }
      try{ fs.rmdirSync(mDir) }catch{} // only succeeds when empty
    }catch(e){ rollback(); log('l2d motion delete failed',String(e)); return json(res,500,{error:'delete failed, changes rolled back'}) }
    log('l2d motion deleted',model,alias); return json(res,200,{ok:true,model,alias,deleted:true,uploadedCount:Object.keys(sidecar).length-1});
  }
  // PUT
  if(freeDiskMB()<MIN_DISK_MB) return json(res,507,{error:'disk low'});
  const ow=/^(1|true|yes)$/i.test(u.searchParams.get('overwrite')||''); const lq=u.searchParams.get('loop');
  if(lq!==null&&!/^(true|false)$/i.test(lq)) return json(res,400,{error:'loop must be true or false'});
  let chk; try{ chk=checkMotion3(body.toString('utf8'),l2dKnownIds(model)) }catch(e){ return json(res,400,{error:'motion rejected: '+String(e.message||e)}) }
  if(inCfg&&!mine) return json(res,403,{error:'a native motion with this alias exists; refusing to replace it'});
  if(!mine&&fs.existsSync(mFile)) return json(res,403,{error:'motions/ already has an untracked file of that name'});
  if(mine&&!ow) return json(res,409,{error:'motion already exists (send overwrite=1 to replace it)'});
  if(!mine&&Object.keys(sidecar).length>=L2D_UPLOAD_CAP) return json(res,409,{error:`upload cap reached (${L2D_UPLOAD_CAP} motions per model); delete some first`});
  const loop=lq===null?chk.meta.loop:/^true$/i.test(lq);
  try{
    backupConfig();
    const prevMotion=fs.existsSync(mFile)?fs.readFileSync(mFile):null; fs.mkdirSync(mDir,{recursive:true});
    writeAtomic(mFile,body); undo.push(()=>{ if(prevMotion) writeAtomic(mFile,prevMotion); else { fs.rmSync(mFile,{force:true}); try{ fs.rmdirSync(mDir) }catch{} } });
    cfg.motions[alias]={file:relFile,loop}; writeAtomic(cfgPath,JSON.stringify(cfg,null,2)+'\n'); undo.push(()=>writeAtomic(cfgPath,cfgText));
    if(JSON.parse(fs.readFileSync(cfgPath,'utf8')).motions?.[alias]?.file!==relFile) throw new Error('config.json verify failed');
    putSidecar({...sidecar,[alias]:{file:relFile,bytes:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex'),at:new Date().toISOString()}});
  }catch(e){ rollback(); log('l2d motion upload failed',String(e)); return json(res,500,{error:'upload failed, changes rolled back'}) }
  log('l2d motion uploaded',model,alias,body.length,'bytes',mine?'(overwrite)':'');
  return json(res,200,{ok:true,model,alias,file:relFile,loop,bytes:body.length,duration:chk.meta.duration,fps:chk.meta.fps,curves:chk.meta.curves,overwritten:!!mine,warnings:chk.warnings,uploadedCount:Object.keys(sidecar).length+(mine?0:1)});
}
// Capability discovery: what a Live2D model supports (motions + loop flags,
// expressions, outfits), read from its <Model>.config.json at request time.
// An agent reads /info to learn the aliases instead of guessing them;
// nothing about a model's capabilities is hardcoded here.
const live2dCaps=name=>{ const cfg=live2dConfig(name); if(!cfg) return null;
  const up=l2dSidecar(name);
  return { motions:Object.entries(cfg.motions||{}).map(([alias,v])=>({alias,loop:!!v.loop,uploaded:Object.hasOwn(up,alias)})),
           expressions:Object.keys(cfg.expressions||{}),
           outfits:Array.isArray(cfg.outfits)?cfg.outfits.slice():[] };
};
// Actions every VRM/LivLiv character supports (validate() enforces exactly
// this list). Shared with /info so an agent learns them from the API.
const ACTIONS=['nod','shake','tilt','hop','shy'];
// Named camera presets ("views"): a job may pass view as one of these
// aliases instead of raw {x,y,zoom,pitch,yaw,gaze} numbers, so an agent does not have
// to guess the framing. An object still wins when both are given shape:
// view can be a string alias, or an object {x,y,zoom,pitch,yaw,gaze} (partial objects
// fall back to the defaults, not to an alias). Shared with /info.
// The base names (full/half/...) are tuned for portrait 9:16 (the service
// default); each also has an explicit -portrait twin (same values) and a
// -landscape twin whose zoom is scaled by 0.75 — in landscape the camera
// fits to the height, so the same zoom frames tighter and the full body
// needs a smaller zoom to keep the feet in frame (verified: full is 0.4 in
// portrait, 0.3 in landscape).
const VIEWS={
  full:{x:0,y:0,zoom:0.4,pitch:0,yaw:0,gaze:1},      // whole body, head to toe
  half:{x:0,y:0,zoom:0.7,pitch:0,yaw:0,gaze:1},      // waist up
  bust:{x:0,y:0,zoom:1,pitch:0,yaw:0,gaze:1},        // chest up (the default framing)
  face:{x:0,y:-0.35,zoom:2,pitch:0,yaw:0,gaze:1},    // face close-up
  neck:{x:0,y:0,zoom:1.5,pitch:25,yaw:0,gaze:1},     // low angle, neck + face from below
  low:{x:0,y:0,zoom:1,pitch:25,yaw:0,gaze:1},        // low angle, full upper body
  side:{x:0,y:0,zoom:1,pitch:0,yaw:45,gaze:1},       // 45° side view, head + eyes turn to the lens
  'full-portrait':{x:0,y:0,zoom:0.4,pitch:0,yaw:0,gaze:1},
  'half-portrait':{x:0,y:0,zoom:0.7,pitch:0,yaw:0,gaze:1},
  'bust-portrait':{x:0,y:0,zoom:1,pitch:0,yaw:0,gaze:1},
  'face-portrait':{x:0,y:-0.35,zoom:2,pitch:0,yaw:0,gaze:1},
  'neck-portrait':{x:0,y:0,zoom:1.5,pitch:25,yaw:0,gaze:1},
  'low-portrait':{x:0,y:0,zoom:1,pitch:25,yaw:0,gaze:1},
  'side-portrait':{x:0,y:0,zoom:1,pitch:0,yaw:45,gaze:1},
  'full-landscape':{x:0,y:0,zoom:0.3,pitch:0,yaw:0,gaze:1},
  'half-landscape':{x:0,y:0,zoom:0.5,pitch:0,yaw:0,gaze:1},
  'bust-landscape':{x:0,y:0,zoom:0.75,pitch:0,yaw:0,gaze:1},
  'face-landscape':{x:0,y:-0.35,zoom:1.5,pitch:0,yaw:0,gaze:1},
  'neck-landscape':{x:0,y:0,zoom:1.1,pitch:25,yaw:0,gaze:1},
  'low-landscape':{x:0,y:0,zoom:0.75,pitch:25,yaw:0,gaze:1},
  'side-landscape':{x:0,y:0,zoom:0.75,pitch:0,yaw:45,gaze:1},
};
// VRM expressions, read from the file itself (no three-vrm on the server):
// parse the GLB JSON chunk only, then replicate what the player reports
// (src/vrm.ts) from three-vrm's expression names. VRM 1.0: preset keys are
// already the expression names; custom keys are used as-is. VRM 0.x:
// blendShapeGroups map through three-vrm's v0v1PresetNameMap (lowercase
// presetName -> v1 name); anything unmapped keeps the group's own name
// (e.g. VRoid's "Surprised"). The player's list is the FEELINGS present
// (happy first) plus customs (a custom whose lowercase matches a feeling
// takes that id); blink/visemes/look directions never appear in it.
const VRM_PRESET_NAMES=new Set(['aa','ih','ou','ee','oh','blink','blinkLeft','blinkRight','happy','angry','sad','relaxed','surprised','neutral','lookUp','lookDown','lookLeft','lookRight']);
const VRM0_PRESET_MAP={a:'aa',e:'ee',i:'ih',o:'oh',u:'ou',blink:'blink',joy:'happy',angry:'angry',sorrow:'sad',fun:'relaxed',lookup:'lookUp',lookdown:'lookDown',lookleft:'lookLeft',lookright:'lookRight',blink_l:'blinkLeft',blink_r:'blinkRight',neutral:'neutral'};
const FEELINGS=['happy','angry','sad','relaxed','surprised'];
function vrmGlbJson(file){ // the GLB's JSON chunk, or null (not a GLB / unreadable)
  let fd; try{ fd=fs.openSync(file,'r'); const h=Buffer.alloc(20); if(fs.readSync(fd,h,0,20,0)<20) return null;
    if(h.readUInt32LE(0)!==0x46546c67) return null; // 'glTF'
    const chunkLen=h.readUInt32LE(12), chunkType=h.readUInt32LE(16);
    if(chunkType!==0x4e4f534a||chunkLen>32*2**20) return null; // 'JSON', player VRM_LIMITS.json
    const jb=Buffer.alloc(chunkLen); if(fs.readSync(fd,jb,0,chunkLen,20)<chunkLen) return null;
    return JSON.parse(jb.toString('utf8'));
  }catch{ return null } finally{ if(fd!==undefined) try{fs.closeSync(fd)}catch{} }
}
function vrmCaps(file){
  const j=vrmGlbJson(file); if(!j) return null;
  const ext=j.extensions||{}; let spec=null, names=[], customs=[];
  if(ext.VRMC_vrm){ spec='1'; const ex=ext.VRMC_vrm.expressions||{};
    for(const n of Object.keys(ex.preset||{})) if(VRM_PRESET_NAMES.has(n)) names.push(n);
    for(const n of Object.keys(ex.custom||{})) if(!VRM_PRESET_NAMES.has(n)){ names.push(n); customs.push(n); }
  } else if(ext.VRM){ spec='0'; const seen=new Set();
    for(const g of ext.VRM.blendShapeMaster?.blendShapeGroups||[]){ const n=VRM0_PRESET_MAP[g.presetName]||g.name; if(n==null||seen.has(n)) continue; seen.add(n); names.push(n); if(!VRM_PRESET_NAMES.has(n)) customs.push(n); }
  } else return null;
  const has=new Set(names), exprs=[];
  if(has.has('happy')) exprs.push('happy');
  for(const f of FEELINGS) if(f!=='happy'&&has.has(f)) exprs.push(f);
  for(const n of customs){ const id=FEELINGS.includes(n.toLowerCase())?n.toLowerCase():n; if(!exprs.includes(id)) exprs.push(id); }
  const meta=spec==='1'?(ext.VRMC_vrm.meta||{}):(ext.VRM.meta||{});
  const name=String(meta.name||meta.title||'').trim()||null;
  // BodyPlayer always prepends a synthetic 'smile' (src/body.ts: a param,
  // not a file expression), so the player reports it first on every VRM.
  return {spec, name, expressions:['smile',...exprs.filter(e=>e!=='smile')], actions:ACTIONS};
}
const vrmModels=()=>{ try{ return fs.readdirSync(`${ASSETS}/vrm`).filter(f=>/\.vrm$|\.glb$/i.test(f)&&fs.statSync(`${ASSETS}/vrm/${f}`).isFile()) }catch{ return [] } };
// A .vrma's length in seconds, from the animation's own keyframe times (the
// binary data, not the JSON min/max — some exporters omit those, so a max
// read would say 0 for a real 15s clip). null when the file is not a VRM
// animation (no VRMC_vrm_animation extension, no animation, or no usable
// keyframe times). An agent reads /info to learn each file's length instead
// of guessing it, then schedules clips on the job's animation timeline.
function vrmaDuration(file){
  let buf; try{ buf=fs.readFileSync(file) }catch{ return null }
  if(buf.length<28||buf.readUInt32LE(0)!==0x46546c67) return null; // 'glTF'
  const jsonLen=buf.readUInt32LE(12);
  if(buf.readUInt32LE(16)!==0x4e4f534a||20+jsonLen+8>buf.length) return null; // 'JSON'
  let j; try{ j=JSON.parse(buf.slice(20,20+jsonLen).toString('utf8')) }catch{ return null }
  if(!j.extensions?.VRMC_vrm_animation&&!(j.extensionsUsed||[]).includes('VRMC_vrm_animation')) return null;
  const anim=j.animations?.[0]; if(!anim||!Array.isArray(anim.samplers)||!anim.samplers.length) return null;
  const binStart=20+jsonLen+8, binLen=buf.readUInt32LE(20+jsonLen);
  if(buf.readUInt32LE(20+jsonLen+4)!==0x004e4942||binStart+binLen>buf.length) return null; // 'BIN'
  let dur=0;
  for(const s of anim.samplers){
    const acc=j.accessors?.[s.input]; if(!acc||acc.componentType!==5126||acc.type!=='SCALAR'||!acc.count) continue;
    const bv=j.bufferViews?.[acc.bufferView]; if(!bv||(bv.byteStride&&bv.byteStride!==4)) continue;
    const off=binStart+(bv.byteOffset||0)+(acc.byteOffset||0);
    if(off+acc.count*4>binStart+binLen) continue;
    for(let i=0;i<acc.count;i++){ const t=buf.readFloatLE(off+i*4); if(Number.isFinite(t)) dur=Math.max(dur,t) }
  }
  return dur>0?dur:null;
}
const animFiles=()=>{ try{ return fs.readdirSync(`${ASSETS}/anim`).filter(f=>/\.vrma$/i.test(f)&&fs.statSync(`${ASSETS}/anim/${f}`).isFile()) }catch{ return [] } };
// LivLiv: expressions come from the character's own model.json (the file the
// player loads from /characters/<id>/), so /info reports exactly what the
// player shows. p03 (Pen) is excluded: validate() refuses it (no rights).
const livlivCharacters=()=>{ try{ return fs.readdirSync(`${PLAYER}/characters`).filter(d=>{ if(NO_CHARACTERS.has(d)) return false; try{ return fs.statSync(`${PLAYER}/characters/${d}/model.json`).isFile() }catch{ return false } }) }catch{ return [] } };
const livlivCaps=id=>{ try{ const m=JSON.parse(fs.readFileSync(`${PLAYER}/characters/${id}/model.json`,'utf8'));
  // The player (src/index.ts) uses the file's expressions, or — for packages
  // with none — a synthetic 'smile' when a layer is expr_smile, else none.
  const exprs=Array.isArray(m.expressions)?m.expressions.map(e=>e.id).filter(x=>typeof x==='string')
    :(Array.isArray(m.layers)&&m.layers.some(l=>l.id==='expr_smile')?['smile']:[]);
  return {name:typeof m.name==='string'?m.name:null, expressions:exprs, actions:ACTIONS};
}catch{ return null } };
// ---- bg3d: a 3D room (GLB) behind a VRM, in the same scene (player src/room.ts) ----
// Files live in ASSETS/bg3d: <name>.glb and, beside it, <name>.bg.json (the room's configuration: lights, tone mapping,
// sky, shadows, unitsPerMeter, where the character stands, credit). The GLB is never modified; the page adjusts its
// in-memory copy. The configuration is read and checked HERE (strictly: an unknown key or a number out of range is an
// error, so a typo cannot silently do nothing) and handed to the page as JSON — the page never fetches it itself.
// `credit` is fixed server-side per room, like Live2D's: the request cannot override or disable it.
const bg3dGlb=name=>`${ASSETS}/bg3d/${name}`;
const bg3dCfgName=name=>name.replace(/\.glb$/i,'')+'.bg.json';
// BG3D_CONFIG_DIR (optional): a directory whose <room>.bg.json wins over the one beside the GLB (a second instance trying a
// configuration on the same assets)
const BG3D_CFG_DIR=process.env.BG3D_CONFIG_DIR||null;
const readBg3dConfig=name=>{ const own=BG3D_CFG_DIR?path.join(BG3D_CFG_DIR,bg3dCfgName(name)):null; const f=own&&fs.existsSync(own)?own:bg3dGlb(bg3dCfgName(name)); if(!fs.existsSync(f)) return null;
  let raw; try{ raw=JSON.parse(fs.readFileSync(f,'utf8')) }catch(e){ throw new Error(`bg3d config ${bg3dCfgName(name)} is not valid JSON: ${e.message}`) }
  return checkBg3dConfig(raw) };
// what /info says of a room: its configuration as read, and the camera and lights the GLB itself declares (JSON chunk only)
function bg3dCaps(name){
  const file=bg3dGlb(name); const j=vrmGlbJson(file); if(!j) return null;
  let config=null, error; try{ config=readBg3dConfig(name) }catch(e){ error=String(e.message||e) }
  const cam=(j.cameras||[]).find(c=>c.type==='perspective'||c.perspective)?.perspective;
  const lights=(j.extensions?.KHR_lights_punctual?.lights||[]).map(l=>({name:l.name,type:l.type,intensity:l.intensity}));
  return {bytes:fs.statSync(file).size, config, configFile:config?bg3dCfgName(name):null, views:Object.keys(config?.views||{}), anchors:Object.keys(config?.anchors||{}), ...(error?{error}:{}), credit:config?.credit||null,
    glb:{generator:j.asset?.generator||null, nodes:(j.nodes||[]).length, meshes:(j.meshes||[]).length, extensionsRequired:j.extensionsRequired||[],
      camera:cam?{yfovDeg:+(cam.yfov*180/Math.PI).toFixed(3),aspect:cam.aspectRatio??null}:null, lights}};
}
const bg3dRooms=()=>{ try{ return fs.readdirSync(`${ASSETS}/bg3d`).filter(f=>/\.glb$/i.test(f)&&fs.statSync(bg3dGlb(f)).isFile()) }catch{ return [] } };
const FONT=(()=>{ try{ return execFileSync('fc-match',['-f','%{file}','WenQuanYi Zen Hei Mono'],{encoding:'utf8'}).trim() }catch{ return '' } })();
const MIN_VRAM_MIB=1200, MIN_DISK_MB=1500, MAX_PIXELS=2.2e6, MAX_FRAMES=1800, KEEP_JOBS=10;
for(const d of ['vrm','audio','bg','anim','bg3d']) fs.mkdirSync(`${ASSETS}/${d}`,{recursive:true}); fs.mkdirSync(JOBS,{recursive:true});
fs.rmSync(SHM,{recursive:true,force:true}); fs.mkdirSync(SHM,{recursive:true});
const log=(...a)=>console.log(new Date().toISOString(),...a);
const MIME={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.wav':'audio/wav','.vrm':'application/octet-stream','.glb':'application/octet-stream','.mp4':'video/mp4','.css':'text/css','.map':'application/json'};
const EXT={vrm:['.vrm','.glb'],audio:['.wav'],bg:['.png','.jpg','.jpeg','.webp'],anim:['.vrma'],bg3d:['.glb','.json']};
// ---- internal static server (only for our own Chromium, bound to 127.0.0.1) ----
http.createServer((req,res)=>{
  try{
    const u=new URL(req.url,'http://x'); let p=decodeURIComponent(u.pathname);
    const base=p.startsWith('/assets/')?ASSETS:PLAYER; if(base===ASSETS) p=p.slice(7);
    const f=path.normalize(path.join(base,p)); if(!f.startsWith(base+path.sep)||!fs.existsSync(f)||!fs.statSync(f).isFile()){res.writeHead(404);return res.end()}
    res.writeHead(200,{'content-type':MIME[path.extname(f)]||'application/octet-stream'}); fs.createReadStream(f).pipe(res);
  }catch(e){res.writeHead(500);res.end()}
}).listen(INTERNAL,'127.0.0.1');
// ---- helpers ----
const freeVramMiB=()=>{ try{ return +execFileSync('nvidia-smi',['--query-gpu=memory.free','--format=csv,noheader,nounits'],{encoding:'utf8'}).trim().split('\n')[0] }catch{ return -1 } };
const freeDiskMB=()=>{ const s=fs.statfsSync(ROOT); return Math.floor(s.bavail*s.bsize/1048576) };
const freeShmMB=()=>{ try{ const s=fs.statfsSync(SHM); return Math.floor(s.bavail*s.bsize/1048576) }catch{ return 0 } };
const json=(res,code,obj)=>{ res.writeHead(code,{'content-type':'application/json'}); res.end(JSON.stringify(obj)) };
const okKey=h=>{ const a=Buffer.from(String(h||'')), b=Buffer.from(KEY); return a.length===b.length&&crypto.timingSafeEqual(a,b) };
const safeName=n=>/^[A-Za-z0-9_.-]{1,80}$/.test(n)&&!n.startsWith('.');
function readWav(file){ // 16-bit PCM; first channel
  const buf=fs.readFileSync(file); let o=12, rate=0, ch=1, bits=0, fmt=0, dataAt=0;
  if(buf.toString('ascii',0,4)!=='RIFF'||buf.toString('ascii',8,12)!=='WAVE') throw new Error('audio is not a WAV');
  while(o+8<=buf.length){ const id=buf.toString('ascii',o,o+4), sz=buf.readUInt32LE(o+4);
    if(id==='fmt '){ fmt=buf.readUInt16LE(o+8); ch=buf.readUInt16LE(o+10); rate=buf.readUInt32LE(o+12); bits=buf.readUInt16LE(o+22) }
    if(id==='data'){ dataAt=o+8; break } o+=8+sz+(sz&1) }
  if(fmt!==1||bits!==16||!dataAt) throw new Error('WAV must be 16-bit PCM');
  const step=2*ch, n=Math.floor((buf.length-dataAt)/step), x=new Float32Array(n);
  for(let i=0;i<n;i++) x[i]=buf.readInt16LE(dataAt+step*i)/32768; return {x,rate,dur:n/rate};
}
function envelope({x,rate}){ // the player's own mouth envelope (src/runtime/speech.ts), 100 Hz, LEAD 3 frames
  const n=x.length, hop=Math.max(1,Math.round(rate/100)), m=Math.ceil(n/hop);
  const lp=1-Math.exp(-2*Math.PI*1500/rate), hp=1-Math.exp(-2*Math.PI*150/rate), sum=new Float32Array(m); let a=0,b=0;
  for(let i=0;i<n;i++){ a+=(x[i]-a)*lp; b+=(a-b)*hp; const v=a-b; sum[Math.floor(i/hop)]+=v*v }
  const e=new Float32Array(m); let max=0; for(let i=0;i<m;i++){ e[i]=Math.sqrt((sum[i]+(sum[i+1]??0))/(2*hop)); max=Math.max(max,e[i]) }
  const voiced=Array.from(e).filter(v=>v>max*0.05).sort((p,q)=>p-q), ref=voiced[Math.floor(voiced.length*0.9)]||max, gate=ref*0.1;
  const lv=Array.from(e,v=>Math.pow(Math.min(1,Math.max(0,(v-gate)/Math.max(ref-gate,1e-6))),0.75));
  const K=10, env=new Float32Array(m); let s=0;
  for(let i=0;i<m;i++){ let avg=0; for(let j=i-K;j<=i+K;j++) avg+=lv[Math.min(m-1,Math.max(0,j))]; avg/=2*K+1;
    const t=Math.min(1,Math.max(0,lv[i]*0.6+(lv[i]-avg)*1.2)); s+=(t-s)*(t>s?0.6:0.45); env[i]=s }
  const e2=Float32Array.from({length:m},(_,i)=>env[i+3]??0);
  return t=>{ const f=t*100; if(f<0) return 0; const i=Math.floor(f), k=f-i; return (e2[i]??0)*(1-k)+(e2[i+1]??0)*k };
}
// ---- jobs ----
const jobs=new Map(), queue=[]; let running=false;
function validate(b){
  const num=(v,d,lo,hi,name)=>{ const x=v===undefined?d:+v; if(!Number.isFinite(x)||x<lo||x>hi) throw new Error(`${name} must be in [${lo}, ${hi}]`); return x };
  // a string view: with a bg3d room, one of THAT room's views (its <name>.bg.json; the room is data, none is known here);
  // otherwise the service's plain presets
  let roomCfg=null; // read once here, because view and viewTimeline are resolved while the job is built; the checks of bg3d itself follow below
  if(b.bg3d&&typeof b.bg3d==='string'&&safeName(b.bg3d)&&/\.glb$/i.test(b.bg3d)&&fs.existsSync(bg3dGlb(b.bg3d))) roomCfg=readBg3dConfig(b.bg3d)||{};
  // Optional post-processing filter (VRM only). "blue-night" or {preset, bloom, dof, dofRange, grade, outline, bgBlur, sparkle}: each strength is a
  // multiplier of the preset (1 = preset, 0 = that effect off). Absent/null/false = the old pipeline, untouched.
  const FILTERS=['blue-night'], FILTER_KEYS=['preset','bloom','dof','dofRange','grade','outline','bgBlur','sparkle'];
  const parseFilter=f=>{ if(f===undefined||f===null||f===false) return null; const o=typeof f==='string'?{preset:f}:f;
    if(!o||typeof o!=='object'||Array.isArray(o)) throw new Error('filter must be a preset name or an object');
    for(const k of Object.keys(o)) if(!FILTER_KEYS.includes(k)) throw new Error(`unknown filter key "${k}" (have: ${FILTER_KEYS.join(', ')})`);
    const preset=o.preset===undefined?'blue-night':o.preset; if(!FILTERS.includes(preset)) throw new Error(`unknown filter preset "${preset}" (have: ${FILTERS.join(', ')})`);
    const r={preset}; for(const k of FILTER_KEYS.slice(1)) if(o[k]!==undefined) r[k]=num(o[k],1,0,2,`filter.${k}`); return r };
  const MOVE_EASE=['linear','in','out','inout'];
  const parseMove=m=>{ if(m===undefined||m===null) return []; if(!Array.isArray(m)) throw new Error('move must be an array of {t, x, z, y, yaw}');
    const ks=m.slice(0,200).map(k=>{ if(!k||typeof k!=='object') throw new Error('move entries are {t, x, z, y, yaw}');
      for(const n of Object.keys(k)) if(!['t','x','y','z','yaw','at','ease'].includes(n)) throw new Error(`unknown move key "${n}" (have: t, x, y, z, yaw, at, ease)`);
      // `at`: a named place of the room (its bg.json `anchors`); x / z are then metres from it, y and yaw default to the anchor's
      let an=null; if(k.at!==undefined&&k.at!==null){ const as=roomCfg?.anchors; if(!b.bg3d) throw new Error('move.at (a named place) needs a bg3d room');
        if(typeof k.at!=='string'||!as||!Object.hasOwn(as,k.at)) throw new Error(`unknown move.at "${k.at}" for bg3d room ${b.bg3d}${as&&Object.keys(as).length?` (have: ${Object.keys(as).join(', ')})`:' (this room defines no anchors)'}`); an=as[k.at] }
      const ease=k.ease===undefined||k.ease===null?'linear':k.ease; if(!MOVE_EASE.includes(ease)) throw new Error(`move.ease must be one of ${MOVE_EASE.join(', ')}`);
      const yaw=k.yaw==='auto'?null:k.yaw===undefined||k.yaw===null?(an&&an.yaw!==undefined?an.yaw:null):num(k.yaw,0,-360,360,'move.yaw');
      return {t:num(k.t,0,-10,120,'move.t'),x:num(k.x,0,-50,50,'move.x'),y:num(k.y,an?an.y:0,-1,3,'move.y'),z:num(k.z,0,-50,50,'move.z'),yaw,...(an?{ax:an.x,az:an.z}:{}),...(ease==='linear'?{}:{ease})} }).sort((a,c)=>a.t-c.t);
    if(ks.some(k=>k.ax!==undefined)) return ks; // with a named place the page works the "auto" headings out: only it knows where the character stands in the room
    // "auto" heading: toward the next key; standing still (or the last key) keeps the heading before it; none before: 0 (facing the default camera)
    let last=0; for(let i=0;i<ks.length;i++){ const k=ks[i], n=ks[i+1];
      if(k.yaw===null){ const dx=n?n.x-k.x:0, dz=n?n.z-k.z:0; k.yaw=Math.hypot(dx,dz)>1e-6?+(Math.atan2(dx,dz)*180/Math.PI).toFixed(3):last }
      last=k.yaw }
    return ks };
  const followOf=(k,o)=>{ const f=o&&o.follow!==undefined?o.follow:k.follow; return f===undefined||f===null?{}:{follow:f===true?1:f===false?0:num(f,0,0,1,'viewTimeline.follow')} };
  const presetView=name=>{ if(b.bg3d){ if(!roomCfg) throw new Error('unknown bg3d asset (a .glb under assets/bg3d, see /info bg3d)'); return roomView(name,roomCfg.views,b.bg3d) } const v=Object.hasOwn(VIEWS,name)?VIEWS[name]:undefined; if(!v) throw new Error(`unknown view "${name}" (have: ${Object.keys(VIEWS).join(', ')})`); return v };
  const j={ vrm:b.vrm?String(b.vrm):null, character:b.character?String(b.character):null, live2d:b.live2d?String(b.live2d):null, motion:b.motion?String(b.motion):null, credit:b.credit===undefined?undefined:b.credit, audio:b.audio?String(b.audio):null, bg:b.bg?String(b.bg):null, bgColor:b.bgColor?String(b.bgColor):null, bg3d:b.bg3d?String(b.bg3d):null, ambSet:b.amb!==undefined, dirSet:b.dir!==undefined,
    filter:parseFilter(b.filter),
    width:Math.round(num(b.width,720,64,2048,'width')), height:Math.round(num(b.height,1280,64,2048,'height')), fps:num(b.fps,24,1,30,'fps'),
    amb:num(b.amb,0,0,3,'amb'), dir:b.dir===undefined?null:num(b.dir,Math.PI,0,10,'dir'), gain:num(b.gain,0.65,0,1,'gain'),
    pre:num(b.pre,0.6,0,10,'pre'), post:num(b.post,1,0,10,'post'), duration:num(b.duration,0,0,60,'duration'), idle:b.idle!==false,
    view:(()=>{ const v=typeof b.view==='string'?presetView(b.view):b.view; const o=v||{}; return {x:num(o.x,0,-2,2,'view.x'),y:num(o.y,0,-2,2,'view.y'),zoom:num(o.zoom,1,0.2,5,'view.zoom'),pitch:num(o.pitch,0,-60,60,'view.pitch'),yaw:num(o.yaw,0,-180,180,'view.yaw'),gaze:num(o.gaze,1,0,1,'view.gaze'),lens:num(o.lens,1,1,4,'view.lens')} })(),
    // Camera cuts over time: [{t, view}] — view is a preset alias or a
    // {x,y,zoom,pitch} object, same as `view`. The latest entry whose t has
    // passed wins (an immediate cut, no interpolation); before the first
    // entry the base `view` applies. Same time base as timeline/actions.
    viewTimeline:Array.isArray(b.viewTimeline)?b.viewTimeline.slice(0,200).map(k=>{ const v=typeof k.view==='string'?presetView(k.view):k.view; const o=v||{}; return {t:num(k.t,0,-10,120,'viewTimeline.t'),x:num(o.x,0,-2,2,'viewTimeline.x'),y:num(o.y,0,-2,2,'viewTimeline.y'),zoom:num(o.zoom,1,0.2,5,'viewTimeline.zoom'),pitch:num(o.pitch,0,-60,60,'viewTimeline.pitch'),yaw:num(o.yaw,0,-180,180,'viewTimeline.yaw'),gaze:num(o.gaze,1,0,1,'viewTimeline.gaze'),lens:num(o.lens,1,1,4,'viewTimeline.lens'),...followOf(k,typeof k.view==='string'?null:o)} }).sort((a,c)=>a.t-c.t):[],
    timeline:Array.isArray(b.timeline)?b.timeline.slice(0,500).map(k=>({t:num(k.t,0,-10,120,'timeline.t'),e:Object.fromEntries(Object.entries(k.e||{}).slice(0,20).map(([id,w])=>{ if(!/^[A-Za-z0-9_]{1,40}$/.test(id)) throw new Error('bad expression id'); return [id,num(w,1,0,1,'weight')] }))})).sort((a,c)=>a.t-c.t):[],
    actions:Array.isArray(b.actions)?b.actions.slice(0,200).map(a=>{ if(b.live2d){ if(typeof a.name!=='string'||!/^[A-Za-z0-9_]{1,40}$/.test(a.name)) throw new Error('bad live2d action (must be a motion alias)'); } else if(!ACTIONS.includes(a.name)) throw new Error('bad action'); return {t:num(a.t,0,-10,120,'actions.t'),name:a.name} }).sort((a,c)=>a.t-c.t):[],
    // .vrma clips on a timeline (VRM only): each starts at t (seconds from
    // audio start, same base as timeline/actions) and plays once for its own
    // length; a later clip overrides the one playing, and when none is
    // playing the idle resumes. Expressions (timeline) and lip-sync stack
    // with clips — they drive the face, clips drive the body.
    animations:Array.isArray(b.animations)?b.animations.slice(0,200).map(a=>{ if(typeof a.file!=='string'||!safeName(a.file)||!/\.vrma$/i.test(a.file)) throw new Error('bad animation file'); const loop=a.loop===undefined||a.loop===null||a.loop===false?undefined:a.loop===true?true:num(a.loop,1,0.01,1000,'animations.loop'); if(a.layer!==undefined&&a.layer!==null&&a.layer!=='upper') throw new Error('animations.layer must be "upper" (or absent)'); return {file:a.file,t:num(a.t,0,-10,120,'animations.t'),...(loop===undefined?{}:{loop}),...(a.layer==='upper'?{layer:'upper'}:{})} }).sort((a,c)=>a.t-c.t):[],
    // Walking (VRM only, optional): `move` [{t, x, z, yaw?}] — where the character is at t (metres from where it stands: x to its
    // left = screen right in the default view, z forward = toward the default camera) and which way it faces (degrees, positive
    // turning to its left; "auto" or absent = along the way to the next key, kept when it does not move). Linear between
    // keys, held outside them. `follow` (0..1, or true = 1): the camera goes along by that share. Absent: nothing changes.
    move:parseMove(b.move), follow:(f=>f===undefined||f===null||f===false?0:f===true?1:num(f,0,0,1,'follow'))(b.follow!==undefined?b.follow:(b.view&&typeof b.view==='object'?b.view.follow:undefined)) };
  if(j.filter&&!j.vrm) throw new Error('filter is for vrm jobs only (character and live2d pages have their own renderers)');
  if(j.width*j.height>MAX_PIXELS) throw new Error(`too many pixels (max ${MAX_PIXELS})`);
  if((!!j.vrm)+(!!j.character)+(!!j.live2d)!==1) throw new Error('give exactly one of vrm, character or live2d');
  if(!j.bg3d&&(j.view.lens!==1||j.viewTimeline.some(k=>k.lens!==1))) throw new Error('view.lens (a longer camera lens) is for bg3d rooms only');
  if(j.bg3d){
    if(!j.vrm) throw new Error('bg3d needs a vrm job (a room is drawn in the same 3D scene as the VRM; character and live2d jobs cannot use it)');
    if(j.bg||j.bgColor) throw new Error('bg3d cannot be combined with bg or bgColor: the room supplies the whole picture');
    if(!safeName(j.bg3d)||!/\.glb$/i.test(j.bg3d)||!fs.existsSync(bg3dGlb(j.bg3d))) throw new Error('unknown bg3d asset (a .glb under assets/bg3d, see /info bg3d)');
    const config=roomCfg||{}; // (read above) a malformed or unknown-key configuration is a 400 with the reason
    j.bg3d={file:j.bg3d,config,credit:config.credit||null};
  }
  if(j.vrm&&(!safeName(j.vrm)||!fs.existsSync(`${ASSETS}/vrm/${j.vrm}`))) throw new Error('unknown vrm asset');
  if(j.character){
    if(!/^[A-Za-z0-9_]{1,20}$/.test(j.character)||!fs.existsSync(`${PLAYER}/characters/${j.character}/model.json`)) throw new Error('unknown character');
    if(NO_CHARACTERS.has(j.character)) throw new Error(`character ${j.character} is not available (no rights granted)`);
    if(j.credit===undefined) j.credit=creditFor(j.character);
  }
  if(j.live2d){
    if(!/^[A-Za-z0-9_-]{1,40}$/.test(j.live2d)||!fs.existsSync(live2dModelFile(j.live2d))) throw new Error('unknown live2d model');
    const cfg=live2dConfig(j.live2d), motions=cfg?.motions?Object.keys(cfg.motions):[], exprs=cfg?.expressions?Object.keys(cfg.expressions):[];
    if(j.motion&&!motions.includes(j.motion)) throw new Error(`unknown live2d motion "${j.motion}" (have: ${motions.join(', ')})`);
    for(const k of j.timeline) for(const id of Object.keys(k.e)) if(exprs.length&&!exprs.includes(id)) throw new Error(`unknown live2d expression "${id}" (have: ${exprs.join(', ')})`);
    for(const a of j.actions) if(!motions.includes(a.name)) throw new Error(`unknown live2d motion "${a.name}" (have: ${motions.join(', ')})`);
    // Live2D is always portrait 9:16 (the render page frames the model that
    // way); derive height from width. Re-check pixels after the override.
    j.height=Math.round(j.width*1280/720);
    if(j.width*j.height>MAX_PIXELS) throw new Error(`too many pixels (max ${MAX_PIXELS})`);
    // Credit is fixed server-side for Live2D: the client cannot override or
    // disable it. bg/view/amb/dir/idle are VRM/LivLiv-only and ignored here.
    j.credit=creditForLive2d(j.live2d);
  }
  if(j.vrm&&j.credit===undefined&&VRM_CREDIT[j.vrm]) j.credit=VRM_CREDIT[j.vrm];
  if(j.credit!==undefined&&j.credit!==false&&j.credit!==null&&(typeof j.credit!=='string'||j.credit.length>160||/[\u0000-\u001f]/.test(j.credit))) throw new Error('credit must be a string (<=160 chars, no control chars), or false');
  // a room's credit is fixed server-side and added to whatever the model's credit is; the request cannot drop it
  if(j.bg3d?.credit){ const own=typeof j.credit==='string'&&j.credit?j.credit:''; j.credit=own?`${own} | ${j.bg3d.credit}`:j.bg3d.credit }
  if(j.audio&&(!safeName(j.audio)||!fs.existsSync(`${ASSETS}/audio/${j.audio}`))) throw new Error('unknown audio asset');
  if(j.bg&&(!safeName(j.bg)||!fs.existsSync(`${ASSETS}/bg/${j.bg}`))) throw new Error('unknown bg asset');
  if(j.animations.length&&!j.vrm) throw new Error('animations need a vrm job');
  if((j.move.length||j.follow||j.viewTimeline.some(k=>k.follow))&&!j.vrm) throw new Error('move / follow need a vrm job');
  if(!j.move.length&&(j.follow||j.viewTimeline.some(k=>k.follow))) throw new Error('follow needs move (the camera follows the character\'s move)');
  for(const a of j.animations) if(!fs.existsSync(`${ASSETS}/anim/${a.file}`)) throw new Error(`unknown animation asset "${a.file}"`);
  if(j.bgColor&&!/^#[0-9a-fA-F]{6}$/.test(j.bgColor)) throw new Error('bgColor must be #rrggbb');
  if(!j.audio&&!j.duration) throw new Error('give audio or duration');
  return j;
}
async function runJob(job){
  const p=job.params, dir=`${JOBS}/${job.id}`, fr=`${SHM}/${job.id}`; fs.mkdirSync(dir,{recursive:true}); fs.mkdirSync(fr,{recursive:true});
  const vram=freeVramMiB(); if(vram>=0&&vram<MIN_VRAM_MIB) throw new Error(`insufficient free VRAM: ${vram} MiB (need ${MIN_VRAM_MIB})`);
  const disk=freeDiskMB(); if(disk<MIN_DISK_MB) throw new Error(`insufficient free disk: ${disk} MB (need ${MIN_DISK_MB})`);
  const shm=freeShmMB(); if(shm<MIN_SHM_MB) throw new Error(`insufficient free /dev/shm: ${shm} MB (need ${MIN_SHM_MB})`);
  let mouthAt=()=>0, dur=p.duration, wavPath=null;
  if(p.audio){ wavPath=`${ASSETS}/audio/${p.audio}`; const w=readWav(wavPath); mouthAt=envelope(w); dur=w.dur }
  const total=p.pre+dur+p.post, frames=Math.ceil(total*p.fps); if(frames>MAX_FRAMES) throw new Error(`too many frames (${frames} > ${MAX_FRAMES})`);
  job.frames=frames; job.videoSec=+total.toFixed(2);
  const isL2d=!!p.live2d;
  const q=new URLSearchParams({w:p.width,h:p.height,amb:String(p.amb),vx:p.view.x,vy:p.view.y,zoom:p.view.zoom,pitch:p.view.pitch,yaw:p.view.yaw,gaze:p.view.gaze,lens:p.view.lens,idle:p.idle?'1':'0'});
  if(p.vrm) q.set('vrm',`/assets/vrm/${p.vrm}`); else if(!isL2d) q.set('model',`/characters/${p.character}/`);
  if(p.dir!==null) q.set('dir',String(p.dir)); if(p.bg) q.set('bg',`/assets/bg/${p.bg}`); else if(p.bgColor) q.set('bgc',p.bgColor);
  if(p.bg3d){ q.set('bg3d',`/assets/bg3d/${p.bg3d.file}`); q.set('bg3dcfg',JSON.stringify(Object.fromEntries(Object.entries(p.bg3d.config).filter(([k])=>k!=='views'&&k!=='anchors')))); // views were resolved into the job's numbers here; // amb/dir override the room's character lights only when the request gave them
    if(p.ambSet) q.set('camb',String(p.amb)); if(p.dirSet&&p.dir!==null) q.set('cdir',String(p.dir)) }
  if(p.filter) q.set('fx',JSON.stringify(p.filter));
  if(p.animations.length){ q.set('anims',JSON.stringify(p.animations)); q.set('pre',String(p.pre)) }
  if(p.viewTimeline.length) q.set('viewtl',JSON.stringify(p.viewTimeline));
  if(p.move.length){ q.set('move',JSON.stringify(p.move)); q.set('pre',String(p.pre)); if(p.follow) q.set('follow',String(p.follow)) }
  const browser=await chromium.launch({args:['--use-gl=angle','--use-angle=gl-egl','--enable-gpu','--ignore-gpu-blocklist','--no-sandbox','--disable-gpu-sandbox']});
  try{
    const page=await browser.newPage({viewport:{width:p.width,height:p.height}}); const cdp=await page.context().newCDPSession(page);
    await page.goto(isL2d?`http://127.0.0.1:${INTERNAL}/render-live2d.html?model=${encodeURIComponent(p.live2d)}&res=${p.width}&core=purism`:`http://127.0.0.1:${INTERNAL}/${p.character?'render-livliv.html':'render.html'}?${q}`,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.ready||window.err,null,{timeout:180000});
    const err=await page.evaluate(()=>window.err); if(err) throw new Error('page: '+err);
    job.renderer=await page.evaluate(()=>window.renderer());
    if(p.filter) job.fxInfo=await page.evaluate(()=>window.fxInfo||null);
    if(p.bg3d){ job.room=await page.evaluate(()=>window.roomInfo()); log('job',job.id,'room',JSON.stringify({file:p.bg3d.file,stand:job.room?.stand,floorY:job.room?.floorY,floorFrom:job.room?.floorFrom,lightScale:job.room?.lightScale})) } const ids=await page.evaluate(()=>window.exprIds());
    for(const k of p.timeline) for(const id of Object.keys(k.e)) if(!ids.includes(id)) throw new Error(`unknown expression "${id}" (have: ${ids.join(', ')})`);
    if(isL2d){
      // Actions are one-shot motions on the Live2D page (window.act is the
      // VRM/LivLiv API); validate them against the page's motion list, and
      // start the requested base loop (the page starts its base loop at load;
      // starting it again at frame 0 is a no-op in effect).
      const mids=await page.evaluate(()=>window.motionIds());
      for(const a of p.actions) if(!mids.includes(a.name)) throw new Error(`unknown live2d motion "${a.name}" (have: ${mids.join(', ')})`);
      if(p.motion){ const ok=await page.evaluate(n=>window.startMotion(n,1),p.motion); if(!ok) throw new Error(`cannot start live2d motion "${p.motion}"`) }
    }
    const t0=Date.now(); let ki=-1, ai=0;
    for(let i=0;i<frames;i++){
      const t=i/p.fps-p.pre;
      let nk=-1; for(let k=0;k<p.timeline.length;k++) if(p.timeline[k].t<=t) nk=k;
      if(nk!==ki){ ki=nk; await page.evaluate(m=>window.setExprs(m),nk<0?{}:p.timeline[nk].e) }
      while(ai<p.actions.length&&p.actions[ai].t<=t){ const n=p.actions[ai++].name; if(isL2d) await page.evaluate(n=>window.startMotion(n,2),n); else await page.evaluate(n=>window.act(n),n) }
      await page.evaluate(([mo,dt])=>window.step(mo,dt),[mouthAt(t)*p.gain,1/p.fps]);
      const r=await cdp.send('Page.captureScreenshot',{format:'jpeg',quality:90});
      fs.writeFileSync(`${fr}/${String(i).padStart(5,'0')}.jpg`,Buffer.from(r.data,'base64')); job.progress=+((i+1)/frames).toFixed(3);
    }
    job.renderSec=+((Date.now()-t0)/1000).toFixed(1);
    if(!isL2d&&p.vrm){ // what the page knew only after drawing: the filter's focus distance, the stand refitted to the canvas
      if(p.filter) job.fxInfo=await page.evaluate(()=>window.fxInfo||null).catch(()=>job.fxInfo);
      if(p.bg3d) job.room=await page.evaluate(()=>window.roomInfo()).catch(()=>job.room) }
  } finally { await browser.close().catch(()=>{}) }
  const out=`${dir}/video.mp4`, ff=['-v','error','-y','-framerate',String(p.fps),'-i',`${fr}/%05d.jpg`];
  let vf=null; if(p.credit&&FONT){ const tf=`${dir}/credit.txt`; fs.writeFileSync(tf,p.credit); const base=Math.max(10,Math.round(Math.min(p.width,p.height)/36)); const units=[...p.credit].reduce((n,ch)=>n+(ch.codePointAt(0)>0x2e80?1:0.55),0); const fs_=Math.max(9,Math.min(base,Math.floor((p.width*0.94)/Math.max(units,1)))); // shrink to fit width; keep the right corner (LivLiv mark) free
    vf=`drawtext=fontfile=${FONT}:textfile=${tf}:fontcolor=white@0.92:fontsize=${fs_}:x=${Math.round(fs_*0.8)}:y=h-th-${Math.round(fs_*0.8)}:box=1:boxcolor=black@0.5:boxborderw=${Math.round(fs_*0.4)}` }
  if(wavPath){ const d=Math.round(p.pre*1000); ff.push('-i',wavPath,'-filter_complex',`${vf?`[0:v]${vf}[v];`:''}[1:a]adelay=${d}|${d},apad[a]`,'-map',vf?'[v]':'0:v','-map','[a]','-c:a','aac','-b:a','128k') }
  else if(vf) ff.push('-vf',vf);
  ff.push('-t',total.toFixed(3),'-c:v','libx264','-pix_fmt','yuv420p','-crf','20','-movflags','+faststart',out);
  const r=spawnSync('ffmpeg',ff,{encoding:'utf8'}); if(r.status!==0) throw new Error('ffmpeg: '+String(r.stderr).slice(-300));
  fs.rmSync(fr,{recursive:true,force:true}); job.bytes=fs.statSync(out).size;
}
async function pump(){
  if(running) return; running=true;
  while(queue.length){ const job=queue.shift(); job.state='running'; job.started=Date.now();
    try{ await (job.scene?scenes.runScene(job):runJob(job)); job.state='done' }catch(e){ job.state='error'; job.error=String(e.message||e); log('job',job.id,'failed:',job.error) }
    job.finished=Date.now(); log('job',job.id,job.state,job.renderSec??'',job.error??'');
    fs.rmSync(`${SHM}/${job.id}`,{recursive:true,force:true});
    const done=[...jobs.values()].filter(j=>j.finished).sort((a,b)=>b.finished-a.finished);
    for(const old of done.slice(KEEP_JOBS)){ jobs.delete(old.id); fs.rmSync(`${JOBS}/${old.id}`,{recursive:true,force:true}) } }
  running=false;
}
// ---- /scenes (arona-scene/1) ----
const scenes=createScenes({ASSETS,PLAYER,JOBS,SHM,INTERNAL,jobs,queue,pump,json,log,readWav,envelope,freeVramMiB,freeDiskMB,freeShmMB,chromium,FONT,vrmModels,vrmCaps,roomCaps:bg3dCaps,hasAnimation:n=>vrmaDuration(`${ASSETS}/anim/${n}`)!==null,vrmCredit:n=>VRM_CREDIT[n]||null,safeName,MIN_VRAM_MIB,MIN_DISK_MB,MIN_SHM_MB,MAX_PIXELS,MAX_FRAMES});
// ---- public API ----
const pub=j=>({id:j.id,state:j.state,character:j.params?.character,bg3d:j.params?.bg3d?.file,live2d:j.params?.live2d,filter:j.params?.filter||undefined,fxInfo:j.fxInfo,room:j.room?{stand:j.room.stand,facingY:j.room.facingY,floorY:j.room.floorY,unitsPerMeter:j.room.unitsPerMeter}:undefined,credit:j.params?.credit||undefined,progress:j.progress??0,frames:j.frames,videoSec:j.videoSec,renderSec:j.renderSec,renderer:j.renderer,bytes:j.bytes,error:j.error});
http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://x'), parts=u.pathname.split('/').filter(Boolean);
    if(req.method==='GET'&&u.pathname==='/health') return json(res,200,{ok:true});
    if(!okKey(req.headers['x-render-key'])) return json(res,401,{error:'unauthorized'});
    if(req.method==='GET'&&u.pathname==='/info'){ const l2=live2dModels(); const vr=vrmModels(), lv=livlivCharacters();
      return json(res,200,{scenes:scenes.info(),filters:['blue-night'],freeVramMiB:freeVramMiB(),freeDiskMB:freeDiskMB(),freeShmMB:freeShmMB(),queued:queue.length,running,views:VIEWS,assets:Object.fromEntries(['vrm','audio','bg','anim','bg3d'].map(k=>[k,fs.readdirSync(`${ASSETS}/${k}`)])),animations:Object.fromEntries(animFiles().map(f=>[f,{duration:vrmaDuration(`${ASSETS}/anim/${f}`)}]).filter(([,v])=>v.duration!==null)),live2d:l2,live2dModels:Object.fromEntries(l2.map(m=>[m,live2dCaps(m)]).filter(([,c])=>c!==null)),bg3d:Object.fromEntries(bg3dRooms().map(f=>[f,bg3dCaps(f)]).filter(([,c])=>c!==null)),vrmModels:Object.fromEntries(vr.map(f=>[f,vrmCaps(`${ASSETS}/vrm/${f}`)]).filter(([,c])=>c!==null)),livlivModels:Object.fromEntries(lv.map(id=>[id,livlivCaps(id)]).filter(([,c])=>c!==null))}); }
    if(parts[0]==='live2d'&&parts[2]==='motions') return live2dMotionRoute(req,res,u,parts);
    if(req.method==='PUT'&&parts[0]==='assets'&&parts.length===3){
      const [,kind,name]=parts; if(!EXT[kind]||!safeName(name)||!EXT[kind].includes(path.extname(name).toLowerCase())) return json(res,400,{error:'bad kind/name/extension'});
      if(freeDiskMB()<MIN_DISK_MB) return json(res,507,{error:'disk low'});
      const tmp=`${ASSETS}/${kind}/.${name}.${process.pid}.tmp`, out=fs.createWriteStream(tmp); let n=0, bad=false; const MAX=kind==='vrm'?200e6:60e6;
      req.on('data',c=>{ n+=c.length; if(n>MAX&&!bad){ bad=true; req.destroy(); out.destroy(); fs.rmSync(tmp,{force:true}); } }); req.pipe(out);
      out.on('finish',()=>{ if(bad) return; const dest=`${ASSETS}/${kind}/${name}`;
        if(kind==='bg3d'){ let why=null; // checked before it replaces a good file
          if(/\.json$/i.test(name)){ if(!/\.bg\.json$/i.test(name)) why='a bg3d config must be named <room>.bg.json';
            else try{ checkBg3dConfig(JSON.parse(fs.readFileSync(tmp,'utf8'))) }catch(e){ why=String(e.message||e) } }
          else { const g=vrmGlbJson(tmp); if(!g) why='not a valid GLB';
            else if(!(g.cameras||[]).some(c=>c.perspective)) why='the GLB has no perspective camera (every bg3d view is relative to the file\'s camera)' }
          if(why){ fs.rmSync(tmp,{force:true}); return json(res,400,{error:'bg3d rejected: '+why}) } }
        fs.renameSync(tmp,dest);
        if(kind==='anim'&&vrmaDuration(dest)===null){ fs.rmSync(dest,{force:true}); return json(res,400,{error:'not a valid .vrma (needs VRMC_vrm_animation + a keyframed animation)'}) }
        json(res,200,{ok:true,bytes:n}) }); return;
    }
    if(req.method==='POST'&&u.pathname==='/jobs'){
      let body=''; for await(const c of req){ body+=c; if(body.length>1e6) return json(res,413,{error:'body too large'}) }
      let params; try{ params=validate(JSON.parse(body||'{}')) }catch(e){ return json(res,400,{error:String(e.message||e)}) }
      if(queue.length>=5) return json(res,429,{error:'queue full'});
      const job={id:crypto.randomBytes(6).toString('hex'),state:'queued',params,created:Date.now()}; jobs.set(job.id,job); queue.push(job); pump(); return json(res,202,pub(job));
    }
    if(parts[0]==='jobs'&&parts.length>=2){
      const job=jobs.get(parts[1]); if(!job) return json(res,404,{error:'no such job'});
      if(req.method==='GET'&&parts.length===2) return json(res,200,pub(job));
      if(req.method==='GET'&&parts[2]==='video.mp4'){ const f=`${JOBS}/${job.id}/video.mp4`; if(job.state!=='done'||!fs.existsSync(f)) return json(res,409,{error:'not ready'});
        res.writeHead(200,{'content-type':'video/mp4','content-length':fs.statSync(f).size}); return fs.createReadStream(f).pipe(res) }
    }
    if(parts[0]==='scenes'&&await scenes.route(req,res,u,parts)) return;
    json(res,404,{error:'not found'});
  }catch(e){ log('request error',e); try{json(res,500,{error:'internal'})}catch{} }
}).listen(PORT,'127.0.0.1',()=>log(`arona-render listening on 127.0.0.1:${PORT} (static ${INTERNAL})`));
