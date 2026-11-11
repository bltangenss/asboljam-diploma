import {Component,Suspense,type ReactNode} from 'react';
import type {Lang} from './shared';
import './route-loading.css';

type Props={scopeKey:string;lang:Lang;online:boolean;home:()=>void;reload:()=>void;children:ReactNode};

class RouteErrorBoundary extends Component<Props,{failed:boolean;scopeKey:string}>{
 state={failed:false,scopeKey:this.props.scopeKey};
 // Reset a failure on navigation without remounting healthy page content.
 // Pages retain their established scope keys and draft/receipt preservation rules.
 static getDerivedStateFromProps(props:Props,state:{scopeKey:string}){
  return props.scopeKey!==state.scopeKey?{failed:false,scopeKey:props.scopeKey}:null;
 }
 static getDerivedStateFromError(){return {failed:true}}
 render(){
  if(!this.state.failed)return this.props.children;
  const {lang,online,home,reload}=this.props,kk=lang==='kk';
  // A rejected lazy import is cached by React. An explicit full-page reload
  // obtains a fresh entry/chunk set; resetting this boundary alone cannot retry it.
  return <section className="route-module-state" role="alert">
   <h1>{kk?'Бөлімді ашу мүмкін болмады':'Не удалось открыть раздел'}</h1>
   <p>{kk?'Байланысты тексеріп, бетті жаңартыңыз немесе басты бетке оралыңыз.':'Проверьте подключение и обновите страницу или вернитесь на главную.'}</p>
   {!online&&<p>{kk?'Қазір желі жоқ. Жаңарту үшін байланыс қалпына келгенін күтіңіз.':'Сейчас нет сети. Дождитесь подключения перед обновлением.'}</p>}
   <div className="route-module-actions">
    <button className="button primary" onClick={reload} disabled={!online}>{kk?'Бетті жаңарту':'Обновить страницу'}</button>
    <button className="button secondary" onClick={home}>{kk?'Басты бетке':'На главную'}</button>
   </div>
  </section>;
 }
}

/** Only route content suspends. Session, scope and guarded navigation remain live. */
export default function RouteModule(props:Props){
 return <RouteErrorBoundary {...props}><Suspense fallback={
  <section className="route-module-state" role="status" aria-live="polite" aria-busy="true">
   <span className="spinner" aria-hidden="true"/>
   <h1>{props.lang==='kk'?'Бөлім ашылып жатыр…':'Открываем раздел…'}</h1>
   <p>{props.lang==='kk'?'Мәзір арқылы басқа бөлімге өте аласыз.':'Вы можете перейти в другой раздел через меню.'}</p>
  </section>
 }>{props.children}</Suspense></RouteErrorBoundary>;
}
