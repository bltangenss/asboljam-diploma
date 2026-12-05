import {useId, useLayoutEffect, useRef, useState} from 'react';
import {Copy, FileText} from 'lucide-react';
import type {Context,Lang} from './shared';
import SupplierContact from './SupplierContact';
import './supplier-order-message.css';

type Props = {organization:string; branch:string; planId:string; version:number; supplier:string; supplierName:string; lang:Lang;context?:Context;expectedName?:string};
type Preview = {status:'closed'|'loading'|'error'; message?:undefined} | {status:'ready'; message:string};

export default function SupplierOrderMessage({organization,branch,planId,version,supplier,supplierName,lang,context,expectedName}:Props) {
  const kk = lang === 'kk';
  const title = kk ? 'Жеткізушіге арналған мәтін' : 'Текст для поставщика';
  const panelId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const [preview,setPreview] = useState<Preview>({status:'closed'});
  const [error,setError] = useState('');
  const [copied,setCopied] = useState<'idle'|'copied'|'manual'>('idle');
  useLayoutEffect(() => () => { generation.current++; pending.current?.abort(); }, []);

  function close() {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    setPreview({status:'closed'});
    setCopied('idle');
    setError('');
  }

  async function load() {
    const request = ++generation.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setPreview({status:'loading'});
    setCopied('idle');
    setError('');
    try {
      const params = new URLSearchParams({supplier_id:supplier,version:String(version),language:lang,format:'text'});
      const res = await fetch('/api/v1/plans/'+encodeURIComponent(planId)+'/supplier-order?'+params,
        {credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{Accept:'text/plain'}});
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.detail?.code || 'unavailable');
      }
      if (res.headers.get('Content-Type')?.split(';')[0].trim() !== 'text/plain') throw new Error('unavailable');
      const scope = JSON.parse(res.headers.get('X-Predas-Order-Scope') || 'null');
      if (scope?.organization !== organization || scope.branch !== branch || scope.plan !== planId ||
          scope.version !== version || scope.supplier !== supplier || scope.language !== lang) throw new Error('unavailable');
      const message = await res.text();
      if (!message.trim()) throw new Error('unavailable');
      if (request === generation.current) setPreview({status:'ready',message});
    } catch (e) {
      if (request === generation.current) {
        setError(e instanceof Error ? e.message : 'unavailable');
        setPreview({status:'error'});
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  async function copy() {
    if (preview.status !== 'ready') return;
    const request = generation.current;
    try {
      await navigator.clipboard.writeText(preview.message);
      if (request === generation.current) setCopied('copied');
    } catch {
      if (request !== generation.current || !field.current) return;
      field.current.focus();
      field.current.select();
      setCopied('manual');
    }
  }

  const open = preview.status !== 'closed';
  const changed = error === 'STALE_VERSION' || error === 'SUPPLIER_ORDER_NOT_APPROVED';
  return <><div className={'supplier-order-message'+(open?' expanded':'')}>
    <button type="button" className="text-button" aria-label={title+' · '+supplierName}
      aria-expanded={open} aria-controls={panelId} onClick={open?close:load}>
      <FileText size={16} aria-hidden="true"/>{title}
    </button>
    <div id={panelId} hidden={!open}>
      {preview.status === 'loading' && <p role="status">{kk?'Өтінім жүктелуде…':'Загружаем заявку…'}</p>}
      {preview.status === 'error' && <><p role="alert">{changed
        ? (kk?'Жоспардың бекітілген нұсқасын қайта ашыңыз.':'Откройте действующую утверждённую версию плана.')
        : (kk?'Өтінім мәтінін ашу мүмкін болмады.':'Не удалось открыть текст заявки.')}</p>
        <button type="button" className="text-button" onClick={load}>{kk?'Қайта көру':'Повторить'}</button></>}
      {preview.status === 'ready' && <>
        <label>{kk?'Жіберер алдында тексеріңіз':'Проверьте перед передачей'}
          <textarea ref={field} readOnly value={preview.message} rows={8} dir="auto"/>
        </label>
        <button type="button" className="button secondary" onClick={copy}>
          <Copy size={16} aria-hidden="true"/>{kk?'Өтінімді көшіру':'Скопировать заявку'}</button>
        {copied !== 'idle' && <p role="status">{copied === 'copied'
          ? (kk?'Өтінім мәтіні көшірілді.':'Текст заявки скопирован.')
          : (kk?'Мәтін таңдалды. Құрылғыдағы «Көшіру» пәрменін қолданыңыз.':'Текст выделен. Используйте команду «Копировать» на устройстве.')}</p>}
      </>}
    </div>
  </div>{context&&context.branch===branch&&context.user?.organization_id===organization&&
    <SupplierContact c={context} supplier={supplier} displayName={supplierName} expectedName={expectedName}/>}</>;
}
