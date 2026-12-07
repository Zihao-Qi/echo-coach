import copy
import gzip
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path

import candidate as c


def tar_bytes(files):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode='w') as t:
        for name, val in files.items():
            entry = tarfile.TarInfo(name); entry.size = len(val)
            t.addfile(entry, io.BytesIO(val))
    return out.getvalue()


def archive(path, arch='amd64', member='app/server.js', content=b'fixture', corrupt=False, extra=False):
    files = {'oci-layout': b'{"imageLayoutVersion":"1.0.0"}'}

    def desc(kind, data):
        body = data if isinstance(data, bytes) else json.dumps(data).encode()
        digest = c.sha(body)
        files['blobs/sha256/' + digest[7:]] = body
        return dict(mediaType=c.OCI + kind, size=len(body), digest=digest)

    raw = tar_bytes({member: content}); layer = desc('layer.v1.tar+gzip', gzip.compress(raw))
    cfg = desc('config.v1+json', dict(os='linux', architecture=arch, config={'Env': ['NODE_ENV=production']},
                                     rootfs=dict(type='layers', diff_ids=[c.sha(raw)])))
    man = desc('manifest.v1+json', dict(schemaVersion=2, config=cfg, layers=[layer]))
    files['index.json'] = json.dumps(dict(schemaVersion=2, manifests=[man])).encode()
    if corrupt:
        files['blobs/sha256/' + layer['digest'][7:]] = b'invalid'
    if extra:
        files['private.txt'] = b'unreferenced'
    path.write_bytes(tar_bytes(files))


class CandidateTests(unittest.TestCase):
    env = dict(GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REPOSITORY=c.REPO, GITHUB_REF='refs/heads/main',
               GITHUB_RUN_ID='42', GITHUB_RUN_ATTEMPT='1', GITHUB_SHA='a'*40, MAIN_TIP='a'*40, EXPECTED_SHA='a'*40)

    def test_only_fresh_main_dispatch(self):
        self.assertEqual(c.run_identity(self.env)['run_id'], '42')
        for k, v in [('EXPECTED_SHA',''), ('EXPECTED_SHA','short'), ('EXPECTED_SHA','b'*40), ('MAIN_TIP','b'*40),
                     ('GITHUB_RUN_ATTEMPT','2'), ('GITHUB_EVENT_NAME','push'), ('GITHUB_EVENT_NAME','pull_request'),
                     ('GITHUB_REF','refs/tags/main'), ('GITHUB_REPOSITORY','fork/example')]:
            with self.subTest(k=k, v=v), self.assertRaises(ValueError):
                c.run_identity({**self.env, k:v})

    def test_receipt(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/'image.tar'; archive(p)
            image = c.inspect_archive(p); identity = c.run_identity(self.env)
            record = {**identity, **image, 'base': c.BASE}; c.verify_receipt(record, identity, image, c.BASE)
            for k in record:
                wrong = copy.copy(record); wrong[k] = 'wrong'
                with self.subTest(k=k), self.assertRaises(ValueError):
                    c.verify_receipt(wrong, identity, image, c.BASE)

    def test_bad_archives(self):
        for opts in [dict(arch='arm64'), dict(member='app/.env.local'), dict(member='app/bench/ci-marker'),
                     dict(content=b'ci-only-fabricated-demo-secret'), dict(corrupt=True), dict(extra=True)]:
            with self.subTest(opts=opts), tempfile.TemporaryDirectory() as d:
                p = Path(d)/'image.tar'; archive(p, **opts)
                with self.assertRaises(ValueError):
                    c.inspect_archive(p)
