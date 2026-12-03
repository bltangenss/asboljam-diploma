/// <reference types="vite/client" />
import {useState} from 'react';
import {ChevronDown, ExternalLink} from 'lucide-react';
import basket from '../../../packages/reference-data/kz-bns-retail-2025/basket.json';
import extract from '../../../packages/reference-data/kz-bns-retail-2025/source_extract.csv?raw';
import {date, type Lang} from './shared';
import './public-retail-prices.css';

type Release = {month:string; published:string; url:string; prices:number[]; total:number};
const products = basket.products;
const catalog = 'https://stat.gov.kz/ru/industries/economy/prices/spreadsheets/?name=19087&year=2025';
const namesKK: Record<string,string> = {
  flour_kg:'Бірінші сұрыпты бидай ұны', rice_kg:'Ажарланған, жылтыратылған күріш', potato_kg:'Картоп',
  sunflower_oil_l:'Күнбағыс майы', eggs_10:'Бірінші санаттағы жұмыртқа',
};
const months = {
  kk:['қаңтар','ақпан','наурыз','сәуір','мамыр','маусым','шілде','тамыз','қыркүйек','қазан','қараша','желтоқсан'],
  ru:['январь','февраль','март','апрель','май','июнь','июль','август','сентябрь','октябрь','ноябрь','декабрь'],
};
// Restricted browser locale packs can render Kazakh month names as "M11".
const numberFormat = new Intl.NumberFormat('ru-RU');
const percentFormat = new Intl.NumberFormat('ru-RU',{
  signDisplay:'exceptZero', minimumFractionDigits:2, maximumFractionDigits:2,
});

function parseReleases(source:string): Release[] {
  // The checked-in extract has a fixed header, no quoted fields and whole-tenge observations.
  const [header, ...lines] = source.trim().split(/\r?\n/);
  const expected = ['month','published_on','workbook_url','xlsx_sha256','unit_heading_cell',...products.map(p=>p.code)];
  if (header !== expected.join(',') || lines.length !== 12) return [];
  const result: Release[] = [];
  for (const [index, line] of lines.entries()) {
    const [month, published, url, , , ...values] = line.split(',');
    if (month !== '2025-' + String(index + 1).padStart(2,'0') || !/^\d{4}-\d{2}-\d{2}$/.test(published)
      || (index > 0 && published <= result[index - 1].published)
      || !/^https:\/\/stat\.gov\.kz\/api\/iblock\/element\/\d+\/file\/ru\/$/.test(url)
      || values.length !== products.length || values.some(v => !/^[1-9]\d*$/.test(v))) return [];
    const prices = values.map(Number);
    const total = prices.reduce((sum, price, i) => sum + price * products[i].quantity, 0);
    if (!Number.isSafeInteger(total)) return [];
    result.push({month, published, url, prices, total});
  }
  return result;
}
const releases = parseReleases(extract);

function SourceLink({href, children}:{href:string; children:string}) {
  return <a href={href} target="_blank" rel="noreferrer">{children}<ExternalLink size={14} aria-hidden="true"/></a>;
}

