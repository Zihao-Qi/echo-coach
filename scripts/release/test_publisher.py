"""Run the exact inline publisher logic with ephemeral synthetic data, never an OIDC endpoint."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/candidate-publisher.yml'


def steps():
    # Ruby/Psych is present on GitHub's Ubuntu runners. Use it only in unprivileged tests.
    return json.loads(subprocess.check_output(['ruby', '-ryaml', '-rjson', '-e',
                      'puts JSON.generate(YAML.load_file(ARGV[0]).fetch("jobs").fetch("transfer"))', str(WORKFLOW)]))


def inline(step):
    return next(s['run'] for s in steps()['steps'] if s.get('id') == step)


class PublisherTests(unittest.TestCase):
    def test_workflow_boundary(self):
        job = steps(); text = WORKFLOW.read_text()
        self.assertEqual('candidate-publish', job['environment'])
        self.assertEqual({'contents':'read', 'actions':'read', 'id-token':'write'}, job['permissions'])
        self.assertEqual(['actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093'],
                         [s['uses'] for s in job['steps'] if 'uses' in s])
        # Psych's YAML 1.1 parser represents unquoted `on` as boolean true.
        trigger = subprocess.check_output(['ruby','-ryaml','-rjson','-e',
            'w=YAML.load_file(ARGV[0]);puts JSON.generate([(w[true]||w["on"]).keys,w.fetch("permissions")])',str(WORKFLOW)])
        self.assertEqual(json.loads(trigger), [['workflow_call'],{}])
        self.assertIn('secrets.CANDIDATE_PROVIDER', text); self.assertIn('secrets.CANDIDATE_IMAGE_PATH', text)
        self.assertNotIn('workflow_dispatch:', text); self.assertNotIn('checkout@', text)
        self.assertNotIn('secrets: inherit', text)
        for gate in ["'refs/heads/main'", "'workflow_dispatch'", 'github.actor_id', 'github.repository_id',
                     'github.run_attempt', 'inputs.requested_stage == vars.CANDIDATE_STAGE']:
            self.assertIn(gate, job['if'])

    def test_required_environment_settings(self):
        call = json.loads(subprocess.check_output(['ruby', '-ryaml', '-rjson', '-e',
            'w=YAML.load_file(ARGV[0]); puts JSON.generate((w[true]||w["on"])["workflow_call"])', str(WORKFLOW)]))
        self.assertEqual(call.get('secrets'), {
            'CANDIDATE_PROVIDER': {'required': True},
            'CANDIDATE_IMAGE_PATH': {'required': True},
        })
        env = steps()['env']
        self.assertEqual(env['PROVIDER'], '${{ secrets.CANDIDATE_PROVIDER }}')
        self.assertEqual(env['REPO_PATH'], '${{ secrets.CANDIDATE_IMAGE_PATH }}')

    def test_missing_or_incorrect_settings_stop_before_artifact_access(self):
        script = steps()['steps'][0]['run']
        with tempfile.TemporaryDirectory() as d:
            marker = Path(d) / 'accessed'
            stub = Path(d) / 'gh'
            stub.write_text('#!/bin/sh\ntouch "$MARKER"\nexit 1\n')
            stub.chmod(0o700)
            env = dict(PATH=d + ':' + os.environ['PATH'], MARKER=str(marker), ARTIFACT_ID='1', GITHUB_REPOSITORY='test/repo',
                       EXPECTED_SHA='a'*40, GITHUB_SHA='a'*40, PUBLISHER_SHA='b'*40,
                       RECEIPT_HASH='sha256:' + 'c'*64)
            for provider, repo in [('', 'fake-path'), ('fake-provider', ''), ('fake-provider', 'fake-path')]:
                with self.subTest(provider=provider, repo=repo):
                    result = subprocess.run(['bash', '-c', script], capture_output=True, text=True,
                                            env={**env, 'PROVIDER':provider, 'REPO_PATH':repo})
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse(marker.exists())
                    self.assertEqual(result.stdout, '')
                    self.assertEqual(result.stderr, '' if provider and repo else 'Missing protected publisher settings.\n')

    def test_signed_claims_and_exchange_boundary(self):
        source = inline('identity').split("node <<'NODE'\n", 1)[1].rsplit('main().catch(', 1)[0]
        fixture = (ROOT/'scripts/release/publisher-fixture.js.txt').read_text()
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(['node', '-'], input=source+fixture, text=True, check=True,
                           env={'PATH':os.environ['PATH'], 'RUNNER_TEMP':d}, timeout=15)

    def test_receipt_gate(self):
        def sha(b): return 'sha256:'+hashlib.sha256(b).hexdigest()
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); data=root/'candidate'; data.mkdir()
            config=json.dumps({'os':'linux','architecture':'amd64','rootfs':{'diff_ids':[sha(b'diff')]}}).encode()
            layer=b'layer'; manifest=json.dumps({'config':{'digest':sha(config)},'layers':[{'digest':sha(layer)}]}).encode()
            (data/'image.tar').write_bytes(b'archive'); components=root/'returned'; components.mkdir()
            for name,body in [('manifest.json',manifest),(sha(config)[7:],config),(sha(layer)[7:],layer)]:
                (components/name).write_bytes(body)
            # Stub the installed package and OCI transport. The shell hashes every byte itself.
            query = root / 'dpkg-query'
            query.write_text("#!/bin/sh\necho 'install ok installed 1.13.3+ds1-2ubuntu0.24.04.3'\n")
            query.chmod(0o700)
            tool=root/'skopeo'; tool.write_text('#!/bin/bash\nset -eu\ntest "$1" = copy && test "$2" = --preserve-digests && test "$3" = oci-archive:image.tar:public\ncp "$RUNNER_TEMP"/returned/* "${4#dir:}/"\n'); tool.chmod(0o700)
            record=dict(repository='repo',commit='a'*40,run_id='9',attempt='1',platform='linux/amd64',
                        archive=sha(b'archive'),config=sha(config),manifest=sha(manifest),layers=[sha(layer)],diff_ids=[sha(b'diff')])
            script=inline('verify_handoff'); env=dict(PATH=str(root)+':'+os.environ['PATH'],RUNNER_TEMP=d,
                         EXPECTED_SHA='a'*40,GITHUB_RUN_ID='9',GITHUB_REPOSITORY='repo')
            def run(r,expected=True,wrong_hash=False):
                raw=json.dumps(r).encode(); (data/'receipt.json').write_bytes(raw)
                result=subprocess.run(['bash','-c',script],env={**env,'RECEIPT_HASH':sha(b'wrong' if wrong_hash else raw)},capture_output=True)
                self.assertEqual(result.returncode==0,expected,result.stderr.decode())
            run(record); run(record,False,True)
            for k,v in [('platform','linux/arm64'),('attempt','2'),('run_id','10'),('commit','b'*40),
                        ('manifest',sha(b'x')),('config',sha(b'x')),('archive',sha(b'x')),('layers',[sha(b'x')]),('diff_ids',[sha(b'x')])]:
                with self.subTest(k=k): run({**record,k:v},False)
            (components/sha(layer)[7:]).write_bytes(b'corrupt'); run(record,False)
            (components/sha(layer)[7:]).write_bytes(layer)
            query.write_text("#!/bin/sh\necho 'install ok installed 99'\n")
            run(record,False)
