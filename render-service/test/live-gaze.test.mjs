import test from 'node:test';
import assert from 'node:assert/strict';
import { liveGaze } from '../live2d/live-gaze.mjs';
import { buildFramePlan } from '../scene-plan.mjs';
import { LOOKAT_DEFAULTS } from '../scene-look.mjs';
const actor = { id:'a', live2d:'a', place:{cx:.25,h:.8,footY:.95}, look:{...LOOKAT_DEFAULTS,leadMs:0} };
const other = { id:'b', live2d:'b', place:{cx:.75,h:.9,footY:.95} };
const layers = new Map([['b',{actor:other}]]);
const gaze = f => liveGaze(actor,f,layers,9/16);
test('head and body trail eyes on the same stateless timeline',()=>{
  for(const fps of [24,30,60]){
    const plan=buildFramePlan({canvas:{fps},pre:0,actors:[actor,other],gain:1,
      timeline:[{speaker:'a',start:0,end:1}],highlight:{enabled:false}},{});
    const at = t => gaze(plan.frame(Math.round(t*fps)).actors.a);
    const early=at(.06),mid=at(.15),late=at(.55);
    assert.ok(early.eye>0 && early.yaw===0 && early.bodyYaw===0);
    assert.ok(mid.yaw>0 && mid.bodyYaw===0);
    assert.ok(late.yaw===18 && late.bodyYaw===3 && late.pitch>0 && late.eyeY>0);
    assert.deepEqual(at(.06),early);
    assert.ok(Object.values(at(2)).every(v=>v===0));
  }
});
test('near targets do not snap to full yaw, camera is neutral',()=>{
  const aim=to=>({look:{from:null,to,k:1}});
  assert.equal(gaze(aim('camera')).yaw,0);
  const close={...other,place:{...other.place,cx:.24}};
  const pose=liveGaze(actor,aim('b'),new Map([['b',{actor:close}]]),1);
  assert.ok(pose.yaw<0 && pose.yaw>-1);
});
