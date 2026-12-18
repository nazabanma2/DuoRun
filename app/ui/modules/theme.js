const $ = id=>document.getElementById(id);
const THEME_KEY='duorun-theme';
let themeMode='light';
function resolveDark(mode){
  if(mode==='dark')return true;
  if(mode==='light')return false;
  return !!globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
}
function applyTheme(mode,ev){
  themeMode=['light','dark','auto'].includes(mode)?mode:'light';
  try{globalThis.localStorage?.setItem(THEME_KEY,themeMode)}catch{}
  const commit=()=>{
    document.documentElement?.classList?.toggle('dark',resolveDark(themeMode));
    const sw=$('theme-switch');
    for(const btn of sw?.children||[]){
      const active=btn.dataset?.theme===themeMode;
      btn.setAttribute?.('aria-checked',String(active));
      if(btn.dataset)btn.dataset.selected=String(active);
    }
  };
  const reduced=!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if(ev&&typeof document.startViewTransition==='function'&&!reduced){
    const x=ev.clientX??(globalThis.innerWidth||0)/2,y=ev.clientY??0;
    const r=Math.hypot(Math.max(x,(globalThis.innerWidth||0)-x),Math.max(y,(globalThis.innerHeight||0)-y));
    const vt=document.startViewTransition(commit);
    vt.ready?.then(()=>{
      document.documentElement?.animate?.(
        {clipPath:[`circle(0px at ${x}px ${y}px)`,`circle(${r}px at ${x}px ${y}px)`]},
        {duration:360,easing:'cubic-bezier(.22,1,.36,1)',pseudoElement:'::view-transition-new(root)'}
      );
    }).catch(()=>{});
  }else commit();
}
function initTheme(){
  let saved='light';
  try{saved=globalThis.localStorage?.getItem(THEME_KEY)||'light'}catch{}
  applyTheme(saved);
  const sw=$('theme-switch');
  const btns=[...(sw?.children||[])];
  btns.forEach((btn,idx)=>{
    btn.onclick=e=>applyTheme(btn.dataset?.theme,e);
    btn.onkeydown=e=>{
      let next=-1;
      if(e.key==='ArrowRight'||e.key==='ArrowDown')next=(idx+1)%btns.length;
      else if(e.key==='ArrowLeft'||e.key==='ArrowUp')next=(idx-1+btns.length)%btns.length;
      else if(e.key==='Home')next=0;
      else if(e.key==='End')next=btns.length-1;
      if(next>=0){e.preventDefault();applyTheme(btns[next].dataset?.theme);btns[next].focus?.()}
    };
  });
  globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change',()=>{
    if(themeMode==='auto')applyTheme('auto');
  });
}
export { initTheme, applyTheme };
