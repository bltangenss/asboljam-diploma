"""Package source or independently check an existing AsBoljam release ZIP."""
from __future__ import annotations
import argparse
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import zipfile
import zlib
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
FORBIDDEN_DIRS = {'.git', '.cache', '.venv', 'venv', 'node_modules', '__pycache__', '.expo', '.test-build', 'dist', 'build', 'coverage', 'test-results', 'playwright-report', 'backups', 'releases'}
FORBIDDEN_SUFFIXES = {'.pem', '.key', '.pfx', '.p12', '.jks', '.keystore', '.dump', '.sqlite', '.sqlite3', '.db', '.pyc', '.log', '.zip', '.apk', '.aab', '.ipa', '.apks'}
REQUIRED = {'README.md', 'README_KK.md', 'README_RU.md', 'FINAL_REPORT.md', 'PROGRESS.md', 'DECISIONS.md', 'CLOUD_HANDOFF.md', 'AGENTS.md', '.env.example', 'docker-compose.yml', 'requirements.lock', 'package-lock.json', 'apps/mobile/package-lock.json', 'contracts/openapi.json', 'contracts/data_manifest.json', 'database/migrate.py', 'apps/api/main.py', 'apps/worker/main.py', 'apps/web/src/App.tsx', 'apps/mobile/App.tsx', 'tests/test_api.py', 'tests/test_engine.py', 'tests/e2e/workflow.spec.ts', 'docs/SOURCE_REVIEW_RU.md', 'data/raw/daily_sales.csv', 'data/kz/daily_sales.csv', 'scripts/generate_kz_demo.py'}
MANIFEST_NAME = 'RELEASE_MANIFEST.json'
ARCHIVE_ROOT = 'AsBoljam/'
SOURCE_BYTES = {
    'committed_blobs': 'Exact committed Git blobs; no worktree files or checkout filters.',
    'working_tree_snapshot': 'Verified tracked + untracked nonignored working-tree snapshot; no Git commit was created.',
}
EXAMPLE_ZIP = 'examples/bauyrdak_synthetic.zip'
EXAMPLE_DIR = 'examples/bauyrdak_synthetic/'
EXAMPLE_SHA256 = '2d11f2368bb33a743e5f158d42290e532cb1e264700893194ce22a2517c63f35'
# Content of all eleven published example members, with CRLF normalized to LF.
EXAMPLE_FILES_SHA256 = '2307c995d6ec9ed1547e9aa1e08e16984a909fbcc83a3554871d5433573d93b8'


def safe_relative_name(name: str) -> bool:
    p = PurePosixPath(name)
    return (bool(p.parts) and p.as_posix() == name and not p.is_absolute() and '..' not in p.parts
            and not any(ord(char) < 32 or char in '\\:' for char in name))

