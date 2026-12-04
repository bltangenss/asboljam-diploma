"""Build an internal Predas Android client from committed sources, with embedded JavaScript."""
import argparse
import hashlib
from ipaddress import IPv6Address
import json
import ntpath
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET
import zipfile

if __package__:
    from . import package_release
else:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import package_release


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = 'kz.asboljam.demo.preview'
USB_API = 'http://127.0.0.1:8000/api/v1'
ABIS = ('arm64-v8a', 'x86_64')
ANDROID = '{http://schemas.android.com/apk/res/android}'
HERMES_MAGIC = bytes.fromhex('c61fbc03c103191f')
SOURCE_ROOTS = ('apps/mobile', 'packages/api-client')
GRADLE_INIT = 'scripts/android-gradle.init.gradle'
REQUIRED_INPUTS = {GRADLE_INIT, 'apps/mobile/app.json', 'apps/mobile/package.json',
                   'apps/mobile/package-lock.json', 'apps/mobile/index.ts', 'apps/mobile/App.tsx',
                   'packages/api-client/index.ts'}


def https_endpoint(value):
    endpoint = urlsplit(value)
    if (not re.fullmatch(r'https://[A-Za-z0-9.\-:\[\]]+/[A-Za-z0-9._~/-]+', value)
            or not endpoint.hostname or endpoint.netloc.endswith(':') or endpoint.port == 0
            or not endpoint.path.endswith('/api/v1')
            or any(part in ('', '.', '..') for part in endpoint.path[1:].split('/'))):
        raise ValueError('Pass an HTTPS URL ending in /api/v1, without credentials, query or fragment.')
    if ':' in endpoint.hostname:
        IPv6Address(endpoint.hostname)
    elif (len(endpoint.hostname) > 253 or any(not re.fullmatch(r'[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?', label)
                                             for label in endpoint.hostname.split('.'))):
        raise ValueError('Invalid HTTPS server name.')
    return value


def git(*args):
    return subprocess.check_output(['git', '-C', str(ROOT), *args])


def copy_sources(revision, work):
    commit = git('rev-parse', '--verify', '--end-of-options', revision + '^{commit}').decode().strip()
    tree = git('ls-tree', '-rz', commit, '--', *SOURCE_ROOTS, GRADLE_INIT)
    objects = {}
    for entry in tree.split(b'\0'):
        if not entry:
            continue
        metadata, name = entry.split(b'\t', 1)
        mode, kind, oid = metadata.decode('ascii').split()
        path = Path(name.decode('utf-8'))
        if (mode not in ('100644', '100755') or kind != 'blob' or path.is_absolute()
                or '..' in path.parts or (path.name.startswith('.env') and path.name != '.env.example')):
            raise ValueError('Unexpected private or nonregular input in the mobile Git tree.')
        destination = work / path
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(git('cat-file', 'blob', oid))
        objects[path.as_posix()] = oid
    return commit, objects


def copy_archive_sources(source_zip, work, expected_sha256=None):
    # Verify a private copy and read only from those same bytes if the supplied ZIP gets replaced.
    with tempfile.TemporaryDirectory() as temp:
        snapshot = Path(temp)/'source.zip'
        shutil.copyfile(source_zip, snapshot)
        report = package_release.verify_archive(snapshot, expected_sha256=expected_sha256)
        commit = report['source_commit']
        if report['packaging_mode'] != 'committed_blobs' or not commit:
            raise ValueError('Android previews require a release ZIP made from a committed revision.')
        with zipfile.ZipFile(snapshot) as archive:
            manifest = json.loads(archive.read(package_release.ARCHIVE_ROOT + package_release.MANIFEST_NAME))
            package_release.check_paths(list(manifest['files']))
            names = sorted(name for name in manifest['files'] if name == GRADLE_INIT
                           or any(name.startswith(root+'/') for root in SOURCE_ROOTS))
            if not REQUIRED_INPUTS.issubset(names):
                raise ValueError('Android build inputs are missing from the release manifest.')
            windows_reserved = getattr(ntpath, 'isreserved', None)
            for name in names:
                if any(part.endswith(('.', ' ')) or (windows_reserved(part) if windows_reserved else PureWindowsPath(part).is_reserved())
                       or any(c in part for c in '<>"|?*') for part in name.split('/')):
                    raise ValueError('Nonportable Android input path in release manifest.')
            objects = {}
            algorithm = 'sha1' if len(commit) == 40 else 'sha256'
            for name in names:
                size = manifest['sizes_bytes'][name]
                blob = hashlib.new(algorithm, f'blob {size}\0'.encode('ascii'))
                destination = work / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(package_release.ARCHIVE_ROOT + name) as source, destination.open('xb') as target:
                    for chunk in iter(lambda: source.read(1024 * 1024), b''):
                        blob.update(chunk)
                        target.write(chunk)
                objects[name] = blob.hexdigest()
    return commit, objects, report['sha256']


