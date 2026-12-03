"""Reproduce and verify the two local Stuttgart data tables against the published study."""
import argparse
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.prepare_stuttgart_external import CACHE, DIRECTORY
from scripts.run_stuttgart_external import PROTOCOL_COMMIT


def run_script(name, *args):
    subprocess.run([sys.executable, "-I", "-X", "utf8", str(ROOT / "scripts" / name), *map(str, args)],
                   cwd=ROOT, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw", type=Path, help="Use an existing copy of the original CSV for fully offline reproduction")
    args = parser.parse_args()
    for name in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[name] = "1"
    CACHE.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CACHE, prefix="recreate-") as work:
        stage = Path(work)
        raw = stage / "data_preprocessed.csv"
        if args.raw:
            shutil.copyfile(args.raw, raw)
        download = [] if args.raw else ["--download"]
        run_script("prepare_stuttgart_external.py", "--raw", raw, "--output", stage / "targets.csv", *download)
        run_script("run_stuttgart_external.py", "--protocol-commit", PROTOCOL_COMMIT,
                   "--targets", stage / "targets.csv", "--output-dir", stage)
        run_script("verify_stuttgart_external.py", "--directory", stage, "--raw", raw)
        expected = (DIRECTORY / "results.json").read_bytes()
        if (stage / "results.json").read_bytes() != expected:
            raise ValueError("Recomputed aggregate JSON differs from the published results")
        for name in ("data_preprocessed.csv", "targets.csv", "predictions.csv", "results.json"):
            os.replace(stage / name, CACHE / name)
        print(f"Verified daily tables: {CACHE / 'targets.csv'} and {CACHE / 'predictions.csv'}")
        print(f"Aggregate SHA-256: {hashlib.sha256(expected).hexdigest()}")


if __name__ == "__main__":
    main()
