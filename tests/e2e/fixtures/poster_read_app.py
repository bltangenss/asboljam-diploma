"""Uvicorn factory for the Poster browser test. Only the remote reader is replaced."""
import json
import os
from pathlib import Path


def build():
    cache = (Path(__file__).resolve().parents[3] / '.cache').resolve()
    fixture = Path(os.environ['PREDAS_POSTER_FIXTURE']).resolve()
    if not fixture.is_relative_to(cache) or fixture.parent == cache:
        raise ValueError('Use a new dedicated fixture directory under .cache.')
    doc = json.loads(fixture.read_text(encoding='utf-8'))
    database = Path(doc['database']).resolve()
    if (database.parent != fixture.parent or database.suffix != '.sqlite' or not database.is_file()
            or os.environ['DATABASE_URL'] != 'sqlite:///' + database.as_posix()
            or (doc['data_origin'], doc['usage_mode']) != ('REAL','TEST')
            or not doc['organization_id'].startswith('stock-browser-')):
        raise ValueError('An isolated REAL/TEST stock fixture is required.')
    binding = fixture.parent / 'poster-binding-fixture.json'
    upstream = fixture.parent / 'poster-vendor-fixture.json'
    source = doc['source']
    with binding.open('x', encoding='utf-8') as file:
        json.dump(dict(organization_id=doc['organization_id'], branch_id=doc['branch_id'], source_id=source['source_id'],
            mapping_version=source['mapping_version'], timezone='Asia/Qyzylorda', usage_mode='TEST', spot_id='7',
            products=[dict(product_id='17',modification_id='0',meal_id=doc['meal_id']),
                      dict(product_id='17',modification_id='2',meal_id=doc['meal_id']),
                      dict(product_id='18',modification_id='0',ignore=True)]),file)
    with upstream.open('x',encoding='utf-8') as file:
        json.dump([],file)
    os.environ['ASBOLJAM_POSTER_BINDING_FILE']=str(binding)
    os.environ['ASBOLJAM_POSTER_READ_TOKEN']='synthetic-browser-placeholder'
    from apps.api.main import create_app
    app=create_app(os.environ['DATABASE_URL'])

    def artificial_reader(token,spot_id,business_date):
        if token!='synthetic-browser-placeholder' or spot_id!='7':
            raise AssertionError('Fixture binding differs from the reviewed scope')
        reports=json.loads(upstream.read_text(encoding='utf-8'))
        return reports[business_date.isoformat()]

    app.state.poster_products_reader=artificial_reader
    return app
