"""Compare the anchored read with the complete journal on the same database."""
from copy import deepcopy
from unittest.mock import patch
import unittest

from sqlalchemy import event, insert, select, update

from apps.api import stock_service as service
from apps.api.db import StockLedger, StockMovement, User
from apps.api.stock import StockError, opening_state, replay
import test_stock_anchor as fixtures


def complete_history(db, ledger, anchors, anchor):
    return (), service._history(db, ledger, anchors), ()


def complete_position(ledger, history, target, anchors=(), sealed_units=()):
    """Reference opening from the full journal, including the ordinary replay on count dates."""
    catalog = service._frozen_catalog(ledger, history, anchors)
    anchor = service._selected_anchor(anchors, target)
    day = anchor.count_date if anchor else ledger.baseline_date
    rows = anchor.counted_rows if anchor else ledger.baseline_rows
    cutoff = anchor.through_movement_sequence if anchor else 0
    opening = opening_state(rows, branch_id=ledger.branch_id, snapshot_date=day,
                            data_origin=ledger.data_context['data_origin'], ingredients=catalog)
    return replay(opening, [r for r in history if r['sequence']>cutoff], baseline_date=day,
                  target_date=target, starting_sequence=cutoff, ingredients=catalog)


class AnchoredHistoryTests(unittest.TestCase):
    base=fixtures.StockAnchorTests
    setUp=base.setUp
    call=base.call
    open=base.open
    open_options=base.open_options
    snapshot=base.snapshot
    anchor=base.anchor
    anchor_command=base.anchor_command
    anchor_options=base.anchor_options

    def journal(self, counts=(1000,1000,8)):
        self.open()
        with self.factory() as db:
            ledger_id = db.scalar(select(StockLedger.id))
        query = dict(branch_id='001', kind='receipt', reason='Artificial receipt', source_reference='fresh',
                     lines=[dict(ingredient_id='flour',lot_id='001',expiry_date='2026-01-05',unit='kg',quantity='0.000000001')])
        normalized=self.call('preview_movement',**query,expected_version=1,business_date='2026-01-01')['entries']
        through=0
        # Two actually accepted counts. Only the fixture's long, otherwise identical,
        # prefix is bulk-inserted using entries signed by a genuine command preview.
        for block,count in enumerate(counts):
            day=('2026-01-01','2026-01-02','2026-01-04')[block]
            documents=[dict(id=f'm-{seq}',ledger_id=ledger_id,organization_id='A',branch_id='001',
                            sequence=seq,kind='receipt',business_date=day,entries=normalized,reason='Test',
                            actor_id='admin',source_reference=f'ref-{seq}') for seq in range(through+1,through+count+1)]
            if documents:
                with self.factory.begin() as db:
                    db.execute(insert(StockMovement),documents)
                    db.execute(update(StockLedger).where(StockLedger.id==ledger_id).values(version=StockLedger.version+count))
            through+=count
            if block<2:
                anchor_date=('2026-01-02','2026-01-04')[block]
                self.snapshot(count_date=anchor_date,amount=('8.000000001','0')[block])
                self.anchor(key=f'a-{block}',expected_version=through+block+1,count_date=anchor_date)
        return query | dict(expected_version=through+3,business_date='2026-01-05')

    @staticmethod
    def outcome(fn):
        try:
            return fn()
        except StockError as error:
            return error.code,error.status

    def compare(self,fn):
        with patch.object(service,'_position_history',side_effect=complete_history),\
             patch.object(service,'_position',side_effect=complete_position):
            expected=self.outcome(fn)
        result=self.outcome(fn)
        self.assertEqual(result,expected)
        return result

    def loaded(self,fn):
        seen=[]
        def on_load(obj,ctx):
            seen.append(obj.sequence)
        event.listen(StockMovement,'load',on_load)
        try:
            value=fn()
        finally:
            event.remove(StockMovement,'load',on_load)
        return value,seen

    def test_long_history_reads_only_needed_rows_and_preserves_the_whole_response(self):
        options=self.journal()
        preview=lambda:self.call('preview_movement',**options)
        position=lambda day:self.call('get_position',branch_id='001',opening_date=day)
        for day,expected in (('2026-01-01',8),('2026-01-02',8),('2026-01-03',1008),('2026-01-04',8),('2026-01-05',8)):
            with self.subTest(day=day):
                current=self.compare(lambda:position(day))
                value,rows=self.loaded(lambda:position(day))
                self.assertEqual(current,value)
                self.assertEqual(len(rows),expected)
        with patch.object(service,'_position_history',side_effect=complete_history):
            _,complete=self.loaded(preview)
        self.assertEqual(len(complete),2008)
        signed=self.compare(preview)
        self.assertEqual(self.loaded(preview)[1],list(range(2001,2009)))
        self.assertEqual(signed['sequence'],2009)
        self.assertEqual(signed['balances_before'][0]['on_hand_qty'],'0.000000008')
        self.assertEqual(signed['balances_after'][0]['on_hand_qty'],'0.000000009')
        def post():
            with self.factory() as db:
                from uuid import UUID
                with patch('apps.api.stock_service.uuid.uuid4',return_value=UUID(int=32)):
                    result=service.post_movement(db,db.get(User,'admin'),**options,expected_fingerprint=signed['preview_fingerprint'],
                                                 idempotency_key='hypothetical')
                db.rollback()
            return result
        self.assertEqual(self.compare(post)['sequence'],2009)
        for movement,allowed in (('m-2008',True),('m-2000',False),('m-1',False),('foreign',False)):
            params=options | dict(kind='reversal',lines=None,reverses_id=movement,source_reference='cancel')
            result=self.compare(lambda:self.call('preview_movement',**params))
            if allowed:
                self.assertEqual(result['entries'][0]['quantity_delta'],'-0.000000001')
            else:
                self.assertEqual(result[0], 'STOCK_MOVEMENT_NOT_FOUND' if movement=='foreign' else 'STOCK_REVERSAL_BEFORE_ANCHOR')
        for changes,code in (({'source_reference':'ref-1'},'STOCK_SOURCE_DUPLICATE'),
                             ({'source_reference':'ref-2008'},'STOCK_SOURCE_DUPLICATE'),
                             ({'expected_version':1},'STOCK_VERSION_CONFLICT'),
                             ({'business_date':'2026-01-03'},'STOCK_BACKDATED')):
            self.assertEqual(self.compare(lambda:self.call('preview_movement',**(options|changes)))[0],code)
        named=options | dict(receipt_basis='external_invoice',source_reference=None,supplier_invoice_number='invoice-8',
                             supplier_name='Artificial vendor')
        self.assertEqual(self.compare(lambda:self.call('preview_movement',**named))['supplier_invoice_number'],'invoice-8')

    def test_closed_scope_order_and_unit_corruption_still_fail_closed(self):
        opts=self.journal((3,2,1))
        for field,bad in (('branch_id','other'),('organization_id','B'),('business_date','2026-01-03'),('entries',None)):
            with self.subTest(field=field):
                with self.factory.begin() as db:
                    row=db.get(StockMovement,'m-1')
                    saved=deepcopy(getattr(row,field))
                    setattr(row,field,bad if field!='entries' else [dict(saved[0],unit='L')])
                self.assertEqual(self.compare(lambda:self.call('preview_movement',**opts))[0],'STOCK_HISTORY_INVALID')
                self.assertEqual(self.compare(lambda:self.call('get_position',branch_id='001',opening_date='2026-01-04'))[0],
                                 'STOCK_HISTORY_INVALID')
                with self.factory.begin() as db:
                    setattr(db.get(StockMovement,'m-1'),field,saved)

    def test_empty_tail_retains_count_date_explicit_zero_and_rejected_partial_count(self):
        opts=self.journal((1,2,0))
        latest=self.compare(lambda:self.call('get_position',branch_id='001',opening_date='2026-01-04'))
        self.assertEqual(latest['latest']['through_business_date'],'2026-01-04')
        self.assertEqual(latest['opening']['rows'][0]['on_hand_qty'],'0')
        self.assertEqual(self.loaded(lambda:self.call('preview_movement',**opts))[1],[])
        self.assertEqual(self.compare(lambda:self.call('get_position',branch_id='001',opening_date='2025-12-31'))[0],
                         'STOCK_DATE_BEFORE_BASELINE')
        from apps.api.importing import insert_rows
        with self.factory.begin() as db:
            insert_rows(db,'A','inventory_lots',[dict(branch_id='001',ingredient_id='flour',lot_id='only-other-lot',
                        snapshot_date='2026-01-05',expiry_date='2026-01-08',on_hand_qty='2',unit='kg',data_origin='SYNTHETIC')])
        incomplete=self.outcome(lambda:self.call('preview_count_anchor',branch_id='001',count_date='2026-01-05',
                                expected_version=opts['expected_version'],reason='Incomplete fixture'))
        self.assertEqual(incomplete[0],'STOCK_ANCHOR_INCOMPLETE')
        after=self.compare(lambda:self.call('get_position',branch_id='001',opening_date='2026-01-05'))
        self.assertEqual(after['latest'],latest['latest'])
        self.assertEqual([r['lot_id'] for r in after['opening']['rows']],['001'])

    def test_price_and_original_document_survive_a_later_count(self):
        from apps.api.db import StockReceiptPrice
        from apps.api.purchase_prices import latest_receipt_prices
        self.journal((1,2,0))
        with self.factory.begin() as db:
            first=db.get(StockMovement,'m-1')
            db.add(StockReceiptPrice(movement_id=first.id,supplier_name='Archived vendor',receipt_basis='external_invoice',
                                     invoice_ledger_id=first.ledger_id,supplier_invoice_number='00017',
                                     priced_lines=[dict(ingredient_id='flour',lot_id='001',unit_cost_kzt='103.125')]))
        current=self.call('get_position',branch_id='001',opening_date='2026-01-05')
        self.assertEqual(current['latest']['rows'][0]['on_hand_qty'],'0')
        record=self.call('list_movements',branch_id='001',cursor=2,limit=1)['items'][0]
        self.assertEqual((record['id'],record['supplier_invoice_number'],record['entries'][0]['unit_cost_kzt']),
                         ('m-1','00017','103.125'))
        with self.factory() as db:
            price=latest_receipt_prices(db,'A','001','2026-01-05')['flour']
            self.assertEqual((price['movement_id'],price['unit_cost_kzt']),('m-1','103.125'))
