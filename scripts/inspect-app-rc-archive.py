"""Read the reviewed ZIP and npm TAR metadata without extracting files."""

import base64
import gzip
import hashlib
import io
import json
import re
import stat
import sys
import tarfile
import zipfile

MAX_ZIP = 32 * 1024 * 1024
MAX_TAR = 32 * 1024 * 1024
MAX_JSON = 1024 * 1024
MANIFEST = "manifest.json"
ACCEPTANCE = "acceptance.json"
RELEASE_FILE = re.compile(r"vxturestudio-app-framework(?:-server)?-\d+\.\d+\.\d+-rc\.\d+\.tgz", re.ASCII)
EVIDENCE_FILE = re.compile(r"acceptance/[A-Za-z0-9_.-]+")


def require(condition):
    if not condition:
        raise ValueError("Invalid App RC archive")


def package_metadata(payload):
    require(len(payload) <= MAX_ZIP)
    metadata = None
    names = set()
    with gzip.GzipFile(fileobj=io.BytesIO(payload)) as compressed:
        unpacked = compressed.read(MAX_TAR + 1)
    require(len(unpacked) <= MAX_TAR)
    with tarfile.open(fileobj=io.BytesIO(unpacked), mode="r:") as package:
        for item in package:
            require(len(names) < 600 and item.name not in names and item.offset_data + item.size <= MAX_TAR)
            require(item.isfile() or item.isdir())
            require(item.name.startswith("package/") and "\\" not in item.name)
            require(all(part not in ("", ".", "..") for part in item.name.split("/")))
            names.add(item.name)
            if item.name == "package/package.json":
                require(item.isfile() and item.size <= MAX_JSON)
                metadata = json.load(package.extractfile(item))
    require(isinstance(metadata, dict) and any(name.startswith("package/dist/") for name in names))
    return metadata


def inspect(payload):
    require(len(payload) <= MAX_ZIP)
    documents = {}
    evidence = {}
    packages = {}
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        entries = archive.infolist()
        require(len(entries) <= 128 and sum(item.file_size for item in entries) <= MAX_ZIP)
        names = set()
        for item in entries:
            name = item.filename
            require(name not in names and not stat.S_ISLNK(item.external_attr >> 16))
            names.add(name)
            if item.is_dir():
                require(name == "acceptance/")
                continue
            if name in (MANIFEST, ACCEPTANCE):
                require(item.file_size <= MAX_JSON)
                documents[name] = json.loads(archive.read(item))
            elif EVIDENCE_FILE.fullmatch(name):
                evidence["output/release/" + name] = hashlib.sha256(archive.read(item)).hexdigest()
            elif RELEASE_FILE.fullmatch(name):
                packed = archive.read(item)
                packages[name] = {"bytes": base64.b64encode(packed).decode("ascii"), "metadata": package_metadata(packed)}
            else:
                raise ValueError("Unexpected App RC archive entry")
    require(documents.keys() == {MANIFEST, ACCEPTANCE} and len(packages) == 2)
    return {"manifest": documents[MANIFEST], "acceptance": documents[ACCEPTANCE],
            "evidence": evidence, "packages": packages}


if __name__ == "__main__":
    try:
        print(json.dumps(inspect(sys.stdin.buffer.read(MAX_ZIP + 1)), separators=(",", ":")))
    except (ValueError, TypeError, OSError, KeyError, EOFError, zipfile.BadZipFile, tarfile.TarError):
        print("App RC archive rejected.", file=sys.stderr)
        sys.exit(1)
