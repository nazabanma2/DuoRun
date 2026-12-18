const $ = id=>document.getElementById(id);
export function initAmbientMotion(){
  const glow=$('cursor-glow');
  const hideGlow=()=>glow?.classList?.remove?.('active');
  document.addEventListener?.('pointermove',e=>{
    if(!glow)return;
    glow.style?.setProperty?.('--cursor-x',e.clientX+'px');
    glow.style?.setProperty?.('--cursor-y',e.clientY+'px');
    glow.classList?.add?.('active');
  },{passive:true});
  document.addEventListener?.('pointerleave',hideGlow,{passive:true});
  globalThis.addEventListener?.('blur',hideGlow);
  const canvas=$('bg-wave');
  const ctx=canvas?.getContext?.('2d');
  if(!canvas||!ctx)return;
  let t0=0,lastFrame=-Infinity;
  const draw=time=>{
    const dpr=Math.min(2,globalThis.devicePixelRatio||1);
    const w=globalThis.innerWidth||1200,h=globalThis.innerHeight||800;
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const {sin,cos,PI}=Math;
    const pitch=Math.max(7,w/185),span=Math.min(h*.58,w*.42),top=(h-span)*.70;
    const rows=Math.max(24,Math.round(span*.60/pitch));
    ctx.clearRect(0,0,w,h);ctx.fillStyle='#1d2433';
    for(let row=0;row<=rows;row++){
      const z=row/rows,step=pitch*(.88+.20*z),rad=pitch*(.075+.18*z);
      const ang=time*.28+z*4.8,center=.5+.024*sin(ang)+.012*cos(2*ang-time*.15);
      const count=Math.ceil(.58*w/step);
      ctx.globalAlpha=(.08+.92*sin(z*PI/2))*.82;
      ctx.beginPath();
      for(let col=-count;col<=count;col++){
        const u=.5+col*step/w,x=(center+u-.5+.013*sin(13*u+ang))*w;
        if(x<-rad||x>w+rad)continue;
        const y=top+span*(.06+.30*u+.56*z+.13*sin(6.7*u-time*.32+.52*z)+.095*cos(12.2*u-3.3*z+time*.38)*(1-z*.52)+.05*sin(23*u+5.3*z-time*.44));
        ctx.moveTo(x+rad,y);ctx.arc(x,y,rad,0,2*PI);
      }
      ctx.fill();
    }
    ctx.globalAlpha=1;
  };
  if(typeof globalThis.requestAnimationFrame!=='function'){draw(0);return}
  const tick=now=>{
    if(!t0)t0=now;
    // Leave the compositor headroom for native scrolling and card motion.
    if(document.visibilityState!=='hidden'&&now-lastFrame>=32){
      draw((now-t0)/1000);
      lastFrame=now;
    }
    globalThis.requestAnimationFrame(tick);
  };
  globalThis.requestAnimationFrame(tick);
  globalThis.addEventListener?.('resize',()=>{if(document.visibilityState==='hidden')draw(0)});
}
