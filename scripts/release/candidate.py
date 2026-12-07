"""Offline checks for the public-demo OCI handoff. Never extract or execute archive contents."""
import gzip
import hashlib
import io
import json
import os
import re
import sys
import tarfile
from pathlib import Path, PurePosixPath

OCI = 'application/vnd.oci.image.'
BASE = 'node:22-bookworm-slim@sha256:d20a7b8b4184bf74fe77499b5460a3d69e582bc733d50287e40c3fe791764851'
REPO = 'Zihao-Qi/echo-coach'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def file_sha(path):
    with path.open('rb') as f:
        h = hashlib.sha256()
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
        return 'sha256:' + h.hexdigest()


def run_identity(env):
    require(env['GITHUB_EVENT_NAME'] == 'workflow_dispatch' and env['GITHUB_REPOSITORY'] == REPO
            and env['GITHUB_REF'] == 'refs/heads/main' and env['GITHUB_RUN_ATTEMPT'] == '1',
            'Only a fresh manual run on upstream main is eligible')
    commit = env['GITHUB_SHA']
    require(re.fullmatch('[0-9a-f]{40}', commit) and env['EXPECTED_SHA'] == commit
            and env['MAIN_TIP'] == commit, 'Expected SHA/event SHA/current main do not match')
    require(env['GITHUB_RUN_ID'].isdigit(), 'Invalid run identity')
    return dict(repository=REPO, commit=commit, run_id=env['GITHUB_RUN_ID'], attempt='1')


def audit_layer(raw):
    # Dependency and base layers are included. Restrict source-content checks to /app,
    # not OS tooling which can contain examples. Never print matching bytes or values.
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:') as t:
        for m in t:
            p = PurePosixPath(m.name)
            if not p.parts or p.parts[0] != 'app':
                continue
            require(not (p.name.startswith('.env') or p.name.startswith('client_secret') or
                         p.name in {'ci-marker', 'deny-egress.mjs', 'application_default_credentials.json'} or
                         p.parts[:2] in [('app', '.git'), ('app', 'benchmark-results'), ('app', 'tests')]),
                    'Forbidden release file in application layer')
            if m.isfile():
                data = t.extractfile(m).read()
                require(not re.search(rb'AIza[\w-]{35}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{48}|SYNTHETIC_BYOK_HEADER_ONLY_MARKER|ci-only-fabricated-demo-secret', data),
                        'Credential-like material or CI marker in application layer')


def inspect_archive(path):
    with tarfile.open(path, 'r:') as t:
        files = {}
        for m in t:
            if m.isdir():
                continue
            name = str(PurePosixPath(m.name))
            require(m.isfile() and name not in files, 'Non-regular or duplicate archive file')
            files[name] = m
        used = {'index.json', 'oci-layout'}

        def read(name):
            return t.extractfile(files[name]).read()

        def blob(d, types):
            require(d['mediaType'] in types and re.fullmatch('sha256:[0-9a-f]{64}', d['digest'])
                    and 'urls' not in d and 'data' not in d, 'Unexpected OCI descriptor')
            name = 'blobs/sha256/' + d['digest'][7:]
            used.add(name)
            data = read(name)
            require(len(data) == d['size'] and sha(data) == d['digest'], 'OCI blob size/digest mismatch')
            return data

        require(json.loads(read('oci-layout')) == {'imageLayoutVersion': '1.0.0'}, 'Invalid OCI layout')
        index = json.loads(read('index.json'))
        require(index['schemaVersion'] == 2 and len(index['manifests']) == 1, 'Expected one image')
        desc, = index['manifests']
        manifest = json.loads(blob(desc, [OCI + 'manifest.v1+json']))
        require(manifest['schemaVersion'] == 2 and 'subject' not in manifest and 'artifactType' not in manifest,
                'Not a runnable image manifest')
        config = json.loads(blob(manifest['config'], [OCI + 'config.v1+json']))
        require(config['os'] == 'linux' and config['architecture'] == 'amd64' and
                all(desc.get('platform', {}).get(k, config[k]) == config[k] for k in ('os', 'architecture')),
                'Wrong platform')
        allowed_env = {'PATH', 'NODE_VERSION', 'YARN_VERSION', 'NODE_ENV', 'NEXT_TELEMETRY_DISABLED', 'PORT', 'HOSTNAME'}
        require(all(x.split('=', 1)[0] in allowed_env for x in config['config']['Env']), 'Unexpected baked environment')
        expected = config['rootfs']['diff_ids']
        require(config['rootfs']['type'] == 'layers' and len(manifest['layers']) == len(expected) > 0,
                'Invalid layer list')
        for d, diff_id in zip(manifest['layers'], expected):
            data = blob(d, [OCI + 'layer.v1.tar', OCI + 'layer.v1.tar+gzip'])
            raw = gzip.decompress(data) if d['mediaType'].endswith('+gzip') else data
            require(sha(raw) == diff_id, 'Layer diff ID mismatch')
            audit_layer(raw)
        require(set(files) == used, 'Unexpected unreferenced archive file')
        return dict(manifest=desc['digest'], config=manifest['config']['digest'],
                    layers=[x['digest'] for x in manifest['layers']], diff_ids=expected,
                    platform='linux/amd64', archive=file_sha(path))


def verify_receipt(record, identity, image, base):
    require(record == dict(**identity, **image, base=base), 'Receipt does not match run or image')


def main():
    command = sys.argv[1]
    if command == 'base':
        print(BASE)
        return
    identity = run_identity(os.environ)
    if command == 'guard':
        return
    folder = Path(sys.argv[2]); receipt = folder / 'receipt.json'
    image = inspect_archive(folder / 'image.tar')
    if command == 'record':
        receipt.write_text(json.dumps(dict(**identity, **image, base=BASE), sort_keys=True) + '\n')
    elif command == 'verify':
        require(file_sha(receipt) == os.environ['RECEIPT_HASH'], 'Receipt checksum mismatch')
        verify_receipt(json.loads(receipt.read_text()), identity, image, BASE)
    else:
        raise ValueError('Unknown command')


if __name__ == '__main__':
    main()
