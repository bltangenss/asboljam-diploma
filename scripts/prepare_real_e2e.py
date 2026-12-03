"""Prepare an empty TEST-purpose source for the real-contract browser workflow.

Generated CSVs and credentials stay in ignored .cache. No enterprise data is used.
"""
import json
from pathlib import Path
import secrets
import sys
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from apps.api.db import make_engine, migrate, sessions
from apps.api.tenants import bootstrap_tenant, configure_real_source
from scripts.pilot_fixture import BRANCH, SOURCE, csv_text, dataset

def prepare_real_browser_fixture(factory):
    organization_id = 'real-contract-test-' + uuid.uuid4().hex[:12]
    email = organization_id + '@fixture.invalid'
    password = secrets.token_urlsafe(24)
    with factory.begin() as db:
        bootstrap_tenant(db, organization_id=organization_id, name='ARTIFICIAL contract fixture — not a business',
            timezone='Asia/Almaty', data_policy='unconfigured', email=email, password=password,
            operator_id='browser_fixture', reason='Artificial REAL-schema test fixture only')
        configure_real_source(db, organization_id=organization_id, **SOURCE, branch_id=BRANCH,
            authorization_reference='generated-fixture-not-enterprise-consent', purpose='test_fixture',
            operator_id='browser_fixture', reason='Exercise technical schema; no business or savings claimed')
    output = Path('.cache/real-e2e-login.json')
    output.parent.mkdir(exist_ok=True)
    fixture = dict(email=email, password=password, organization_id=organization_id, branch_id=BRANCH,
        origin='2026-03-31', target_date='2026-04-01', source=SOURCE,
        csvs={kind:csv_text(kind,rows) for kind,rows in dataset().items()})
    output.write_text(json.dumps(fixture, ensure_ascii=False), encoding='utf-8')
    print('Empty TEST-purpose source prepared in ignored .cache/real-e2e-login.json')


if __name__ == '__main__':
    engine = make_engine()
    try:
        migrate(engine)
        prepare_real_browser_fixture(sessions(engine))
    finally:
        engine.dispose()