export default function PublicRetailPrices({lang}:{lang:Lang}) {
  const w = (kk:string, ru:string) => lang === 'kk' ? kk : ru;
  const [day, setDay] = useState('2026-01-01');
  const available = /^\d{4}-\d{2}-\d{2}$/.test(day) ? releases.filter(r=>r.published <= day) : [];
  const current = available.at(-1), previous = available.at(-2);
  const amount = (n:number) => numberFormat.format(n);
  const month = (period:string) => {
    const [year, index] = period.split('-');
    const name = months[lang][Number(index) - 1];
    return lang === 'kk' ? year+' ж. '+name : name+' '+year;
  };
  const unit = (code:string) => code === '10_pcs' ? w('10 дана','10 шт.') : code === 'L' ? 'л' : 'кг';
  const quantity = (code:string, count:number) => count + (code === '10_pcs' ? ' × ' : ' ') + unit(code);
  const change = current && previous ? current.total - previous.total : null;
  const signed = (n:number) => (n > 0 ? '+' : '') + amount(n);

  return <details className="public-retail-prices" data-testid="public-retail-prices">
    <summary>
      <span><strong>{w('Қызылордадағы бөлшек сауда бағалары','Розничные цены Кызылорды')}</strong>
        <small>{w('Ұлттық статистика бюросының 2025 жылғы мұрағаты','Архив Бюро национальной статистики за 2025 год')}</small></span>
      <ChevronDown size={18} aria-hidden="true"/>
    </summary>
    <div className="public-retail-body">
      <p>{w('Қызылорда қаласындағы бес өнімнің бөлшек бағасымен есептелген шартты себет. Филиалдың сатып алу құны мен тапшылығы өз қойма деректері бойынша есептеледі.',
          'Условная корзина из пяти продуктов по розничным ценам города Кызылорды. Стоимость закупок и дефицит филиала рассчитываются по его собственным данным.')}</p>
      <label className="public-retail-date">
        {w('Қай күнге дейінгі жарияланымдарды көрсету керек?','Показать публикации, вышедшие к дате')}
        <input type="date" value={day} onChange={e=>setDay(e.target.value)}/>
      </label>
      <div role="status" aria-live="polite" className="public-retail-result">
        {current ? <>
          <p>{w('Бағалар тіркелген ай','Месяц наблюдения')} · <time dateTime={current.month}>{month(current.month)}</time></p>
          <div className="public-retail-total"><span>{w('Себеттің құны','Стоимость корзины')}</span>
            <strong data-testid="retail-total">{amount(current.total)} ₸</strong></div>
          {previous && change !== null ? <p data-testid="retail-change">{w('Алдыңғы аймен салыстырғанда','К предыдущему месяцу')} ({month(previous.month)}) · <strong>{signed(change)} ₸ ({percentFormat.format(change * 100 / previous.total)}%)</strong></p>
            : <p>{w('Мұрағаттағы алғашқы ай. Салыстыруға алдыңғы ай жоқ.','Первый месяц архива. Предыдущего месяца для сравнения нет.')}</p>}
          {current === releases.at(-1) && <p className="public-retail-notice">{w('Бұл мұрағаттағы соңғы шығарылым. Кейінгі бағалар мұнда қамтылмаған.','Это последний выпуск архива. Более поздние цены здесь не представлены.')}</p>}
        </> : <p>{!releases.length ? w('Мұрағат деректерін тексеру мүмкін болмады.','Не удалось проверить данные архива.')
          : day ? w('Таңдалған күнге дейін бұл мұрағаттан ешбір шығарылым жарияланбаған.','К выбранной дате ни один выпуск этого архива ещё не был опубликован.')
          : w('Жарияланымдарды көру үшін күнді таңдаңыз.','Выберите дату, чтобы увидеть доступные публикации.')}</p>}
      </div>
      {current && <>
        <table aria-label={w('Шартты себеттің құрамы','Состав условной корзины')}>
          <thead><tr><th scope="col">{w('Өнім және мөлшері','Продукт и количество')}</th>
            <th scope="col">{w('Бірлік бағасы','Цена единицы')}</th><th scope="col">{w('Сомасы','Сумма')}</th></tr></thead>
          <tbody>{products.map((p,i)=><tr key={p.code}>
            <th scope="row">{lang==='kk' ? namesKK[p.code] : p.label_ru}<small>{quantity(p.unit,p.quantity)}</small></th>
            <td>{amount(current.prices[i])} ₸<small>/ {unit(p.unit)}</small></td>
            <td>{amount(current.prices[i] * p.quantity)} ₸</td>
          </tr>)}</tbody>
        </table>
        <p className="public-retail-source"><SourceLink href={current.url}>{w('ҰСБ кестесі','Таблица БНС')+' (XLSX)'}</SourceLink>
          <span>{w('Жарияланған күні','Дата публикации')} · <time dateTime={current.published}>{date(current.published)}</time></span></p>
      </>}
      <SourceLink href={catalog}>{w('ҰСБ жарияланымдарының тізімі','Каталог публикаций БНС')}</SourceLink>
    </div>
  </details>;
}
