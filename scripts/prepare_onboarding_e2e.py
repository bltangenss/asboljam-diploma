"""Prepare an isolated empty REAL/TEST cabinet for browser onboarding verification."""
import argparse
import json
import os
from pathlib import Path
import secrets
import sys
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True, type=Path)
    parser.add_argument('--credentials-file', required=True, type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    directory = (root/'.cache').resolve()
    db_path, credentials = args.database.resolve(), args.credentials_file.resolve()
    for path, suffix in [(db_path,'.sqlite'),(credentials,'.json')]:
        if not path.is_relative_to(directory) or path.suffix != suffix or path.exists():
            raise SystemExit('A new file under the project .cache is required.')
        path.parent.mkdir(parents=True, exist_ok=True)
    with db_path.open('x'):
        pass
    os.environ['DATABASE_URL'] = 'sqlite:///' + db_path.as_posix()
    sys.path.insert(0, str(root))
    from apps.api.db import make_engine, migrate, sessions
    from apps.api.tenants import bootstrap_tenant, configure_real_source
    engine = make_engine(os.environ['DATABASE_URL'])
    migrate(engine)
    org = 'onboarding-browser-' + uuid.uuid4().hex[:12]
    email, password = org + '@fixture.invalid', secrets.token_urlsafe(24)
    branch = 'onboarding-branch'
    source = dict(source_id='artificial-first-day', mapping_version='fixture-v1')
    with sessions(engine).begin() as db:
        bootstrap_tenant(db, organization_id=org, name='Generated empty REAL TEST venue', timezone='Asia/Qyzylorda',
                         data_policy='unconfigured', email=email,password=password, operator_id='onboarding-fixture',
                         reason='Disposable browser verification with generated records')
        configure_real_source(db, organization_id=org, branch_id=branch, **source, purpose='test_fixture',
                              authorization_reference='generated-fixture-only', operator_id='onboarding-fixture',
                              reason='Generated test source with no business records')
    engine.dispose()
    with credentials.open('x', encoding='utf-8') as stream:
        json.dump(dict(organization_id=org, branch_id=branch, email=email, password=password, source=source,
                       data_origin='REAL', usage_mode='TEST'), stream)
    print('Created a new empty artificial REAL/TEST onboarding fixture.')


if __name__ == '__main__':
    main()
