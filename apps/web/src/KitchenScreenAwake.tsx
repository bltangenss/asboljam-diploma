import {useEffect,useState} from 'react';
import type {Lang} from './shared';

export default function KitchenScreenAwake({lang}:{lang:Lang}){
 const w=(kk:string,ru:string)=>lang==='kk'?kk:ru;
 const supported=window.isSecureContext&&typeof navigator.wakeLock?.request==='function';
 const [enabled,setEnabled]=useState(false),[attempt,retry]=useState(0);
 const [status,setStatus]=useState<'off'|'waiting'|'active'|'paused'|'failed'>('off');
 useEffect(()=>{
  if(!enabled||!supported){setStatus('off');return}
  let disposed=false,pending=false,lock:WakeLockSentinel|null=null;
  const release=()=>{const saved=lock;lock=null;if(saved&&!saved.released)void saved.release().catch(()=>{})};
  async function acquire(){
   if(disposed||pending||lock)return;
   if(document.visibilityState!=='visible'){setStatus('paused');return}
   pending=true;setStatus('waiting');
   try{
    const granted=await navigator.wakeLock.request('screen');
    if(disposed||document.visibilityState!=='visible'){
     await granted.release();
     if(!disposed)setStatus('paused');
     return;
    }
    if(granted.released){setStatus('paused');return}
    lock=granted;setStatus('active');
    granted.addEventListener('release',()=>{
     if(lock===granted){lock=null;if(!disposed)setStatus('paused')}
    },{once:true});
   }catch{if(!disposed)setStatus('failed')}
   finally{pending=false}
  }
  function visibility(){
   if(document.visibilityState==='visible')void acquire();
   else{release();setStatus('paused')}
  }
  void acquire();document.addEventListener('visibilitychange',visibility);
  return()=>{disposed=true;document.removeEventListener('visibilitychange',visibility);release()};
 },[enabled,attempt,supported]);
 if(!supported)return null;
 const active=status==='active'||status==='waiting';
 return <div className="kitchen-screen-awake">
  <button className="text-button" type="button" aria-pressed={status==='active'} onClick={()=>{
   if(active)setEnabled(false);else{setEnabled(true);retry(n=>n+1)}
  }}>{active?w('Экранның сөнуіне рұқсат беру','Разрешить выключение экрана'):w('Экранды қосулы ұстау','Держать экран включённым')}</button>
  {status!=='off'&&<p role="status">{status==='active'?w('Бұл бет ашық тұрғанда экран қосулы қалады.','Экран остаётся включённым, пока эта страница видима.'):
   status==='waiting'?w('Құрылғыдан растауды күтеміз…','Ожидаем подтверждение устройства…'):
   status==='paused'?w('Құрылғы экранды қосулы ұстауды тоқтатты. Қайта қосуға болады.','Устройство сняло удержание экрана. Можно включить повторно.'):
   w('Құрылғы экранды қосулы ұстауға рұқсат бермеді. Қайта көріңіз.','Устройство отказало в удержании экрана. Можно попробовать ещё раз.')}</p>}
 </div>;
}
