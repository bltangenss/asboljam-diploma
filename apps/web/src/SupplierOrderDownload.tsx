import {useEffect, useRef, useState} from 'react';
import {ArrowDownToLine} from 'lucide-react';
import type {Lang} from './shared';

type Props = {planId: string; version: number; supplier: string; supplierName: string; lang: Lang};

export default function SupplierOrderDownload({planId, version, supplier, supplierName, lang}: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const w = (kk: string, ru: string) => lang === 'kk' ? kk : ru;
  const errors: Record<string, string> = {
    SUPPLIER_ORDER_INCOMPLETE: w('Жоспардағы деректер толық емес. Жоспарды қайта есептеңіз.', 'В сохранённом плане не хватает данных. Рассчитайте новый план.'),
    SUPPLIER_ORDER_NOT_APPROVED: w('Алдымен жоспарды бекітіңіз.', 'Сначала утвердите план.'),
    STALE_VERSION: w('Жоспар өзгерді. Бетті жаңартыңыз.', 'Версия изменилась. Обновите страницу.'),
    AUTH_REQUIRED: w('Қайта кіріңіз.', 'Войдите в кабинет ещё раз.'),
  };
  async function download() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    setBusy(true);
    try {
      const params = new URLSearchParams({supplier_id: supplier, version: String(version), language: lang});
      const response = await fetch('/api/v1/plans/'+encodeURIComponent(planId)+'/supplier-order?'+params,
        {credentials:'same-origin', cache:'no-store', signal:controller.signal});
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        throw new Error(failure.detail?.code || 'download');
      }
      if (!response.headers.get('Content-Type')?.startsWith('text/csv')) throw new Error('download');
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'order-'+planId+'-'+supplier+'-v'+version+'.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'download');
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <div className="supplier-order-download">
    <button type="button" className="text-button" disabled={busy} onClick={download}
      aria-label={w('Өтінімді жүктеу','Скачать заявку')+' · '+supplierName}>
      <ArrowDownToLine size={16} aria-hidden="true"/>
      {busy ? w('Жүктелуде…','Скачиваем…') : w('Жеткізушіге өтінім · CSV','Заявка поставщику · CSV')}
    </button>
    {error && <p role="alert">{errors[error] || w('Өтінім жүктелмеді. Қайталап көріңіз.', 'Не удалось скачать заявку. Попробуйте ещё раз.')}</p>}
  </div>;
}
