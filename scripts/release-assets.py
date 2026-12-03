"""Collect signed Tauri artifacts and produce the GitHub Releases update manifest."""

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path
import shutil
import sys
from urllib.parse import quote


def find_asset(directory, pattern):
    matches = sorted(directory.rglob(pattern))
    if len(matches) != 1 or not matches[0].stat().st_size:
        raise SystemExit(f"Expected one nonempty file matching {pattern}, found {matches}")
    return matches[0]


def main():
    directory = Path(sys.argv[1])
    version = json.loads(Path("package.json").read_text())["version"]
    tag = os.environ["RELEASE_TAG"]
    if tag != f"v{version}":
        raise SystemExit(f"Release tag {tag!r} must match package.json version {version!r}")

    dmg = find_asset(directory, "*.dmg")
    mac = find_asset(directory, "*.app.tar.gz")
    windows = find_asset(directory, "*-setup.exe")
    publish = directory / "publish"
    publish.mkdir()
    platforms = {}
    repository = os.environ.get("GITHUB_REPOSITORY", "airtab-cn/x-shell")
    base = f"https://github.com/{repository}/releases/download/{tag}"
    checksums = []

    for asset, targets in (
        (dmg, ()),
        (mac, ("darwin-aarch64", "darwin-x86_64")),
        (windows, ("windows-x86_64",)),
    ):
        shutil.copyfile(asset, publish / asset.name)
        digest = hashlib.sha256()
        with asset.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        checksums.append(f"{digest.hexdigest()}  {asset.name}")
        if targets:
            signature = find_asset(directory, f"{asset.name}.sig")
            shutil.copyfile(signature, publish / signature.name)
            for target in targets:
                platforms[target] = {
                    "signature": signature.read_text().strip(),
                    "url": f"{base}/{quote(asset.name)}",
                }

    manifest = {
        "version": version,
        "pub_date": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "platforms": platforms,
    }
    (publish / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (publish / "SHA256SUMS").write_text("\n".join(checksums) + "\n")


if __name__ == "__main__":
    main()
