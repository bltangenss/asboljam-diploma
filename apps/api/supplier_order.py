"""Build a supplier-facing CSV from one immutable approved purchase plan."""
from decimal import Decimal, InvalidOperation, localcontext

from .importing import safe_csv


HEADERS = {
    'kk': ('Деректер режимі', 'Филиал коды', 'Жоспарлы жеткізу күні', 'Жоспар', 'Нұсқа',
           'Жеткізуші коды', 'Жеткізуші', 'Тауар коды', 'Тауар', 'Қаптама саны',
           'Қаптама мөлшері', 'Өлшем бірлігі', 'Жалпы мөлшері', 'Бірлік бағасы, ₸', 'Сома, ₸'),
    'ru': ('Режим данных', 'Код филиала', 'Плановая дата поставки', 'План', 'Версия',
           'Код поставщика', 'Поставщик', 'Код товара', 'Товар', 'Упаковки',
           'Фасовка', 'Единица', 'Общее количество', 'Цена за единицу, ₸', 'Сумма, ₸'),
}
MODE_NAMES = {
    'kk': {'DEMO': 'Демонстрациялық өтінім', 'TEST': 'Сынақ өтінімі', 'PILOT': 'Пилоттық өтінім'},
    'ru': {'DEMO': 'Демонстрационная заявка', 'TEST': 'Тестовая заявка', 'PILOT': 'Пилотная заявка'},
}


class SupplierOrderError(ValueError):
    def __init__(self, code, status):
        super().__init__(code)
        self.code = code
        self.status = status


def _incomplete():
    return SupplierOrderError('SUPPLIER_ORDER_INCOMPLETE', 409)


def supplier_order_csv(plan, supplier_id, version, language, metadata):
    if plan.status != 'approved':
        raise SupplierOrderError('SUPPLIER_ORDER_NOT_APPROVED', 409)
    if plan.version != version:
        raise SupplierOrderError('STALE_VERSION', 409)
    origin, mode = metadata['data_origin'], metadata['usage_mode']
    if (origin, mode) not in {('SYNTHETIC', 'DEMO'), ('REAL', 'TEST'), ('REAL', 'PILOT')}:
        raise _incomplete()
    document = plan.result
    if not document.get('target_date') or document.get('constraints_valid') is not True:
        raise _incomplete()
    lines = [row for row in document.get('lines', []) if row.get('supplier_id') == supplier_id]
    if not lines:
        raise SupplierOrderError('SUPPLIER_ORDER_EMPTY', 404)
    names = {row['ingredient_id']: row.get('ingredient_name') for row in document.get('requirements', [])}
    columns = HEADERS[language]
    label = MODE_NAMES[language][mode]
    common = [f'{label} ({origin} / {mode})', plan.branch_id, document['target_date'], plan.id,
              version, supplier_id, lines[0].get('supplier_name') or supplier_id]
    output, amounts = [], []
    for row in lines:
        item = row.get('ingredient_id')
        if not item or row.get('unit') not in ('kg', 'L') or type(row.get('packs')) is not int or row['packs'] <= 0:
            raise _incomplete()
        values = [row.get(key) for key in ('pack_qty', 'purchased_qty', 'unit_cost_kzt', 'line_cost_kzt')]
        try:
            decimals = [Decimal(str(value)) for value in values]
        except InvalidOperation:
            raise _incomplete() from None
        if any(not d.is_finite() or d < 0 for d in decimals) or not all(decimals[:2]):
            raise _incomplete()
        amounts.append(decimals[-1])
        data = [*common, item, names.get(item) or item, row['packs'], values[0], row['unit'], *values[1:]]
        output.append(dict(zip(columns, data, strict=True)))
    # Keep fractional tenge from approved lines; only money is added across kg and L.
    with localcontext() as ctx:
        ctx.prec = max(28, max(a.adjusted() for a in amounts) - min(a.as_tuple().exponent for a in amounts)
                       + len(str(len(amounts))) + 2)
        total = format(sum(amounts), 'f')
    output.append({**dict(zip(columns, common)), columns[8]: 'Барлығы' if language == 'kk' else 'Итого',
                   columns[-1]: total})
    return safe_csv(output)