def set_preview_identity(mobile):
    path = mobile/'app.json'
    config = json.loads(path.read_bytes())
    expo = config['expo']
    expo.update(name='Predas Preview', slug='asboljam-preview', scheme='asboljam-preview')
    expo['android']['package'] = PACKAGE
    path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def network_policy(usb):
    root = ET.Element('network-security-config')
    ET.SubElement(root, 'base-config', cleartextTrafficPermitted='false')
    if usb:
        domain = ET.SubElement(root, 'domain-config', cleartextTrafficPermitted='true')
        ET.SubElement(domain, 'domain', includeSubdomains='false').text = '127.0.0.1'
    return ET.tostring(root, encoding='utf-8', xml_declaration=True)


def configure_native(app, usb):
    # All changes are in the generated, private build tree. Only this application ID has this policy.
    overlay = app/'src/release'
    xml = overlay/'res/xml/predas_preview_network.xml'
    xml.parent.mkdir(parents=True)
    xml.write_bytes(network_policy(usb))
    ET.register_namespace('android', ANDROID[1:-1])
    root = ET.Element('manifest')
    ET.SubElement(root, 'application', {ANDROID+'usesCleartextTraffic': 'false',
                                        ANDROID+'networkSecurityConfig': '@xml/predas_preview_network'})
    manifest = overlay/'AndroidManifest.xml'
    if manifest.exists():
        raise ValueError('Review the new Expo release manifest before adding the preview network policy.')
    manifest.write_bytes(ET.tostring(root, encoding='utf-8', xml_declaration=True))
    gradle = app/'build.gradle'
    source = gradle.read_text(encoding='utf-8')
    if source.count('    bundleCommand = "export:embed"') != 1 or source.count('\nandroid {\n') != 1:
        raise ValueError('Review the changed Expo bundle configuration.')
    source = source.replace('    bundleCommand = "export:embed"',
                            '    bundleCommand = "export:embed"\n    extraPackagerArgs = ["--max-workers", "1"]')
    # The SDK's Ninja can reject Windows paths over 260 characters, even with OS long paths enabled.
    source = source.replace('\nandroid {\n', '\nandroid {\n    externalNativeBuild { cmake { buildStagingDirectory = rootProject.file("../../../cx") } }\n')
    gradle.write_text(source, encoding='utf-8')
    # AGP invokes Ninja directly. CMAKE_BUILD_PARALLEL_LEVEL alone does not bound simultaneous compilers.
    (app.parent/'predas-preview.init.gradle').write_text('''
gradle.beforeProject { p ->
    ["com.android.application", "com.android.library"].each { plugin ->
        p.pluginManager.withPlugin(plugin) {
            p.extensions.getByName("androidComponents").finalizeDsl { dsl ->
                dsl.defaultConfig.externalNativeBuild.cmake.arguments.addAll([
                    "-DCMAKE_JOB_POOLS=predas_preview=1", "-DCMAKE_JOB_POOL_COMPILE=predas_preview",
                    "-DCMAKE_JOB_POOL_LINK=predas_preview"
                ])
            }
        }
    }
}
''', encoding='utf-8')


def embedded_assets(apk, abi, endpoint):
    with zipfile.ZipFile(apk) as archive:
        if archive.testzip() is not None:
            raise ValueError('APK ZIP CRC failed.')
        native = {path.split('/')[1] for path in archive.namelist() if path.startswith('lib/') and path.endswith('.so')}
        bundle = archive.read('assets/index.android.bundle')
        if native != {abi} or not bundle.startswith(HERMES_MAGIC) or endpoint.encode('ascii') not in bundle:
            raise ValueError('Expected one ABI and a Hermes bundle with the selected API endpoint.')
        return {'abi': abi, 'hermes_bundle_bytes': len(bundle), 'hermes_bundle_sha256': hashlib.sha256(bundle).hexdigest()}


