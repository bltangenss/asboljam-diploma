"""Run HGB with idle API/supervisor processes inside a Linux cgroup memory cap.

Run in the existing API Docker image with --memory=512m --memory-swap=512m,
the repository mounted read-only at /workspace, and --workdir /workspace.
Set ASBOLJAM_ENV=local, COOKIE_SECURE=false, DATABASE_URL=sqlite:///:memory:,
ALLOWED_ORIGINS=http://localhost:3000. This does not prove HTTP concurrency,
PostgreSQL pooling or cloud readiness; it reports the measured cgroup peak.
"""
import csv
import json
import os
from pathlib import Path
import subprocess
import sys
import time

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from apps.worker.calculation_process import run_calculation
import apps.worker.main

api=subprocess.Popen([sys.executable,'-c',
    'import apps.api.main; print("ready",flush=True); import time; time.sleep(180)'],
    stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
try:
    assert api.stdout.readline().strip()=='ready'
    def rows(name):
        with (root/'data/kz'/name).open(encoding='utf-8-sig',newline='') as source:
            return list(csv.DictReader(source))
    sales=[row for row in rows('daily_sales.csv') if row['branch_id']=='1']
    for row in sales:
        for key in ('units_sold','available_portions','stockout_flag','is_open','promo'):
            row[key]=int(row[key])
    start=time.monotonic()
    result=run_calculation({'branch_id':'1','origin':'2025-12-31','model':'hist_gradient_boosting'},
        {'sales':sales,'meals':rows('meals.csv')},'forecast',claim_active=lambda:True,timeout_seconds=150)
    assert len(result['predictions'])==12
    peak=int(Path('/sys/fs/cgroup/memory.peak').read_text())
    events=dict(line.split() for line in Path('/sys/fs/cgroup/memory.events').read_text().splitlines())
    assert int(events['oom_kill'])==0
    assert api.poll() is None
    print(json.dumps({'status':'passed','cgroup_limit_bytes':int(Path('/sys/fs/cgroup/memory.max').read_text()),
        'cgroup_peak_bytes':peak,'memory_events':events,'sales_rows':len(sales),
        'predictions':len(result['predictions']),'target_date':result['target_date'],
        'forecast_seconds':round(time.monotonic()-start,3),
        'scope':'Real HGB child plus separate idle API and worker supervisor; local Linux cgroup, no HTTP load or PostgreSQL pool.'}))
finally:
    api.terminate()
    try: api.wait(timeout=5)
    except subprocess.TimeoutExpired:
        api.kill(); api.wait()
