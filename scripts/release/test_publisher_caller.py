"""Check the real CI job graph and execute its unprivileged operation guard offline."""
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

CI = Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml'
PIN = '930766905c2e683b6eba93160adbd71909de9c34'


class CallerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Normalize Psych's YAML 1.1 interpretation of the unquoted `on` key.
        cls.workflow = json.loads(subprocess.check_output([
            'ruby', '-ryaml', '-rjson', '-e',
            'w=YAML.load_file(ARGV[0]); w["on"] ||= w.delete(true); puts JSON.generate(w)', str(CI)]))
        cls.jobs = cls.workflow['jobs']
        cls.guard = cls.jobs['image']['steps'][0]

    def test_only_pinned_call_can_request_identity(self):
        self.assertEqual(self.workflow['permissions'], {'contents': 'read'})
        self.assertEqual(set(self.workflow['on']), {'workflow_dispatch', 'push', 'pull_request'})
        choice = self.workflow['on']['workflow_dispatch']['inputs']['publish_candidate']
        self.assertEqual(choice['default'], 'off')
        self.assertEqual(choice['options'], ['off', 'claims', 'publish'])
        for name, job in self.jobs.items():
            if name != 'publisher':
                self.assertNotIn('permissions', job)
                self.assertNotIn('uses', job)
                self.assertNotIn('secrets', job)
        job = self.jobs['publisher']
        self.assertEqual(job['uses'], 'Zihao-Qi/echo-coach/.github/workflows/candidate-publisher.yml@' + PIN)
        self.assertEqual(job['permissions'], {'contents':'read', 'actions':'read', 'id-token':'write'})
        self.assertEqual(set(job['needs']), {'checks','e2e','image','rehearse'})
        self.assertEqual(job['with'], {
            'expected_sha': '${{ inputs.expected_sha }}',
            'requested_stage': '${{ inputs.publish_candidate }}',
            'artifact_id': '${{ needs.image.outputs.artifact_id }}',
            'receipt_hash': '${{ needs.image.outputs.receipt_hash }}',
        })
        self.assertEqual(self.jobs['image']['outputs']['requested_stage'], '${{ steps.operation.outputs.stage }}')
        self.assertEqual(self.guard['id'], 'operation')
        self.assertEqual(self.guard['if'], "github.event_name == 'workflow_dispatch'")
        for check in ['success()', "github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/main'",
                      'inputs.expected_sha == github.sha', 'needs.image.outputs.requested_stage == inputs.publish_candidate',
                      'vars.CANDIDATE_STAGE == inputs.publish_candidate', "vars.CANDIDATE_PUBLISHER_SHA == '" + PIN + "'"]:
            self.assertIn(check, job['if'])

    def test_pass_only_the_two_matching_environment_secret_names(self):
        # Exact equality rejects omission, renaming, swapped values, extra secrets and inherit.
        self.assertEqual(self.jobs['publisher'].get('secrets'), {
            'CANDIDATE_PROVIDER': '${{ secrets.CANDIDATE_PROVIDER }}',
            'CANDIDATE_IMAGE_PATH': '${{ secrets.CANDIDATE_IMAGE_PATH }}',
        })

    def operation(self, request, **changes):
        with tempfile.TemporaryDirectory() as d:
            output = Path(d) / 'output'
            env = dict(PATH=os.environ['PATH'], GITHUB_OUTPUT=str(output), REQUEST=request,
                       ENABLED_STAGE=request, PUBLISHER_SHA=PIN, GITHUB_ACTOR_ID='35388022',
                       GITHUB_REPOSITORY_ID='1183699160', GITHUB_REPOSITORY_OWNER_ID='35388022',
                       GITHUB_EVENT_NAME='workflow_dispatch', GITHUB_REF='refs/heads/main', GITHUB_RUN_ATTEMPT='1')
            result = subprocess.run(['bash','-c',self.guard['run']], env={**env, **changes}, capture_output=True)
            return result.returncode, output.read_text() if output.exists() else ''

    def test_rehearsal_never_selects_a_stage(self):
        for request in ['', 'off']:
            self.assertEqual(self.operation(request, ENABLED_STAGE='publish'), (0,''))

    def test_explicit_matching_stage_required(self):
        for stage in ['claims','publish']:
            self.assertEqual(self.operation(stage), (0, 'stage=' + stage + '\n'))
            for key, value in [('ENABLED_STAGE',''), ('ENABLED_STAGE','claims' if stage=='publish' else 'publish'),
                               ('PUBLISHER_SHA',''), ('PUBLISHER_SHA','a'*40), ('GITHUB_RUN_ATTEMPT','2'),
                               ('GITHUB_EVENT_NAME','pull_request'), ('GITHUB_EVENT_NAME','push'),
                               ('GITHUB_REF','refs/tags/main'), ('GITHUB_REF','refs/heads/other'),
                               ('GITHUB_ACTOR_ID','42'), ('GITHUB_REPOSITORY_ID','42'), ('GITHUB_REPOSITORY_OWNER_ID','42')]:
                with self.subTest(stage=stage, key=key, value=value):
                    self.assertEqual(self.operation(stage, **{key:value}), (1,''))
        for bad in ['true','PUBLISH','claims\nstage=publish']:
            self.assertEqual(self.operation(bad), (1,''))
