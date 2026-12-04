from hashlib import sha256
from types import SimpleNamespace
import unittest

from apps.api.supplier_order import SupplierOrderError, supplier_order_csv, supplier_order_text


def frozen_order():
    return SimpleNamespace(id='test-plan', branch_id='001', status='approved', version=7, result={
        'target_date': '2026-01-01', 'constraints_valid': True,
        'lines': [
            dict(supplier_id='007', supplier_name='Сүт\nФерма', ingredient_id='02', unit='L', packs=3,
                 pack_qty='0.125', purchased_qty='0.375', unit_cost_kzt='1.12345678901234567890',
                 line_cost_kzt='0.42129629587962962958750'),
            dict(supplier_id='007', supplier_name='Сүт\nФерма', ingredient_id='01', unit='kg', packs=1,
                 pack_qty='1', purchased_qty='1', unit_cost_kzt='0', line_cost_kzt='0'),
            dict(supplier_id='008', supplier_name='private supplier', ingredient_id='03', internal_comment='private memo'),
        ],
        'requirements': [dict(ingredient_id='02', ingredient_name='=Сүт,\n2%'), dict(ingredient_id='01', ingredient_name='Күріш')],
        'reason': 'private decision', 'budget': '9999999',
    })


class SupplierOrderMessageTests(unittest.TestCase):
    def test_legacy_csv_bytes_in_both_languages(self):
        """Digests of the original CSV formatter on this fixed, multiline input."""
        source = dict(data_origin='REAL', usage_mode='TEST')
        for language, digest in {
            'ru': '9579406425863b82462692c5eb354ed0ffacd4918ff99cabe20e2a796547e74a',
            'kk': '141b5801f94d4f57dd4271bc649b9fb5dda67b55fa736b832edc07a2fe73000a',
        }.items():
            with self.subTest(language=language):
                csv = supplier_order_csv(frozen_order(), '007', 7, language, source)
                self.assertEqual(sha256(csv.encode()).hexdigest(), digest)

    def test_messages_keep_fractional_zeros_and_single_line_labels_and_exclude_private_fields(self):
        for lang, total, label in [('ru', 'Итого', 'Тестовая заявка'), ('kk', 'Барлығы', 'Сынақ өтінімі')]:
            with self.subTest(lang=lang):
                doc = supplier_order_text(frozen_order(), '007', 7, lang, dict(data_origin='REAL', usage_mode='TEST'))
                self.assertEqual(doc.splitlines()[0], label+' (REAL / TEST)')
                self.assertTrue(doc.endswith(total+' · 0.42129629587962962958750 ₸'))
                for value in ('Сүт Ферма [007]', '=Сүт, 2% [02]', 'Күріш [01]', '1.12345678901234567890 ₸/L',
                              '0.125 L = 0.375 L', '0 ₸/kg · 0 ₸'):
                    self.assertIn(value, doc)
                for value in ('private', '9999999', '008', '\nФерма', '\n2%', '\ufeff'):
                    self.assertNotIn(value, doc)

    def test_text_and_csv_reject_the_same_incomplete_evidence(self):
        plan = frozen_order()
        plan.result['lines'][0]['unit_cost_kzt'] = None
        for formatter in (supplier_order_csv, supplier_order_text):
            with self.subTest(formatter=formatter.__name__), self.assertRaises(SupplierOrderError) as failure:
                formatter(plan, '007', 7, 'kk', dict(data_origin='SYNTHETIC', usage_mode='DEMO'))
            self.assertEqual(failure.exception.code, 'SUPPLIER_ORDER_INCOMPLETE')