def git(*args: str) -> bytes:
    return subprocess.check_output(['git', *args], cwd=ROOT, env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0'})

def allowed(name: str) -> bool:
    p = PurePosixPath(name)
    lowered = p.name.casefold()
    return (safe_relative_name(name)
            and not ({part.casefold() for part in p.parts} & FORBIDDEN_DIRS)
            and p.suffix.lower() not in FORBIDDEN_SUFFIXES
            and not (lowered.startswith('.env') and lowered != '.env.example')
            and not re.search(r'\.(?:sqlite3?|db)-(?:wal|shm|journal)$', lowered)
            and '.sqlite-' not in lowered
            and name.casefold() != MANIFEST_NAME.casefold())


def committed_tree(commit: str) -> list[tuple[str, str, str]]:
    """Read path/mode/object IDs from one immutable tree, never from the index."""
    entries = []
    for record in git('ls-tree', '-r', '-z', '--full-tree', commit).split(b'\0'):
        if not record:
            continue
        metadata, raw_name = record.split(b'\t', 1)
        mode, kind, object_id = metadata.decode('ascii').split()
        name = raw_name.decode('utf-8')
        if kind != 'blob' or mode not in {'100644', '100755'}:
            raise SystemExit('Symlinks, submodules and nonregular committed paths are refused: ' + name)
        entries.append((name, mode, object_id))
    entries.sort()
    names = [name for name, _, _ in entries]
    if len({name.casefold() for name in names}) != len(names):
        raise SystemExit('Case-colliding committed paths are unsafe for a portable source archive.')
    return entries


def committed_blobs(entries: list[tuple[str, str, str]]) -> dict[str, bytes]:
    """Read exact blob bytes in one Git process; no worktree filters or rereads."""
    object_ids = list(dict.fromkeys(object_id for _, _, object_id in entries))
    if not object_ids:
        return {}
    output = subprocess.check_output(['git', 'cat-file', '--batch'], cwd=ROOT,
                                     input=('\n'.join(object_ids) + '\n').encode('ascii'),
                                     env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0'})
    position, blobs = 0, {}
    for expected in object_ids:
        line_end = output.find(b'\n', position)
        if line_end < 0:
            raise SystemExit('Incomplete Git blob response.')
        header = output[position:line_end].decode('ascii').split()
        if len(header) != 3 or header[0] != expected or header[1] != 'blob' or not header[2].isdigit():
            raise SystemExit('Unexpected Git blob response.')
        size = int(header[2])
        start, end = line_end + 1, line_end + 1 + size
        if end >= len(output) or output[end:end + 1] != b'\n':
            raise SystemExit('Truncated Git blob response.')
        blobs[expected] = output[start:end]
        position = end + 1
    if position != len(output):
        raise SystemExit('Unexpected trailing Git blob data.')
    return blobs


def working_tree_paths() -> tuple[list[str], list[str]]:
    """Read Git metadata only; never stage, commit, change locks or write refs."""
    names = {name for name in git('ls-files', '--cached', '--others', '--exclude-standard', '-z').decode('utf-8').split('\0') if name}
    deleted = {name for name in git('ls-files', '--deleted', '-z').decode('utf-8').split('\0') if name}
    return sorted(names - deleted), sorted(deleted)


def check_paths(names: list[str]) -> None:
    missing = REQUIRED - set(names)
    # This one tracked convenience copy is inspected and omitted before publication.
    forbidden = [name for name in names if name != EXAMPLE_ZIP and not allowed(name)]
    if missing or forbidden:
        raise SystemExit(json.dumps({'missing_required': sorted(missing), 'forbidden_files': forbidden}))
    if len({name.casefold() for name in names}) != len(names):
        raise SystemExit('Case-colliding paths are unsafe for a portable source archive.')


def omit_duplicate_example(files):
    bundled = next((payload for name, _, payload in files if name == EXAMPLE_ZIP), None)
    if bundled is None:
        return files, []
    if hashlib.sha256(bundled).hexdigest() != EXAMPLE_SHA256:
        raise SystemExit('Unrecognized nested example ZIP; review its contents before packaging.')
    expanded = {name.removeprefix('examples/'): payload for name, _, payload in files if name.startswith(EXAMPLE_DIR)}
    with zipfile.ZipFile(io.BytesIO(bundled)) as example:
        members = example.namelist()
        if len(members) != len(expanded) or set(members) != set(expanded):
            raise SystemExit('Nested example and expanded source have different file sets.')
        for name in members:
            if example.read(name).replace(b'\r\n', b'\n') != expanded[name].replace(b'\r\n', b'\n'):
                raise SystemExit('Nested example differs from expanded source: ' + name)
    return [entry for entry in files if entry[0] != EXAMPLE_ZIP], [EXAMPLE_ZIP]


def read_working_file(name: str) -> tuple[str, bytes]:
    path = ROOT / name
    if path.is_symlink() or path.resolve() != path.absolute() or not path.resolve().is_relative_to(ROOT):
        raise SystemExit('Symlink/junction or escaping working-tree path refused: ' + name)
    before = path.stat()
    if not stat.S_ISREG(before.st_mode):
        raise SystemExit('Nonregular working-tree source path refused: ' + name)
    payload = path.read_bytes()
    after = path.stat()
    signature = lambda value: (value.st_size, value.st_mtime_ns, value.st_ino, value.st_mode)
    if signature(before) != signature(after) or len(payload) != after.st_size:
        raise SystemExit('Source changed while being read; retry after edits stop: ' + name)
    mode = '100755' if before.st_mode & stat.S_IXUSR else '100644'
    return mode, payload


def snapshot_working_tree() -> tuple[list[tuple[str, str, bytes]], list[str]]:
    names, deleted = working_tree_paths()
    check_paths(names)
    return [(name, *read_working_file(name)) for name in names], deleted


def verify_working_snapshot(files: list[tuple[str, str, bytes]], deleted: list[str]) -> None:
    names_now, deleted_now = working_tree_paths()
    if names_now != [name for name, _, _ in files] or deleted_now != deleted:
        raise SystemExit('Working-tree file list changed during snapshot; retry after edits stop.')
    for name, mode, payload in files:
        current_mode, current = read_working_file(name)
        if current_mode != mode or current != payload:
            raise SystemExit('Working-tree bytes changed during snapshot; retry after edits stop: ' + name)


def scan_snapshot(files: list[tuple[str, str, bytes]]) -> None:
    """Scan the actual archived buffers, including committed bytes hidden by filters."""
    patterns = [
        ('private-key', rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----'),
        ('github-token', rb'gh[pousr]_[A-Za-z0-9]{30,}'),
        ('github-fine-grained-token', rb'github_pat_[A-Za-z0-9_]{40,}'),
        ('openai-key', rb'sk-(?:proj-)?[A-Za-z0-9_-]{40,}'),
        ('aws-key', rb'AKIA[0-9A-Z]{16}'),
    ]
    known = []
    for source in ROOT.glob('.env*'):
        if source.name.casefold() == '.env.example' or not source.is_file():
            continue
        for line in source.read_text(encoding='utf-8-sig').splitlines():
            if '=' in line:
                key, value = line.split('=', 1)
                value = value.strip().strip('\'"')
                if re.search(r'PASSWORD|TOKEN|SECRET|API_KEY', key, re.I) and len(value) >= 10:
                    known.append(value.encode('utf-8'))
    credential = ROOT / '.cache/e2e-login.json'
    if credential.exists():
        known.append(json.loads(credential.read_text(encoding='utf-8-sig'))['password'].encode('utf-8'))
    findings = []
    for name, _, payload in files:
        if any(value and value in payload for value in known):
            findings.append({'file': name, 'category': 'known-local-secret'})
        for category, pattern in patterns:
            if re.search(pattern, payload):
                findings.append({'file': name, 'category': category})
    if findings:
        raise SystemExit(json.dumps({'snapshot_secret_findings': findings}))


def unique_json_keys(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise SystemExit('Duplicate key in release manifest: ' + repr(key))
        value[key] = item
    return value


def validate_manifest(manifest):
    if not isinstance(manifest, dict):
        raise SystemExit('Invalid release manifest.')
    hashes, sizes = manifest.get('files'), manifest.get('sizes_bytes')
    if not isinstance(hashes, dict) or not hashes or not isinstance(sizes, dict) or hashes.keys() != sizes.keys():
        raise SystemExit('Release manifest must list the same nonempty set of paths for hashes and sizes.')
    for name, digest in hashes.items():
        if not allowed(name) or not isinstance(digest, str) or not re.fullmatch('[a-f0-9]{64}', digest):
            raise SystemExit('Invalid release path or SHA256: ' + repr(name))
        if type(sizes[name]) is not int or sizes[name] < 0:
            raise SystemExit('Invalid release size: ' + repr(name))
    mode, base = manifest.get('packaging_mode'), manifest.get('base_commit')
    if not isinstance(mode, str) or mode not in SOURCE_BYTES or not isinstance(base, str) or not re.fullmatch(r'[0-9a-f]{40}(?:[0-9a-f]{24})?', base):
        raise SystemExit('Missing or unsupported source provenance in release manifest.')
    working = mode == 'working_tree_snapshot'
    if ('source_commit' not in manifest or manifest['source_commit'] != (None if working else base)
            or manifest.get('includes_uncommitted_changes') is not working or manifest.get('source_bytes') != SOURCE_BYTES[mode]):
        raise SystemExit('Contradictory release source provenance.')
    deleted = manifest.get('deleted_tracked_paths')
    if (not isinstance(deleted, list) or any(not isinstance(path, str) or not safe_relative_name(path) for path in deleted)
            or len(set(deleted)) != len(deleted) or set(deleted).intersection(hashes) or (deleted and not working)):
        raise SystemExit('Invalid deleted paths for the declared packaging mode.')
    exclusions = manifest.get('excluded_packaged_examples', [])
    if exclusions not in ([], [EXAMPLE_ZIP]) or (exclusions and EXAMPLE_ZIP in deleted):
        raise SystemExit('Unsupported packaged example exclusion.')


def check_zip_members(archive, expected_manifest):
    entries = {}
    for item in archive.infolist():
        path = item.filename
        name = path.removeprefix(ARCHIVE_ROOT)
        if (not path.startswith(ARCHIVE_ROOT) or item.orig_filename != path or item.is_dir()
                or item.external_attr & 0x10 or stat.S_IFMT(item.external_attr >> 16) not in (0, stat.S_IFREG)
                or (name != MANIFEST_NAME and not allowed(name)) or name in entries):
            raise SystemExit('Unexpected, duplicate or nonregular ZIP entry: ' + repr(path))
        entries[name] = item
    folded = {name.casefold() for name in entries}
    if len(folded) != len(entries) or any(str(parent) in folded for name in folded for parent in PurePosixPath(name).parents):
        raise SystemExit('Colliding file or directory names in ZIP.')
    if MANIFEST_NAME not in entries:
        raise SystemExit('Release manifest missing.')
    manifest = json.loads(archive.read(entries.pop(MANIFEST_NAME)).decode('utf-8'), object_pairs_hook=unique_json_keys)
    validate_manifest(manifest)
    if expected_manifest is not None and manifest != expected_manifest:
        raise SystemExit('Written release manifest differs from the packaging snapshot.')
    if entries.keys() != manifest['files'].keys():
        raise SystemExit('ZIP contents differ from the manifest file list.')
    example_hashes = {}
    for name, item in entries.items():
        size = manifest['sizes_bytes'][name]
        if item.file_size != size:
            raise SystemExit('Archive size mismatch: ' + name)
        with archive.open(item) as stream:
            # ZipExtFile checks the CRC on reaching EOF. Normal sources are streamed, including empty files.
            if manifest.get('excluded_packaged_examples') and name.startswith(EXAMPLE_DIR):
                # The largest file in the single pinned example is less than 21 KiB in both newline formats.
                if size > 21_000:
                    raise SystemExit('Expanded example size differs from the published example.')
                payload = stream.read()
                actual_size = len(payload)
                example_hashes[name.removeprefix('examples/')] = hashlib.sha256(payload.replace(b'\r\n', b'\n')).hexdigest()
                digest = hashlib.sha256(payload).hexdigest()
            else:
                hasher = hashlib.sha256()
                actual_size = 0
                for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                    actual_size += len(chunk)
                    hasher.update(chunk)
                digest = hasher.hexdigest()
        if actual_size != size:
            raise SystemExit('Archive size mismatch: ' + name)
        if digest != manifest['files'][name]:
            raise SystemExit('Archive checksum mismatch: ' + name)
    if manifest.get('excluded_packaged_examples'):
        identity = json.dumps(example_hashes, sort_keys=True, separators=(',', ':')).encode('ascii')
        if hashlib.sha256(identity).hexdigest() != EXAMPLE_FILES_SHA256:
            raise SystemExit('Expanded example contents differ from the published example.')
    return manifest


def verify_archive(path: Path, *, expected_sha256=None, expected_manifest=None):
    if expected_sha256 is not None and not re.fullmatch('[a-fA-F0-9]{64}', expected_sha256):
        raise SystemExit('Expected SHA256 must contain exactly 64 hexadecimal digits.')
    try:
        with path.open('rb') as raw:
            before = os.fstat(raw.fileno())
            digest = hashlib.file_digest(raw, 'sha256').hexdigest()
            if expected_sha256 is not None and expected_sha256.lower() != digest:
                raise SystemExit('Archive SHA256 differs from the supplied digest.')
            raw.seek(0)
            with zipfile.ZipFile(raw) as archive:
                manifest = check_zip_members(archive, expected_manifest)
            after = os.fstat(raw.fileno())
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise SystemExit('Archive changed while being verified.')
    except (OSError, zipfile.BadZipFile, RuntimeError, UnicodeError, json.JSONDecodeError, EOFError, zlib.error) as exc:
        raise SystemExit('Cannot verify release ZIP: ' + str(exc)) from None
    return {'archive': str(path), 'source_commit': manifest['source_commit'], 'base_commit': manifest['base_commit'],
            'packaging_mode': manifest['packaging_mode'], 'includes_uncommitted_changes': manifest['includes_uncommitted_changes'],
            'excluded_packaged_examples': manifest.get('excluded_packaged_examples', []), 'files': len(manifest['files']),
            'bytes': before.st_size, 'sha256': digest, 'external_sha256': 'MATCH' if expected_sha256 else 'NOT_SUPPLIED',
            'crc_and_all_file_hashes': 'PASS'}

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', help='New ZIP under the project releases directory (default: releases/AsBoljam_Final.zip)')
    parser.add_argument('--working-tree', action='store_true', help='Explicit fallback: package a verified snapshot with source_commit=null; no Git writes')
    parser.add_argument('--verify-only', type=Path, metavar='PATH', help='Read an existing ZIP without extracting or accessing Git or local settings')
    parser.add_argument('--expected-sha256', metavar='DIGEST', help='Also compare the ZIP to a known digest supplied separately')
    args = parser.parse_args()
    if args.verify_only is not None:
        if args.working_tree or args.output is not None:
            parser.error('--verify-only cannot be combined with packaging options')
        print(json.dumps(verify_archive(args.verify_only, expected_sha256=args.expected_sha256), indent=2))
        return
    if args.expected_sha256 is not None:
        parser.error('--expected-sha256 requires --verify-only')
    target = (ROOT / (args.output or 'releases/AsBoljam_Final.zip')).resolve()
    if not target.is_relative_to(ROOT / 'releases') or target.suffix.lower() != '.zip':
        raise SystemExit('Output must be a ZIP under this project releases directory.')
    if target.exists():
        raise SystemExit('Output exists; choose a new filename. Existing releases are preserved.')
    checksum_path = target.with_suffix('.zip.sha256')
    if checksum_path.exists():
        raise SystemExit('Checksum output exists; choose a new filename. Existing release evidence is preserved.')
    if not args.working_tree and git('status', '--porcelain').strip():
        raise SystemExit('Commit reviewed source and evidence first; the source tree must be clean.')
    commit = git('rev-parse', '--verify', 'HEAD^{commit}').decode().strip()
    subprocess.run([sys.executable, str(ROOT / 'scripts/check_secrets.py'), '--no-report'], cwd=ROOT, check=True)
    if not args.working_tree and git('status', '--porcelain').strip():
        raise SystemExit('Source changed during preflight; review and commit the final state before packaging.')
    deleted = []
    if args.working_tree:
        files, deleted = snapshot_working_tree()
    else:
        entries = committed_tree(commit)
        check_paths([name for name, _, _ in entries])
        blobs = committed_blobs(entries)
        files = [(name, mode, blobs[object_id]) for name, mode, object_id in entries]
    full_snapshot = files
    files, excluded_examples = omit_duplicate_example(full_snapshot)
    scan_snapshot(files)
    if args.working_tree:
        verify_working_snapshot(full_snapshot, deleted)
    if git('rev-parse', 'HEAD').decode().strip() != commit:
        raise SystemExit('Base commit changed during packaging preflight; retry after Git operations stop.')
    checksums: dict[str, str] = {}
    sizes: dict[str, int] = {}
    for name, _, payload in files:
        checksums[name] = hashlib.sha256(payload).hexdigest()
        sizes[name] = len(payload)
    mode = 'working_tree_snapshot' if args.working_tree else 'committed_blobs'
    manifest = {
        'created_at_utc': datetime.now(timezone.utc).isoformat(),
        'source_commit': None if args.working_tree else commit,
        'base_commit': commit, 'includes_uncommitted_changes': args.working_tree,
        'packaging_mode': mode, 'source_bytes': SOURCE_BYTES[mode], 'excluded_packaged_examples': excluded_examples,
        'deleted_tracked_paths': deleted, 'files': checksums, 'sizes_bytes': sizes,
        'note': 'Source release. Test evidence and explicit unverified scope are in FINAL_REPORT.md. Credentials and installed dependencies are excluded. This archive does not certify cloud deployment or native device builds.',
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, mode, payload in files:
            info = zipfile.ZipInfo('AsBoljam/' + name)
            info.create_system = 3
            info.external_attr = int(mode, 8) << 16
            archive.writestr(info, payload, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
        archive.writestr('AsBoljam/' + MANIFEST_NAME, json.dumps(manifest, indent=2) + '\n')
    report = verify_archive(target, expected_manifest=manifest)
    report['archive'] = str(target.relative_to(ROOT))
    with checksum_path.open('x', encoding='ascii') as handle:
        handle.write(report['sha256'] + '  ' + target.name + '\n')
    print(json.dumps(report, indent=2))

if __name__ == '__main__':
    main()
