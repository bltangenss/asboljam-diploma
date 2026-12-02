import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import generate_contracts


class DesignContractHashesTests(unittest.TestCase):
    def test_design_snapshot_survives_crlf_and_mixed_checkouts_but_changes_with_css(self):
        source = generate_contracts.ROOT / 'apps/web/src'
        with TemporaryDirectory() as temp:
            root = Path(temp)
            styles = root / 'apps/web/src'
            styles.mkdir(parents=True)
            for name in ('style.css', 'theme.css', 'predas.css'):
                (styles / name).write_bytes((source / name).read_bytes().replace(b'\r\n', b'\n'))
            extra = styles / 'extra.css'
            extra.write_bytes(b'/* theme */\n.panel {\n  color: teal;\n}')
            with patch.object(generate_contracts, 'ROOT', root):
                baseline = generate_contracts.design_tokens()
                for css in styles.glob('*.css'):
                    css.write_bytes(css.read_bytes().replace(b'\n', b'\r\n'))
                extra.write_bytes(extra.read_bytes().replace(b'\r\n', b'\n', 1))
                self.assertEqual(generate_contracts.design_tokens(), baseline)
                extra.write_bytes(extra.read_bytes().replace(b'teal', b'navy'))
                changed = generate_contracts.design_tokens()
            def extra_hash(report):
                return next(r['sha256'] for r in report['provenance']['additional_styles'] if r['source'].endswith('/extra.css'))
            self.assertNotEqual(extra_hash(changed), extra_hash(baseline))

    def test_input_provenance_still_hashes_the_exact_file_bytes(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / 'source.csv'
            original = b'id,name\r\n1,input\r\n'
            path.write_bytes(original)
            self.assertEqual(generate_contracts.sha(path), hashlib.sha256(original).hexdigest())
            path.write_bytes(original.replace(b'\r\n', b'\n'))
            self.assertNotEqual(generate_contracts.sha(path), hashlib.sha256(original).hexdigest())
