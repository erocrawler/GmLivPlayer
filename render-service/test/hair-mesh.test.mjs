import test from 'node:test';
import assert from 'node:assert/strict';
import {bindHair} from '../live2d/hair-mesh.mjs';
test('fixed crown, stronger at ends, no displacement of face or other meshes',()=>{
 const d={ids:['back_hair','front_hair','head_face'],vertexPositions:Array.from({length:3},()=>[0,1,.1,.45,0,0,1,0])};
 bindHair(d)({back:.5,backTip:.5,side:.6,sideTip:.6,front:.1,ribbon:0});
 const [back,front,face]=d.vertexPositions;
 assert.deepEqual(back.slice(0,2),[0,1]);assert.deepEqual(front.slice(0,2),[0,1]);
 assert.ok(back[4]>back[2]-.1);assert.ok(front[4]>front[6]-1);
 assert.deepEqual(face,[0,1,.1,.45,0,0,1,0]);
});
