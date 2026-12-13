// Rest-space weights for the generated head rig. Call after Core has refreshed
// the positions, before drawing. Keep a single binding per actor.
const ease = n => {const v=Math.max(0,Math.min(1,n));return v*v*(3-2*v)};
export function bindHair(d,{braidSide=-1, strength=1}={}) {
  const layers=[];
  for(const id of ['front_hair','back_hair','headband_ribbon']){
    const i=d.ids.indexOf(id);
    if(i<0) continue;
    const pts=d.vertexPositions[i], rest=Array.from(pts);
    const xs=rest.filter((_,k)=>k%2===0),ys=rest.filter((_,k)=>k%2);
    const left=Math.min(...xs),top=Math.max(...ys),w=Math.max(...xs)-left,h=top-Math.min(...ys);
    if(!(h>0&&w>0))continue;
    const weights=xs.map((x,j)=>{
      const u=(x-left)/w,v=(top-ys[j])/h;
      if(id==='back_hair')return [ease((v-.19)/.57),ease((v-.48)/.52),0];
      if(id==='headband_ribbon')return [ease((.56-u)/.44),ease((.53-v)/.53),0];
      return [ease((v-.21)/.56),ease((v-.52)/.48),ease((.5+braidSide*(u-.5)-.42)/.32)*ease((v-.45)/.25)];
    });
    layers.push({i,id,h,weights});
  }
  return motion=>{
    for(const {i,id,h,weights} of layers){
      const pts=d.vertexPositions[i];
      weights.forEach(([mid,tip,braid],j)=>{
        let dx;
        if(id==='back_hair')dx=h*(.057*mid*motion.back+.086*tip*motion.backTip);
        else if(id==='headband_ribbon')dx=h*.065*(tip-mid*.5)*motion.ribbon;
        else dx=h*((1-braid)*.043*mid*motion.front+braid*(.055*mid*motion.side+.087*tip*motion.sideTip));
        dx*=strength;
        pts[2*j]+=dx;
        pts[2*j+1]+=dx*dx/(1.6*h);
      });
    }
  };
}
