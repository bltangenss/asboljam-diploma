import hashlib
import json
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET
import zipfile

from scripts import build_android_preview as preview


class AndroidPreviewTests(unittest.TestCase):
    def source_zip(self, folder, *, remove_entry=None, altered=None, omit=None, extra_info=None, working=False):
        release=preview.package_release
        files={name:('example '+name+'\n').encode() for name in release.REQUIRED | preview.REQUIRED_INPUTS}
        files.update({'apps/mobile/src/workspace.ts':b'\x00exact\r\n', 'packages/api-client-extra/other.ts':b'outside',
                      'apps/mobile-other/other.ts':b'outside', 'apps/mobile/.env.example':b'# example\n'})
        if extra_info:
            files[extra_info.filename.removeprefix(release.ARCHIVE_ROOT)]=b'example'
        if omit:
            del files[omit]
        commit='a'*40
        mode='working_tree_snapshot' if working else 'committed_blobs'
        manifest={'packaging_mode':mode,'base_commit':commit,'source_commit':None if working else commit,
                  'includes_uncommitted_changes':working,'source_bytes':release.SOURCE_BYTES[mode],
                  'deleted_tracked_paths':[], 'sizes_bytes':{n:len(b) for n,b in files.items()},
                  'files':{n:hashlib.sha256(b).hexdigest() for n,b in files.items()}}
        path=folder/'source.zip'
        with zipfile.ZipFile(path,'w') as archive:
            for name,content in files.items():
                if name==remove_entry:
                    continue
                member=release.ARCHIVE_ROOT+name
                archive.writestr(extra_info if extra_info and extra_info.filename==member else member,
                                 b'!'*len(content) if name==altered else content)
            archive.writestr(release.ARCHIVE_ROOT+release.MANIFEST_NAME,json.dumps(manifest))
        return path,files

    def test_copy_committed_zip_without_git_uses_only_build_sources_and_returns_blob_ids(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);work=root/'staging';work.mkdir()
            path,files=self.source_zip(root)
            digest=hashlib.sha256(path.read_bytes()).hexdigest()
            expected={name:data for name,data in files.items()
                      if name.startswith(('apps/mobile/','packages/api-client/')) or name==preview.GRADLE_INIT}
            with patch.object(preview, 'git', side_effect=AssertionError('Git must not be needed')):
                commit,objects,archive_digest=preview.copy_archive_sources(path,work,digest.upper())
            self.assertEqual((commit,archive_digest),('a'*40,digest))
            self.assertEqual({p.relative_to(work).as_posix():p.read_bytes() for p in work.rglob('*') if p.is_file()},expected)
            self.assertEqual(objects,{n:hashlib.sha1(b'blob '+str(len(b)).encode()+b'\0'+b).hexdigest() for n,b in expected.items()})
            other=root/'without-external';other.mkdir()
            self.assertEqual(preview.copy_archive_sources(path,other),(commit,objects,digest))

    def test_corruption_missing_member_wrong_external_digest_and_uncommitted_archive_are_refused_before_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);work=root/'staging';work.mkdir()
            for kwargs,external,error in [({'altered':'README.md'},None,'checksum mismatch'),
                                          ({'remove_entry':'apps/mobile/App.tsx'},None,'manifest file list'),
                                          ({'omit':preview.GRADLE_INIT},None,'build inputs are missing'),
                                          ({},'0'*64,'supplied digest'),({'working':True},None,'committed revision')]:
                with self.subTest(kwargs=kwargs,external=external):
                    path,_=self.source_zip(root,**kwargs)
                    with self.assertRaisesRegex((ValueError,SystemExit),error):
                        preview.copy_archive_sources(path,work,external)
                    self.assertEqual(list(work.iterdir()),[])

    def test_zip_replaced_after_verification_does_not_change_build_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            path, files = self.source_zip(folder)
            expected = hashlib.sha256(path.read_bytes()).hexdigest()
            verify = preview.package_release.verify_archive

            def replace_supplied_zip(snapshot, **kwargs):
                result = verify(snapshot, **kwargs)
                path.write_bytes(b'replacement')
                return result

            work = folder / 'staging'
            with patch.object(preview.package_release, 'verify_archive', side_effect=replace_supplied_zip):
                _, _, digest = preview.copy_archive_sources(path, work, expected)
            self.assertEqual(digest, expected)
            self.assertEqual((work / 'apps/mobile/src/workspace.ts').read_bytes(), files['apps/mobile/src/workspace.ts'])

    def test_zip_rejects_nonregular_or_private_entries_and_windows_path_aliases_before_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);work=root/'staging';work.mkdir()
            for name,is_link in [('apps/mobile/link.ts',True),('apps/mobile/.ENV.local',False),
                                 ('apps/mobile/App.tsx.',False),('apps/mobile/CON.ts',False)]:
                with self.subTest(name=name):
                    info=zipfile.ZipInfo('AsBoljam/'+name)
                    if is_link:
                        info.create_system=3;info.external_attr=(stat.S_IFLNK | 0o777)<<16
                    path,_=self.source_zip(root,extra_info=info)
                    with self.assertRaises((ValueError,SystemExit)):
                        preview.copy_archive_sources(path,work)
                    self.assertEqual(list(work.iterdir()),[])

    def test_zip_and_revision_are_exclusive_and_hash_requires_a_zip(self):
        cli=[sys.executable,'-I',str(Path(preview.__file__)), '--usb','--sdk','.','--jdk','.','--out','.']
        for args,needle in [(['--revision','HEAD','--source-zip','x.zip'],'not allowed with'),
                            (['--expected-sha256','a'*64],'requires --source-zip'),
                            (['--source-zip','x.zip','--expected-sha256','bad'],'64-digit')]:
            with self.subTest(args=args):
                proc=subprocess.run(cli+args,capture_output=True,text=True)
                self.assertEqual(proc.returncode,2);self.assertIn(needle,proc.stderr)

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
