import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET
import zipfile

from scripts import build_android_preview as preview


class AndroidPreviewTests(unittest.TestCase):
    def test_cli_rejects_private_url_without_echoing_the_input(self):
        command = [sys.executable, str(Path(preview.__file__)), '--api-url',
                   'https://user:EXAMPLE_PRIVATE_MARKER@pilot.invalid/api/v1', '--sdk', '.', '--jdk', '.', '--out', '.']
        attempt = subprocess.run(command, capture_output=True, text=True)
        self.assertEqual(attempt.returncode, 2)
        self.assertIn('without credentials', attempt.stderr)
        self.assertNotIn('EXAMPLE_PRIVATE_MARKER', attempt.stderr + attempt.stdout)

    def test_explicit_https_endpoint_and_device_loopback(self):
        for url in ('https://pilot.example.kz/api/v1', 'https://predas:8443/local/api/v1', 'https://[::1]:443/api/v1'):
            self.assertEqual(preview.https_endpoint(url), url)
        for url in (preview.USB_API, 'http://10.0.2.2:8000/api/v1', 'https://user:password@host/api/v1',
                    'https://host/api/v1?token=secret', 'https://host/api/v1#fragment', 'https://host:65536/api/v1',
                    'https://host/a/../api/v1', 'https://host\\evil/api/v1', 'https://host/a//api/v1',
                    'https://host/api/v2', 'https://host/%2e/api/v1', ' https://host/api/v1',
                    'https://wrong..example/api/v1', 'https://host:/api/v1'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                preview.https_endpoint(url)
        self.assertEqual(preview.USB_API, 'http://127.0.0.1:8000/api/v1')

    def test_https_forbids_cleartext_and_usb_only_adds_exact_device_loopback(self):
        for usb in (True, False):
            config = ET.fromstring(preview.network_policy(usb))
            self.assertEqual(config.find('base-config').attrib, {'cleartextTrafficPermitted':'false'})
            exceptions = config.findall('domain-config')
            self.assertEqual(len(exceptions), int(usb))
            if usb:
                self.assertEqual(exceptions[0].attrib, {'cleartextTrafficPermitted':'true'})
                domain, = exceptions[0].findall('domain')
                self.assertEqual((domain.text, domain.attrib), ('127.0.0.1', {'includeSubdomains':'false'}))

    def test_preview_changes_only_generated_release_and_separate_application_identity(self):
        with tempfile.TemporaryDirectory() as folder:
            mobile = Path(folder)
            settings = {'expo': {'name':'Predas', 'android':{'package':'kz.asboljam.demo'}, 'ios':{'bundleIdentifier':'kz.asboljam.demo'}}}
            (mobile/'app.json').write_text(json.dumps(settings), encoding='utf-8')
            preview.set_preview_identity(mobile)
            config = json.loads((mobile/'app.json').read_bytes())['expo']
            self.assertEqual((config['name'],config['android']['package'],config['ios']),
                             ('Predas Preview', preview.PACKAGE, settings['expo']['ios']))
            app = mobile/'android/app'
            (app/'src/main').mkdir(parents=True)
            main = app/'src/main/AndroidManifest.xml'
            main.write_bytes(b'<manifest/>')
            (app/'build.gradle').write_text('react {\n    bundleCommand = "export:embed"\n}\nandroid {\n}\n',encoding='utf-8')
            preview.configure_native(app, True)
            self.assertEqual(main.read_bytes(), b'<manifest/>')
            application = ET.parse(app/'src/release/AndroidManifest.xml').find('application')
            self.assertEqual(application.get(preview.ANDROID+'networkSecurityConfig'), '@xml/predas_preview_network')
            self.assertEqual(application.get(preview.ANDROID+'usesCleartextTraffic'), 'false')
            self.assertFalse((app/'src/debug').exists())
            self.assertIn('buildStagingDirectory', (app/'build.gradle').read_text(encoding='utf-8'))
            self.assertIn('CMAKE_JOB_POOL_COMPILE=predas_preview', (app.parent/'predas-preview.init.gradle').read_text(encoding='utf-8'))

    def test_embedded_bundle_requires_selected_endpoint_hermes_and_exactly_one_native_abi(self):
        with tempfile.TemporaryDirectory() as folder:
            apk = Path(folder)/'example.apk'
            good = preview.HERMES_MAGIC + b'\x00\x00' + preview.USB_API.encode()
            for bundle, abis, success in ((good, ['arm64-v8a'], True), (b'plain JS', ['arm64-v8a'], False),
                                         (preview.HERMES_MAGIC, ['arm64-v8a'], False), (good, ['x86_64'], False),
                                         (good, ['arm64-v8a','x86_64'], False)):
                with zipfile.ZipFile(apk, 'w') as archive:
                    archive.writestr('assets/index.android.bundle', bundle)
                    for abi in abis:
                        archive.writestr('lib/'+abi+'/libhermes.so', b'dummy')
                if success:
                    self.assertEqual(preview.embedded_assets(apk,'arm64-v8a',preview.USB_API)['hermes_bundle_bytes'],len(bundle))
                else:
                    with self.assertRaises(ValueError):
                        preview.embedded_assets(apk,'arm64-v8a',preview.USB_API)


if __name__ == '__main__':
    unittest.main()
