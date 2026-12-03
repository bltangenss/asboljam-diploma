"""Exact header meanings shared by the POS preparation tool and the day draft."""
from collections import defaultdict
from unicodedata import normalize


# Keep original headers as keys in previews and mappings. Match only explicit
# meanings: a total, generic quantity or display name does not identify a sale.
ALIASES = {
    'date': ('Дата', 'Дата продажи', 'Дата продаж', 'Дата смены', 'Күн', 'Сату күні', 'Ауысым күні'),
    'branch_id': ('Код филиала', 'ID филиала', 'Код подразделения', 'Филиал коды', 'Бөлімше коды'),
    'meal_id': ('Код блюда', 'ID блюда', 'Тағам коды', 'Тағамның коды'),
    'units_sold': ('Продано порций', 'Количество проданных порций', 'Сатылған порция саны', 'Сатылған порция'),
    'available_portions': ('Доступно порций', 'Доступные порции', 'Қолжетімді порция саны', 'Қолжетімді порциялар'),
    'stockout_flag': ('Блюдо закончилось', 'Признак дефицита', 'Тағам таусылды'),
    'is_open': ('Филиал открыт', 'Точка открыта', 'Филиал ашық', 'Бөлімше ашық'),
    'promo': ('Признак акции', 'Блюдо по акции', 'Акция белгісі'),
    'price_kzt': ('Цена порции, ₸', 'Цена порции, тг', 'Цена порции (KZT)', 'Цена порции в тенге',
                  'Порция бағасы, ₸', 'Бір порция бағасы, ₸', 'Порция бағасы (KZT)'),
    'data_origin': ('Происхождение данных', 'Деректердің шығу тегі'),
    'currency': ('currency_code', 'Валюта', 'Код валюты', 'Валюта коды'),
    'sales_unit': ('unit', 'Единица продажи', 'Единица продаж', 'Сату бірлігі', 'Сатылым бірлігі'),
}
SCOPE_FIELDS = frozenset(('date', 'branch_id', 'data_origin'))
UNIT_VALUES = {
    'currency': frozenset(('kzt', '₸', 'тенге', 'теңге')),
    'sales_unit': frozenset(('portion', 'порция', 'порций', 'порции', 'порц.')),
}


def normalized(value):
    return ' '.join(normalize('NFC', value.strip().lstrip('\ufeff')).casefold().split())


_MEANINGS = {normalized(alias): field for field, names in ALIASES.items()
             for alias in (field, field.replace('_', ' '), *names)}

MAPPING_MESSAGES = {
    'POS_SCOPE_AMBIGUOUS': 'Бір күнге, бөлімшеге немесе шығу тегіне бірнеше баған сәйкес келеді. Файлда әр өріске бір ғана расталған баған қалдырыңыз.',
    'POS_SCOPE_MAPPING_REQUIRED': 'Файлдағы күн, бөлімше және шығу тегі бағандарын өз өрістеріне сәйкестендіріңіз.',
    'POS_UNIT_MAPPING_INVALID': 'Валюта мен сату бірлігін сату деректерінің басқа өрісіне сәйкестендіруге болмайды.',
}


def classify(headers):
    by_field = defaultdict(list)
    scope, units = {}, {}
    for header in headers:
        field = _MEANINGS.get(normalized(header))
        if field is None:
            continue
        if field in UNIT_VALUES:
            units[header] = field
            continue
        by_field[field].append(header)
        if field in SCOPE_FIELDS:
            scope[header] = field
    return {
        'suggested_columns': {field: names[0] for field, names in by_field.items() if len(names) == 1},
        'ambiguous_columns': {field: names for field, names in by_field.items() if len(names) > 1},
        'scope_columns': scope,
        'unit_columns': units,
    }


def mapping_issue(info, columns):
    if SCOPE_FIELDS.intersection(info['ambiguous_columns']):
        return 'POS_SCOPE_AMBIGUOUS'
    if any(columns.get(field) != header for header, field in info['scope_columns'].items()):
        return 'POS_SCOPE_MAPPING_REQUIRED'
    if set(columns.values()).intersection(info['unit_columns']):
        return 'POS_UNIT_MAPPING_INVALID'
    return None
