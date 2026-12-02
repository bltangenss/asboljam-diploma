"""Explicit read of Poster till totals and version-checked prefill of the shift draft."""
from datetime import date
import hmac
import time
from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.exc import IntegrityError

from .accounts import lock_user
from .data_policy import policy_context
from .day_close import DayCloseError
from .day_close_transfer import TransferPreviewInput, commit_prefill, draft_state, proposal, transfer_receipt
from .db import AuthSession
from .poster_products import binding_for, fingerprint, mapped_sales, read_products
from .tenants import organization_active


class PosterDay(BaseModel):
    model_config = ConfigDict(extra='forbid')
    branch_id: str = Field(min_length=1, max_length=64)
    business_date: date
    expected_version: int = Field(strict=True, ge=0)


class PosterApply(PosterDay):
    proposal_sha256: str = Field(pattern=r'^[0-9a-f]{64}$')
    acknowledge_report_scope: bool = Field(strict=True)
    acknowledge_draft_only: bool = Field(strict=True)


def build_preview(db, user, data, context, binding, upstream):
    counts, info, selection_hash = mapped_sales(upstream, binding)
    # Locally configured meal IDs consist of identifier characters only. Reuse the
    # same draft merge and unknown-field protections as a manually supplied file.
    aggregate = 'meal_id,units_sold\n'+''.join(f'{meal},{qty}\n' for meal, qty in counts.items())
    source=context['source']
    normalized=TransferPreviewInput(**data.model_dump(include={'branch_id','business_date','expected_version'}),
        csv_text=aggregate,mapping={'columns':{'meal_id':'meal_id','units_sold':'units_sold'}},
        declared_data_origin='REAL',declared_sales_unit='portion',declared_currency='KZT',
        source={'source_id':source['source_id'],'mapping_version':source['mapping_version']},acknowledge_file_scope=True)
    report,draft=proposal(db,user,normalized,context)
    report.update(kind='poster_sales_transfer',poster=info)
    if info['unsupported'] or info['unmapped']:
        report.update(valid=False,can_apply=False,proposal_sha256=None)
    elif report['valid']:
        reviewed=fingerprint(dict(method='poster_products_v1',binding=binding.identity,selection=selection_hash,
            merged=report['proposal_sha256'],spot=binding.spot_id,summary=info))
        # Bind this preview to the credential that actually read it as well as
        # the branch map. A replacement vendor account can reuse the same IDs.
        report['proposal_sha256']=hmac.new(binding.token.encode('ascii'),reviewed.encode('ascii'),'sha256').hexdigest()
    return report,draft


def register_poster_day_routes(app, *, current, get_db, roles, branch_access, fail):
    def access(request,db,user,branch):
        if request.state.auth.kind!='web':
            fail('WEB_SESSION_REQUIRED','Откройте закрытие смены в веб-кабинете.',403)
        roles(user,'manager','admin')
        branch_access(db,user,branch)
        context=policy_context(db,user.organization_id)
        return context,binding_for(user.organization_id,branch,context)

    def problem(exc):
        raise HTTPException(exc.status,dict(code=exc.code,message=exc.message)) from None

    def checked_fetch(request,db,user,data,context,binding):
        draft_state(db,user,data,context)
        user_id,org_id,session_id=user.id,user.organization_id,request.state.auth.id
        source_id=fingerprint(context)
        # A slow POS connection must not hold the organization's write lock.
        db.rollback()
        reader=getattr(app.state,'poster_products_reader',read_products)
        vendor_rows=reader(binding.token,binding.spot_id,data.business_date)
        actor=lock_user(db,user_id,org_id)
        session=db.get(AuthSession,session_id,populate_existing=True)
        if (not actor or actor.organization_id!=org_id or not actor.active or not organization_active(db,org_id) or
                not session or session.user_id!=user_id or session.revoked or session.kind!='web' or session.expires_at<time.time()):
            fail('AUTH_REQUIRED','Войдите в кабинет повторно.',401)
        fresh,configured=access(request,db,actor,data.branch_id)
        if (not configured or configured.identity!=binding.identity or configured.token!=binding.token or
                fingerprint(fresh)!=source_id):
            fail('POSTER_BINDING_CHANGED','Подключение филиала изменилось. Прочитайте отчёт повторно.',409)
        return actor,fresh,*build_preview(db,actor,data,fresh,configured,vendor_rows)

    @app.get('/api/v1/day-close/poster/status')
    def status(request:Request,branch_id:str,user=Depends(current),db=Depends(get_db)):
        _,binding=access(request,db,user,branch_id)
        return dict(branch_id=branch_id,enabled=binding is not None)

    @app.post('/api/v1/day-close/poster/preview')
    def preview(data:PosterDay,request:Request,user=Depends(current),db=Depends(get_db)):
        context,binding=access(request,db,user,data.branch_id)
        if not binding:
            fail('POSTER_UNAVAILABLE','Для этого филиала не настроено чтение Poster.',409)
        try:
            _,_,report,_=checked_fetch(request,db,user,data,context,binding)
            return report
        except DayCloseError as exc:
            problem(exc)

    @app.post('/api/v1/day-close/poster/apply')
    def apply(data:PosterApply,request:Request,idempotency_key:Annotated[str,Header(min_length=1,max_length=128)],
              user=Depends(current),db=Depends(get_db)):
        context,binding=access(request,db,user,data.branch_id)
        if not binding:
            fail('POSTER_UNAVAILABLE','Для этого филиала не настроено чтение Poster.',409)
        if not idempotency_key.strip() or not (data.acknowledge_draft_only and data.acknowledge_report_scope):
            fail('POSTER_CONFIRM_REQUIRED','Подтвердите точку, день и перенос только в черновик.',422)
        digest=fingerprint(dict(action='day_close.poster_prefill_v1',binding=binding.identity,source=fingerprint(context),
                                request=data.model_dump(mode='json')))
        try:
            old=transfer_receipt(db,user,idempotency_key,digest)
            if old is not None:
                return old
            actor,context,report,draft=checked_fetch(request,db,user,data,context,binding)
            if not report['can_apply'] or report['proposal_sha256']!=data.proposal_sha256:
                fail('POSTER_REVIEW_REQUIRED','Отчёт или черновик изменился. Получите продажи повторно.',409)
            return commit_prefill(db,actor,data,context,report,draft,idempotency_key,digest,
                action='day_close.poster_sales_prefilled',extra=dict(provider='poster',spot_id=binding.spot_id,
                    vendor_rows=report['poster']['vendor_rows'],binding_sha256=binding.identity))
        except (DayCloseError,IntegrityError) as exc:
            db.rollback()
            # Return the exact existing receipt if the other request won this CAS.
            if isinstance(exc,IntegrityError) or exc.code=='STALE_VERSION':
                actor=current(request,db)
                fresh,configured=access(request,db,actor,data.branch_id)
                if configured and configured.identity==binding.identity and fingerprint(fresh)==fingerprint(context):
                    try:
                        old=transfer_receipt(db,actor,idempotency_key,digest)
                        if old is not None:
                            return old
                    except DayCloseError as conflict:
                        problem(conflict)
            if isinstance(exc,DayCloseError):
                problem(exc)
            fail('STALE_VERSION','Черновик изменился. Обновите данные.',409)
