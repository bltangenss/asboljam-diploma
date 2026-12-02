"""Read one location and one date from Poster's documented dash.getProductsSales.

Reference: https://github.com/joinposter/docs/blob/master/en/web/dash/getProductsSales.md
Only explicitly mapped piece counts enter the draft. Provider money, names and
employee or customer data are neither requested separately nor retained.
"""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
from time import monotonic
from urllib.parse import urlencode

from .day_close import DayCloseError


MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 2500
IDENTIFIER = re.compile(r'[A-Za-z0-9_-]{1,64}\Z')
POSTER_ID = re.compile(r'[0-9]{1,24}\Z')


def reject(code, status=422):
    messages = {
        'POSTER_UNAVAILABLE': 'Для этого филиала не настроено чтение Poster.',
        'POSTER_PROVIDER_ERROR': 'Poster не вернул подтверждённый отчёт. Проверьте подключение и повторите чтение.',
        'POSTER_REPORT_INVALID': 'Формат или объём отчёта Poster не поддерживается.',
    }
    raise DayCloseError(code, messages[code], status)


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


@dataclass(frozen=True)
class Binding:
    spot_id: str
    products: dict
    identity: str
    token: str = field(repr=False)


def binding_for(organization_id, branch_id, context):
    source = context.get('source')
    if context.get('data_origin') != 'REAL' or not source or source['branch_id'] != branch_id:
        return None
    path, token = os.environ.get('ASBOLJAM_POSTER_BINDING_FILE'), os.environ.get('ASBOLJAM_POSTER_READ_TOKEN', '')
    if not path or not token or len(token) > 1024 or not token.isascii() or any(ord(c) < 33 or ord(c) > 126 for c in token):
        return None
    try:
        with Path(path).open('rb') as file:
            raw = file.read(512 * 1024 + 1)
        if len(raw) > 512 * 1024:
            return None
        doc = json.loads(raw)
        expected = dict(organization_id=organization_id, branch_id=branch_id, source_id=source['source_id'],
                        mapping_version=source['mapping_version'], timezone=context['timezone'], usage_mode=context['usage_mode'])
        if not isinstance(doc, dict) or set(doc)!=set(expected)|{'spot_id','products'} or any(doc.get(k) != v for k, v in expected.items()):
            return None
        spot, rows = doc['spot_id'], doc['products']
        if not isinstance(spot,str) or not POSTER_ID.fullmatch(spot) or int(spot)==0 or not isinstance(rows,list) or not 0<len(rows)<=MAX_ROWS:
            return None
        products = {}
        for row in rows:
            key = row['product_id'], row['modification_id']
            if not all(isinstance(k,str) and POSTER_ID.fullmatch(k) for k in key) or key in products:
                return None
            if set(row)=={'product_id','modification_id','ignore'} and row['ignore'] is True:
                products[key] = None
            elif set(row)=={'product_id','modification_id','meal_id'} and isinstance(row['meal_id'],str) and IDENTIFIER.fullmatch(row['meal_id']):
                products[key] = row['meal_id']
            else:
                return None
        if not any(products.values()):
            return None
        return Binding(spot, products, fingerprint(doc), token)
    except (OSError, KeyError, ValueError, TypeError, RecursionError, UnicodeError):
        return None


def read_products(token, spot_id, business_date):
    day = business_date.strftime('%Y%m%d')
    query = urlencode(dict(token=token, spot_id=spot_id, date_from=day, date_to=day))
    connection = http.client.HTTPSConnection('joinposter.com', timeout=5)
    try:
        started = monotonic()
        connection.request('GET', '/api/dash.getProductsSales?' + query, headers={'Accept':'application/json'})
        response = connection.getresponse()
        if response.status != 200:
            reject('POSTER_PROVIDER_ERROR', 502)
        raw = bytearray()
        while len(raw) <= MAX_BYTES:
            if monotonic()-started > 15:
                reject('POSTER_PROVIDER_ERROR', 504)
            part = response.read1(min(65536, MAX_BYTES+1-len(raw)))
            if not part:
                break
            raw.extend(part)
        if len(raw) > MAX_BYTES:
            reject('POSTER_REPORT_INVALID', 502)
        doc = json.loads(raw, parse_float=Decimal)
        if not isinstance(doc, dict) or doc.get('error') or not isinstance(doc.get('response'), list):
            reject('POSTER_PROVIDER_ERROR', 502)
        return doc['response']
    except DayCloseError:
        raise
    except (OSError, http.client.HTTPException, UnicodeError, ValueError, RecursionError):
        # Never propagate a request target, vendor message or token into API logs.
        reject('POSTER_PROVIDER_ERROR', 502)
    finally:
        connection.close()


def mapped_sales(report, binding):
    if not isinstance(report, list) or len(report) > MAX_ROWS:
        reject('POSTER_REPORT_INVALID', 502)
    totals, seen, mapped, partial = defaultdict(int), set(), [], set()
    info = dict(spot_id=binding.spot_id, vendor_rows=len(report), mapped_rows=0, ignored_rows=0, unmapped=[], unsupported=[])
    for row in report:
        if not isinstance(row,dict):
            reject('POSTER_REPORT_INVALID', 502)
        key=tuple(str(row.get(k,'')) for k in ('product_id','modification_id'))
        if not all(POSTER_ID.fullmatch(k) for k in key):
            reject('POSTER_REPORT_INVALID', 502)
        item = dict(product_id=key[0],modification_id=key[1])
        if key in seen:
            info['unsupported'].append(dict(**item,reason='duplicate_product_modifier'))
            if binding.products.get(key):
                partial.add(binding.products[key])
            continue
        seen.add(key)
        if key not in binding.products:
            info['unmapped'].append(item)
            continue
        meal=binding.products[key]
        if meal is None:
            info['ignored_rows']+=1
            continue
        # Fractional quantities or sales by weight cannot be inferred as portions.
        value=str(row.get('count',''))
        if str(row.get('weight_flag',''))!='0' or row.get('unit')!='p':
            info['unsupported'].append(dict(**item,reason='not_piece_unit'))
            partial.add(meal)
        elif isinstance(row.get('count'),float) or not re.fullmatch(r'\d{1,10}(?:\.0{1,12})?',value):
            info['unsupported'].append(dict(**item,reason='not_whole_count'))
            partial.add(meal)
        else:
            count=int(Decimal(value))
            if totals[meal]+count>1_000_000_000:
                info['unsupported'].append(dict(**item,reason='count_out_of_range'))
                partial.add(meal)
            else:
                totals[meal]+=count
                info['mapped_rows']+=1
                mapped.append((*key,meal,count))
    # When variants map to one dish, a missing variant makes that dish's total
    # unknown. A dish with no observed variants is simply absent from the draft.
    for key,meal in binding.products.items():
        if meal in totals and key not in seen:
            partial.add(meal)
            info['unsupported'].append(dict(product_id=key[0],modification_id=key[1],reason='missing_mapped_variant'))
    for meal in partial:
        totals.pop(meal,None)
    return dict(sorted(totals.items())),info,fingerprint(sorted(mapped))
