import {useLayoutEffect, useRef, useState} from 'react';
import {importDecimal, type ManualImportProps} from './manualImport';

type MealRow = {key: string; id: string; name: string; price: string};
const emptyRow = (): MealRow => ({key: crypto.randomUUID(), id: '', name: '', price: ''});
const allowedId = /^[A-Za-z0-9_-]{1,64}$/;
const csvCell = (text: string) => '"' + text.replaceAll('"', '""') + '"';

export default function MenuEntry({c, disabled, confirmed, onControl, onInvalidate, onPreview, onNew}: ManualImportProps) {
  const w = (kk: string, ru: string) => c.lang === 'kk' ? kk : ru;
  const [rows, setRows] = useState<MealRow[]>(() => [emptyRow()]);
  const dirty = useRef(false);
  useLayoutEffect(() => {
    onControl({dirty: () => dirty.current, saved: () => {dirty.current = false;},
      discard: () => {dirty.current = false; setRows([emptyRow()]);}});
    return () => onControl({dirty: () => false, discard: () => {}, saved: () => {}});
  }, [onControl]);

  function change(next: MealRow[]) {
    dirty.current = true;
    onInvalidate();
    setRows(next);
  }
  function edit(key: string, field: 'id' | 'name' | 'price', value: string) {
    change(rows.map(row => row.key === key ? {...row, [field]: value} : row));
  }
  const origin = c.dataContext?.data_origin;
  const ids = rows.map(row => row.id.trim()).filter(Boolean);
  const duplicate = new Set(ids).size !== ids.length;
  const valid = !duplicate && rows.every(row => allowedId.test(row.id.trim()) && row.name.trim() &&
    importDecimal(row.price.trim()) !== null) && (origin === 'SYNTHETIC' || origin === 'REAL');
  function preview() {
    if (!valid || disabled || !origin || !c.online) return;
    const lines = rows.map(row => [row.id.trim(), csvCell(row.name.trim()), importDecimal(row.price.trim()), origin].join(','));
    void onPreview(['meal_id,meal_name,base_price_kzt,data_origin', ...lines].join('\n') + '\n');
  }
  if (confirmed) return <button className="button secondary" type="button" disabled={disabled} onClick={onNew}>
    {w('Тағы тағам қосу', 'Добавить ещё блюда')}
  </button>;
  return <section className="menu-entry" aria-label={w('Мәзірді қолмен енгізу', 'Ручной ввод меню')}>
    <p>{w('Мәзір осы ұйымның барлық бөлімшесіне ортақ. Тағамның атауы мен бағасы сақталады. Сатылымды ауысымды жабу кезінде енгізесіз.',
      'Это меню общее для филиалов организации. Добавление блюда сохраняет его название и цену. Продажи вы укажете при закрытии смены.')}</p>
    {rows.map((row, index) => <fieldset key={row.key} className="menu-entry-row" disabled={disabled}>
      <legend>{w('Тағам', 'Блюдо')} {index + 1}</legend>
      <div className="menu-entry-fields">
        <label>{w('Кассадағы код', 'Код блюда в кассе')}<input value={row.id} maxLength={64} autoComplete="off"
          onChange={e => edit(row.key, 'id', e.target.value)}/></label>
        <label>{w('Мәзірдегі атауы', 'Название в меню')}<input value={row.name} maxLength={255} autoComplete="off"
          onChange={e => edit(row.key, 'name', e.target.value)}/></label>
        <label>{w('Мәзір бағасы, ₸', 'Цена в меню, ₸')}<input value={row.price} inputMode="decimal" maxLength={32}
          autoComplete="off" onChange={e => edit(row.key, 'price', e.target.value)}/></label>
      </div>
      {rows.length > 1 && <button className="text-button" type="button" onClick={() => change(rows.filter(r => r.key !== row.key))}>
        {w('Жолды алып тастау', 'Убрать строку')}
      </button>}
    </fieldset>)}
    <p className="muted">{w('Касса болмаса, тағамға тұрақты код беріңіз. Латын әріптерін, цифрларды, дефис пен төменгі сызықты қолданыңыз. Алдыңғы нөлдер сақталады.',
      'Если кассы ещё нет, назначьте блюду постоянный код. Подойдут латинские буквы, цифры, дефис и нижнее подчёркивание. Начальные нули сохранятся.')}</p>
    {duplicate && <p className="alert warning" role="alert">{w('Әр тағамның коды әртүрлі болуы керек.', 'У каждого блюда должен быть свой код.')}</p>}
    {dirty.current && !valid && !duplicate && <p role="status">{w('Әр жолдағы кодты, атауды және нөлден кем емес бағаны тексеріңіз.',
      'Проверьте код, название и неотрицательную цену каждой строки.')}</p>}
    <div className="import-actions">
      <button type="button" className="button secondary" disabled={disabled} onClick={() => change([...rows, emptyRow()])}>
        {w('Жол қосу', 'Добавить строку')}
      </button>
      <button type="button" className="button primary" disabled={disabled || !valid || !c.online} onClick={preview}>
        {w('Мәзірді тексеру', 'Проверить меню')}
      </button>
    </div>
  </section>;
}
