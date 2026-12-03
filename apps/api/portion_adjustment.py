"""Paired retrospective comparison against frozen observed sales for one dish."""
from datetime import date
from typing import Annotated, Literal

from fastapi import Depends, Query
from pydantic import BaseModel
from sqlalchemy import ForeignKey, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base, Forecast
from .decision_evaluation import portions
from .portion_replay import (HOLDOUT_DAYS, MAX_MEALS, METHOD, WEIGHTS, evaluate_cases,
                            evidence_scope, verify_rows)
from .procurement_overlap import PublicSource
from .production import SourceId, digest, forecast_context


class ForecastPortionEvidence(Base):
    __tablename__ = 'forecast_portion_evidence'
    forecast_id: Mapped[str] = mapped_column(String(64), ForeignKey('forecasts.id', ondelete='CASCADE'), primary_key=True)
    document: Mapped[dict] = mapped_column(JSON)


class DeviationScore(BaseModel):
    under_portions: int
    over_portions: int
    score: int
    below_days: int
    equal_days: int
    above_days: int


class CohortResult(BaseModel):
    cohort: Literal['all', 'no_stockout', 'stockout', 'unknown']
    observations: int
    baseline: DeviationScore | None
    adjusted: DeviationScore | None


class PortionAdjustment(BaseModel):
    forecast_id: str
    branch_id: str
    meal_id: str
    model: str | None
    origin: date | None
    target_date: date | None
    data_origin: str
    usage_mode: str
    source: PublicSource | None
    method: Literal['fixed_holdout_portion_offset_v1']
    status: Literal['ready', 'unavailable']
    reason: Literal['evidence_missing', 'evidence_invalid', 'meal_unverified'] | None
    data_hash: str | None
    evidence_sha256: str | None
    test_start: date | None
    test_end: date | None
    observations: int | None
    delta: int
    underage_weight: int
    overage_weight: int
    baseline_target_portions: int | None
    adjusted_target_portions: int | None
    cohorts: list[CohortResult]


def adjustment(db, forecast, meal_id, delta, underage_weight, overage_weight, context):
    result = forecast.result
    raw_meta = result.get('metadata')
    meta = raw_meta if isinstance(raw_meta, dict) else {}
    summary = meta.get('portion_adjustment')
    report = dict(forecast_id=forecast.id, branch_id=forecast.branch_id, meal_id=meal_id, model=result.get('model'),
                  origin=result.get('origin'), target_date=result.get('target_date'), method=METHOD,
                  data_hash=meta.get('data_hash') if isinstance(meta.get('data_hash'), str) else None,
                  data_origin=context['data_origin'], usage_mode=context['usage_mode'],
                  source=PublicSource.model_validate(context['source']).model_dump() if context.get('source') else None,
                  delta=delta, underage_weight=underage_weight, overage_weight=overage_weight,
                  status='unavailable', reason='evidence_missing', observations=None, evidence_sha256=None,
                  test_start=None, test_end=None, baseline_target_portions=None, adjusted_target_portions=None, cohorts=[])
    if raw_meta is not None and not isinstance(raw_meta, dict):
        return {**report, 'reason':'evidence_invalid'}
    if summary is None:
        return report
    report['reason'] = 'evidence_invalid'
    if not isinstance(summary, dict) or summary.get('status') != 'ready' or summary.get('version') != 1:
        return report
    saved = db.get(ForecastPortionEvidence, forecast.id)
    if saved is None:
        return report
    try:
        scope = evidence_scope(result)
        doc = saved.document
        if (doc['scope'] != scope or not isinstance(doc['meals'], dict) or not 1 <= len(doc['meals']) <= MAX_MEALS or
                summary['test_days'] != HOLDOUT_DAYS or len(doc['meals']) != summary['meal_count'] or
                summary['observations'] != summary['meal_count'] * HOLDOUT_DAYS or digest(doc) != summary['evidence_sha256']):
            return report
        targets = {p['meal_id']: p['point_forecast'] for p in result['predictions']}
        if set(targets) != set(doc['meals']) or len(targets) != len(result['predictions']):
            return report
        if meal_id not in targets:
            return {**report, 'reason':'meal_unverified'}
        base, rows = doc['meals'][meal_id]
        if type(base) is not int or base != portions(targets[meal_id]) or not verify_rows(rows):
            return report
    except (ValueError, TypeError, KeyError, OverflowError):
        return report
    return {**report, 'status':'ready', 'reason':None, 'test_start':scope['test_start'], 'test_end':scope['test_end'],
            'observations':len(rows), 'evidence_sha256':summary['evidence_sha256'], 'baseline_target_portions':base,
            'adjusted_target_portions':max(0, base+delta), 'cohorts':evaluate_cases(rows, delta, underage_weight, overage_weight)}


def register_portion_adjustment(app, *, current, get_db, roles, branch_access, scoped, fail):
    @app.get('/api/v1/forecasts/{forecast_id}/portion-adjustment', response_model=PortionAdjustment)
    def portion_adjustment(forecast_id: SourceId, branch_id: SourceId, meal_id: SourceId,
                           delta: Annotated[int, Query(ge=-50, le=50)],
                           underage_weight: Literal['1', '3'] = '1', overage_weight: Literal['1', '3'] = '1',
                           user=Depends(current), db=Depends(get_db)):
        roles(user, 'admin', 'manager', 'analyst')
        branch_access(db, user, branch_id)
        forecast = scoped(db, Forecast, user, forecast_id)
        if forecast.branch_id != branch_id:
            fail('BRANCH_MISMATCH', 'Болжам бөлімшесі сәйкес емес.', 422)
        weights = int(underage_weight), int(overage_weight)
        if weights not in WEIGHTS:
            fail('PORTION_WEIGHTS_INVALID', 'Салмақтардың рұқсат етілген жұбын таңдаңыз.', 422)
        if not isinstance(forecast.result, dict):
            fail('EXECUTION_CONTEXT_INVALID', 'Болжамның дерек көзі белгісіз.', 409)
        context = forecast_context(db, user.organization_id, forecast)
        return adjustment(db, forecast, meal_id, delta, *weights, context)
