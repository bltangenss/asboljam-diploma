"""Queue a purchase from explicit portions; no forecast or kitchen plan is invented."""
from collections import defaultdict
from copy import deepcopy
from decimal import Decimal
import re
import uuid
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .accounts import lock_user
from .data_policy import ensure_rows
from .db import Audit, Idempotency, Job
from .importing import rows_for
from .lineage import capture_lineage
from .manual_procurement import checked_manual_basis
from .production import digest, reject
from .stock_dependencies import prepare_procurement_stock, procurement_collections
from .tenants import organization_active


class ManualProcurementInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: str = Field(pattern=r'^[A-Za-z0-9_-]{1,64}$')
    manual_basis_id: str = Field(pattern=r'^[A-Za-z0-9_-]{1,64}$')
    budget: Decimal = Field(ge=0, le=1000000000, max_digits=14, decimal_places=2)
    strategy: Literal['point'] = 'point'


def queue_manual_procurement(db, user, data, key, *, branch_access):
    if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', key):
        reject('IDEMPOTENCY_REQUIRED', 'Idempotency-Key тақырыбы қажет.', 422)
    actor = lock_user(db, user.id, user.organization_id)
    if not actor or not actor.active or not organization_active(db, actor.organization_id):
        reject('AUTH_REQUIRED', 'Сессияны жаңартыңыз.', 401)
    if actor.role not in ('admin', 'manager'):
        reject('ROLE_FORBIDDEN', 'Бұл әрекетке рұқсат жоқ.', 403)
    branch_access(db, actor, data.branch_id)
    basis = checked_manual_basis(db, actor.organization_id, data.branch_id, data.manual_basis_id, fresh=False)
    context = basis.document['execution_context']
    payload = data.model_dump(mode='json')
    signature = digest(dict(action='manual.procurement.queue.v1', payload=payload))
    previous = db.scalar(select(Idempotency).filter_by(organization_id=actor.organization_id, actor_id=actor.id, key=key))
    if previous:
        if previous.payload_hash != signature:
            reject('IDEMPOTENCY_CONFLICT', 'Кілт басқа сұрауға қолданылған.', 409)
        return previous.response, False
    checked_manual_basis(db, actor.organization_id, data.branch_id, data.manual_basis_id, current_day=True)
    snapshot = dict(manual_basis_evidence=deepcopy(basis.document), execution_context=deepcopy(context),
        **{kind: rows_for(db, actor.organization_id, kind, data.branch_id if kind == 'inventory_lots' else None)
           for kind in ('ingredients', 'recipes', 'inventory_lots', 'supplier_offers', 'suppliers')})
    for kind in ('ingredients', 'recipes', 'inventory_lots', 'supplier_offers', 'suppliers'):
        ensure_rows(context, snapshot[kind])
    target = basis.document['target_date']
    lots = snapshot['inventory_lots']
    snapshot['inventory_lots'] = [row for row in lots if row['snapshot_date'] == target]
    if not snapshot['inventory_lots']:
        raise HTTPException(422, dict(code='STALE_INVENTORY', message='Таңдалған күнге қойма қалдығын көрсетіңіз.',
            inventory=dict(required_snapshot_date=target,
                available_snapshot_dates=sorted({str(row.get('snapshot_date')) for row in lots})[-10:])))
    active_recipes = prepare_procurement_stock(db, actor, snapshot)
    meals = {row['meal_id']: row for row in basis.document['portions'] if row['portions'] > 0}
    required = {row['ingredient_id'] for row in snapshot['recipes'] if row['meal_id'] in meals}
    present = {row['ingredient_id'] for row in snapshot['inventory_lots']}
    if not required <= present:
        missing = sorted(required - present)
        catalog = {row['ingredient_id']: row for row in snapshot['ingredients']}
        uses = defaultdict(set)
        for row in snapshot['recipes']:
            if row['meal_id'] in meals and row['ingredient_id'] in required - present:
                uses[row['ingredient_id']].add(row['meal_id'])
        raise HTTPException(422, dict(code='INVENTORY_COVERAGE_REQUIRED',
            message='Қажетті әр ингредиенттің қалдығын көрсетіңіз. Жоқ жол нөл емес.',
            inventory=dict(required_snapshot_date=target, missing_count=len(missing), missing_ingredients=[
                dict(ingredient_id=item, ingredient_name=catalog.get(item, {}).get('ingredient_name'),
                     unit=catalog.get(item, {}).get('unit'),
                     meals=[dict(meal_id=meal, meal_name=meals[meal].get('meal_name')) for meal in sorted(uses[item])])
                for item in missing[:100]])))
    snapshot['input_lineage'] = capture_lineage(db, actor.organization_id,
        procurement_collections(snapshot, data.branch_id, target, active_recipes),
        inherited=basis.input_lineage, stock_dependencies=snapshot['stock_dependencies'])
    job = Job(id=uuid.uuid4().hex, organization_id=actor.organization_id, branch_id=data.branch_id,
              actor_id=actor.id, kind='procurement', payload=payload, snapshot=snapshot)
    response = dict(run_id=job.id, status='queued')
    db.add(job)
    db.add(Audit(id=uuid.uuid4().hex, organization_id=actor.organization_id, branch_id=data.branch_id,
        actor_id=actor.id, action='procurement.queued', entity_id=job.id,
        details=dict(demand_basis='manual_portions', manual_basis_id=basis.id)))
    db.add(Idempotency(id=uuid.uuid4().hex, organization_id=actor.organization_id, actor_id=actor.id,
                      key=key, payload_hash=signature, response=response))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        reject('MANUAL_PROCUREMENT_CONCURRENT_RETRY', 'Сұрауды сол кілтпен қайталаңыз.', 409)
    return response, True
