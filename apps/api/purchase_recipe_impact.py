"""Change in one ingredient's input cost per serving at one supplier's two prices."""
from collections import defaultdict
from fractions import Fraction

from sqlalchemy import and_, func, select

from .cost_insights import _rounded
from .data_policy import ensure_rows
from .db import ImportEvidence, Record, RecordRevision
from .lineage import row_digest
from .stock import StockError, decimal_text, quantity
from .stock_recipes import active_on_date, check_activation_source


def catalog(db, org, kind, context, *, verify_source=False):
    """For real CSV, bind current content to its last committed version and source."""
    scope = (Record.organization_id==org, Record.kind==kind)
    if not verify_source or context['data_origin']!='REAL':
        rows = [(row,True) for row in db.scalars(select(Record.data).where(*scope))]
    else:
        v = RecordRevision
        match = (v.organization_id==Record.organization_id, v.kind==Record.kind, v.natural_key==Record.natural_key)
        latest = select(func.max(v.revision)).where(*match).correlate(Record).scalar_subquery()
        evidence = ImportEvidence
        query = (select(Record.data,v.after_sha256,evidence.source).where(*scope)
                 .outerjoin(v,and_(*match,v.revision==latest,v.record_id==Record.id))
                 .outerjoin(evidence,and_(evidence.batch_id==v.batch_id,evidence.organization_id==org,
                                          evidence.kind==kind,evidence.committed_at.is_not(None))))
        rows = []
        for row, digest, source in db.execute(query):
            trusted = bool(source and source.get('source_contract')==context['source'] and
                           all(source.get(k)==context[k] for k in ('data_origin','usage_mode','timezone','currency')) and
                           digest==row_digest(row))
            rows.append((row,trusted))
    ensure_rows(context,(row for row,_ in rows))
    return rows


def applicable_recipe(rows, ingredients, version, *, dated):
    if not version or not rows:
        return None
    parts = {}
    for row in rows:
        key = row.get('ingredient_id')
        current = ingredients.get(key)
        if not current or key in parts or current.get('unit') not in ('kg','L'):
            return None
        if dated and row.get('unit')!=current['unit']:
            return None
        try:
            net = quantity(row.get('net_qty_per_portion'),positive=True,allow_zero=False)
            yield_factor = quantity(row.get('captured_yield_factor') if dated else current.get('yield_factor'),
                                    positive=True,allow_zero=False)
        except StockError:
            return None
        if yield_factor>1:
            return None
        parts[key] = (current['unit'],net,yield_factor)
    return version,parts


def recipe_impacts(db, org, branch, day, context, changes):
    # One scoped snapshot of the menu and recipe book for the displayed price changes.
    meals = catalog(db,org,'meals',context,verify_source=True)
    active = active_on_date(db,org,branch,day)
    dated = any(meal['meal_id'] in active for meal,_ in meals)
    ingredients = {row['ingredient_id']:row for row,trusted in catalog(db,org,'ingredients',context,verify_source=not dated)
                   if trusted}
    csv = defaultdict(list)
    if not dated:
        for row, trusted in catalog(db,org,'recipes',context,verify_source=True):
            csv[row['meal_id']].append((row,trusted))
    resolved = []
    for meal, trusted in meals:
        meal_id = meal['meal_id']
        if dated:
            entry = active.get(meal_id)
            if entry is None:
                continue
            check_activation_source(entry,context)
            recipe = applicable_recipe(entry.rows,ingredients,entry.recipe_version,dated=True)
        else:
            members = csv[meal_id]
            versions = {row.get('recipe_version') for row,_ in members}
            if len(versions)!=1 or not all(ok for _,ok in members):
                continue
            recipe = applicable_recipe([row for row,_ in members],ingredients,versions.pop(),dated=False)
        if trusted and recipe:
            resolved.append((meal, *recipe))

    for change in changes:
        ingredient = change['ingredient_id']
        delta = Fraction(change['delta_kzt'])
        assessed, ranked = 0,[]
        for meal,version,parts in resolved:
            component = parts.get(ingredient)
            if component is not None:
                unit, net, yield_factor = component
                if unit!=change['unit']:
                    continue
                exact = delta*Fraction(net)/Fraction(yield_factor)
                ranked.append((exact,meal['meal_id'],dict(meal_id=meal['meal_id'],meal_name=meal.get('meal_name') or meal['meal_id'],
                    recipe_version=version,net_qty_per_portion=decimal_text(net),yield_factor=decimal_text(yield_factor),
                    delta_per_portion_kzt=_rounded(exact))))
            assessed += 1
        ranked.sort(key=lambda item:(-item[0],item[1]))
        change['recipe_impact'] = dict(recipe_date=day,recipe_mode='dated_activations' if dated else 'canonical_csv',
            menu_meals=len(meals),assessed_meals=assessed,unassessed_meals=len(meals)-assessed,affected_total=len(ranked),
            meals=[row for _,_,row in ranked[:10]])