def build(args, work, out):
    sdk = Path(args.sdk).resolve(strict=True)
    jdk = Path(args.jdk).resolve(strict=True)
    suffix = '.exe' if os.name == 'nt' else ''
    java, keytool = (jdk/'bin'/(name + suffix) for name in ('java', 'keytool'))
    android_tools = sdk/'build-tools'/args.build_tools
    aapt = android_tools/('aapt2' + suffix)
    signer = android_tools/'lib/apksigner.jar'
    if not all(path.is_file() for path in (java, keytool, aapt, signer)):
        raise ValueError('JDK or Android build-tools are missing. See --jdk, --sdk and --build-tools.')
    node = shutil.which('node')
    npm = shutil.which('npm.cmd' if os.name == 'nt' else 'npm')
    if not node or not npm:
        raise ValueError('Node.js and npm are required.')
    endpoint = USB_API if args.usb else https_endpoint(args.api_url)
    archive_digest = None
    if args.source_zip is None:
        commit, inputs = copy_sources(args.revision, work)
    else:
        commit, inputs, archive_digest = copy_archive_sources(args.source_zip, work, args.expected_sha256)
    mobile = work/'apps/mobile'
    set_preview_identity(mobile)
    local = work/'home'
    local.mkdir()
    # No user .env, npmrc, Expo account, signing variables or application credentials enter the build.
    names = {'PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432',
             'SYSTEMDRIVE','PROCESSOR_ARCHITECTURE','NUMBER_OF_PROCESSORS','LANG','LC_ALL','LD_LIBRARY_PATH','TMP','TEMP','TMPDIR'}
    env = {key:value for key,value in os.environ.items() if key.upper() in names}
    env.update(PATH=str(java.parent)+os.pathsep+env['PATH'], JAVA_HOME=str(jdk), JAVA_TOOL_OPTIONS='-Duser.home="'+local.as_posix()+'"',
               HOME=str(local), USERPROFILE=str(local), APPDATA=str(local/'roaming'), LOCALAPPDATA=str(local/'local'),
               ANDROID_HOME=str(sdk), ANDROID_SDK_ROOT=str(sdk), ANDROID_USER_HOME=str(local/'android'),
               GRADLE_USER_HOME=str(args.gradle_cache.resolve()), npm_config_cache=str(args.npm_cache.resolve()),
               npm_config_userconfig=str(local/'npmrc'), npm_config_globalconfig=str(local/'npm-globalrc'),
               CI='1', EXPO_NO_TELEMETRY='1', EXPO_NO_DOTENV='1', EXPO_PUBLIC_API_URL=endpoint, CMAKE_BUILD_PARALLEL_LEVEL='1')
    flags = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0

    def run(argv, cwd=mobile, output=False):
        return subprocess.run(argv, cwd=cwd, env=env, check=True, creationflags=flags,
                              stdout=subprocess.PIPE if output else sys.stdout, stderr=sys.stderr).stdout

    run([npm,'ci','--no-audit','--no-fund'])
    env['NODE_ENV'] = 'production'
    run([node,'node_modules/expo/bin/cli','prebuild','--platform','android','--no-install',
         '--template','./node_modules/expo/template.tgz','--skip-dependency-update','react,react-native,expo'])
    android = mobile/'android'
    app = android/'app'
    configure_native(app, args.usb)
    wrapper = android/('gradlew.bat' if os.name == 'nt' else 'gradlew')
    debug_cert = run([keytool,'-exportcert','-alias','androiddebugkey','-keystore',str(app/'debug.keystore'),
                      '-storepass','android'], output=True)
    fingerprint = hashlib.sha256(debug_cert).hexdigest()
    report = dict(source_commit=commit, source_blobs=inputs, builder_sha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  package=PACKAGE, api_url=endpoint, signing='Expo template Android Debug', cert_sha256=fingerprint, artifacts=[])
    if archive_digest:
        report['source_archive_sha256'] = archive_digest
        report['external_sha256'] = 'MATCH' if args.expected_sha256 else 'NOT_SUPPLIED'
    for abi in args.abi:
        print('Assembling internal preview:', abi, flush=True)
        run([str(wrapper),':app:assembleRelease','--no-daemon','--max-workers=1','--no-configuration-cache',
             '--init-script',str(work/'scripts/android-gradle.init.gradle'),'--init-script',str(android/'predas-preview.init.gradle'),
             '-Dorg.gradle.parallel=false',
             '-Dorg.gradle.vfs.watch=false','-Dorg.gradle.jvmargs=-Xmx1408m -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8',
             '-Pkotlin.compiler.execution.strategy=in-process','-PreactNativeArchitectures='+abi,'--console=plain'], cwd=android)
        apk = app/'build/outputs/apk/release/app-release.apk'
        result = embedded_assets(apk, abi, endpoint)
        signature = run([java,'-jar',str(signer),'verify','--verbose','--print-certs',str(apk)],output=True).decode()
        if ('Verified using v2 scheme (APK Signature Scheme v2): true' not in signature
                or f'Signer #1 certificate SHA-256 digest: {fingerprint}' not in signature
                or 'Number of signers: 1' not in signature):
            raise ValueError('Expected one APK Signature Scheme v2 signer matching the local template certificate.')
        badging = run([str(aapt),'dump','badging',str(apk)],output=True).decode('utf-8')
        if (f"package: name='{PACKAGE}'" not in badging or "application-label:'Predas Preview'" not in badging
                or 'application-debuggable' in badging):
            raise ValueError('Wrong preview identity, label or debuggable application flag.')
        name = 'Predas_Preview_'+abi+'.apk'
        shutil.copyfile(apk, out/name)
        with (out/name).open('rb') as handle:
            digest = hashlib.file_digest(handle, 'sha256').hexdigest()
        result.update(file=name, bytes=apk.stat().st_size, sha256=digest)
        report['artifacts'].append(result)
    if len({entry['hermes_bundle_sha256'] for entry in report['artifacts']}) != 1:
        raise ValueError('The selected ABI builds contain different JavaScript bytecode.')
    (out/'source-build.json').write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    endpoint = parser.add_mutually_exclusive_group(required=True)
    endpoint.add_argument('--usb', action='store_true', help='Use fixed device loopback with adb reverse on port 8000.')
    endpoint.add_argument('--api-url', help='Explicit HTTPS API base ending in /api/v1.')
    parser.add_argument('--abi', nargs='+', choices=ABIS, default=['arm64-v8a'])
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--revision', default='HEAD', help='Committed mobile source revision to build (default: HEAD).')
    source.add_argument('--source-zip', type=Path, help='Use a committed AsBoljam source release ZIP without Git.')
    parser.add_argument('--expected-sha256', help='Compare the source ZIP to an independently supplied SHA-256.')
    parser.add_argument('--jdk', default=os.environ.get('JAVA_HOME'), required=not os.environ.get('JAVA_HOME'))
    parser.add_argument('--sdk', default=os.environ.get('ANDROID_HOME'), required=not os.environ.get('ANDROID_HOME'))
    parser.add_argument('--build-tools', default='36.0.0')
    parser.add_argument('--gradle-cache', type=Path, default=ROOT/'.cache/gradle')
    parser.add_argument('--npm-cache', type=Path, default=ROOT/'.cache/npm')
    parser.add_argument('--work-root', type=Path, default=ROOT/'.cache', help='Parent for a new private build tree. Use a short physical path on Windows.')
    parser.add_argument('--out', type=Path, required=True, help='New output directory, must not exist.')
    args = parser.parse_args()
    if args.expected_sha256 is not None and (args.source_zip is None or not re.fullmatch('[a-fA-F0-9]{64}', args.expected_sha256)):
        parser.error('--expected-sha256 requires --source-zip and a 64-digit hexadecimal SHA-256.')
    if args.api_url is not None:
        try:
            https_endpoint(args.api_url)
        except ValueError:
            # argparse's default type error echoes the entire argument, including accidental credentials.
            parser.error('Use an HTTPS API URL ending in /api/v1, without credentials, query or fragment.')
    target = args.out.resolve()
    if target.exists() or len(args.abi) != len(set(args.abi)):
        parser.error('Choose a new output directory and specify each ABI only once.')
    cache = args.work_root.resolve()
    cache.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix='ap-', dir=cache))
    print('Isolated build directory:', work, flush=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.preview-', dir=target.parent) as tmp:
        stage = Path(tmp)/'artifacts'
        stage.mkdir()
        build(args, work, stage)
        if target.exists():
            raise FileExistsError(target)
        stage.rename(target)
    print('Verified preview artifacts:', target)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
