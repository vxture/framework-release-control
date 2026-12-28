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
AI_CANDIDATE = "acceptance/candidate-host-ai.json"
EVIDENCE_FILE = re.compile(r"acceptance/[A-Za-z0-9][A-Za-z0-9_.-]*")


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


def inspect_public_source(payload):
    require(len(payload) <= 16384)
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        entries = archive.infolist()
        require(len(entries) == 1 and entries[0].filename == "source-proof.json")
        entry = entries[0]
        require(0 < entry.file_size <= 4096 and not stat.S_ISLNK(entry.external_attr >> 16))
        proof = json.loads(archive.read(entry))
    require(isinstance(proof, dict))
    return proof


def inspect(payload, selection):
    if selection == "public-source":
        return inspect_public_source(payload)
    draft = selection == "stable-draft"
    if draft:
        selection = "all"
    require(selection in ("app", "ai", "all"))
    group, suffix, package_count = ("(?:app|ai)", "", 4) if selection == "all" else (selection, r"-rc\.\d+", 2)
    release_file = re.compile(
        rf"vxturestudio-{group}-framework(?:-server)?-\d+\.\d+\.\d+{suffix}\.tgz", re.ASCII
    )
    require(len(payload) <= MAX_ZIP)
    documents = {}
    evidence = {}
    packages = {}
    candidate = None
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
                require((not draft or name == ACCEPTANCE) and item.file_size <= MAX_JSON)
                documents[name] = json.loads(archive.read(item))
            elif EVIDENCE_FILE.fullmatch(name):
                contents = archive.read(item)
                evidence["output/release/" + name] = hashlib.sha256(contents).hexdigest()
                if (selection == "ai" and name == AI_CANDIDATE) or (selection == "all" and name == "acceptance/stable-consumer.json"):
                    require(item.file_size <= MAX_JSON)
                    candidate = json.loads(contents)
            elif release_file.fullmatch(name.removeprefix("accepted-packages/") if draft else name):
                package_name = name.removeprefix("accepted-packages/") if draft else name
                require((not draft or name.startswith("accepted-packages/")) and package_name not in packages)
                packed = archive.read(item)
                packages[package_name] = {"bytes": base64.b64encode(packed).decode("ascii"), "metadata": package_metadata(packed)}
            else:
                raise ValueError("Unexpected App RC archive entry")
    require(documents.keys() == ({ACCEPTANCE} if draft else {MANIFEST, ACCEPTANCE}) and len(packages) == package_count)
    return {"manifest": documents.get(MANIFEST), "acceptance": documents[ACCEPTANCE],
            "evidence": evidence, "packages": packages, "candidate": candidate}


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 2)
        print(json.dumps(inspect(sys.stdin.buffer.read(MAX_ZIP + 1), sys.argv[1]), separators=(",", ":")))
    except (ValueError, TypeError, OSError, KeyError, EOFError, zipfile.BadZipFile, tarfile.TarError):
        print("App RC archive rejected.", file=sys.stderr)
        sys.exit(1)
