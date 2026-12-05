"""Read the same historical table set before and after a fixture upgrade."""
from sqlalchemy import select

from apps.api import migrations
from apps.api.db import Base


# Only tables that existed in each tested source version belong in the preservation
# comparison. New mapped models can be imported before a fixture creates its old DB.
_TABLES_AT_0006 = (
    *migrations.LEGACY_TABLE_NAMES, 'organizations', *migrations.IMPORT_TABLE_NAMES,
    *migrations.SOURCE_TABLE_NAMES, *migrations.STOCK_TABLE_NAMES,
)
_ADDITIONS = {
    7: migrations.RECIPE_TABLE_NAMES,
    8: migrations.COUNT_ANCHOR_TABLE_NAMES,
    9: migrations.PRODUCTION_TABLE_NAMES,
    10: migrations.PROFILE_TABLE_NAMES,
    11: migrations.CLOSURE_TABLE_NAMES,
    12: migrations.WORKDAY_TABLE_NAMES,
}


def historical_table(name, source_version):
    if name == 'plans' and source_version < 28:
        return migrations._PLAN_V1
    if name == 'jobs' and source_version < 5:
        return migrations._JOB_V1
    return Base.metadata.tables[name]


def snapshot_rows(engine, source_version):
    if not 6 <= source_version <= 12:
        raise ValueError(f'Unsupported historical snapshot version: {source_version}')
    names = list(_TABLES_AT_0006)
    for version in range(7, source_version + 1):
        names.extend(_ADDITIONS[version])
    rows = {}
    with engine.connect() as db:
        for name in names:
            table = historical_table(name, source_version)
            result = db.execute(select(table).order_by(*table.primary_key.columns)).mappings()
            rows[name] = [dict(row) for row in result]
    return rows
