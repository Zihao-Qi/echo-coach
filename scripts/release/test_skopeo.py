"""Exercise the inline installer offline. Never run sudo, real APT or package scripts."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PIN = '1.13.3+ds1-2ubuntu0.24.04.3'
KEY = '/usr/share/keyrings/ubuntu-archive-keyring.gpg'
CHECK = "test \"$(dpkg-query -W -f='${Status} ${Version}' skopeo)\" = 'install ok installed " + PIN + "'"


def jobs(name):
    return json.loads(subprocess.check_output(['ruby', '-ryaml', '-rjson', '-e',
        'puts JSON.generate(YAML.load_file(ARGV[0]).fetch("jobs"))',
        str(ROOT / '.github/workflows' / name)]))


class InstallerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.transfer = jobs('candidate-publisher.yml')['transfer']
        cls.steps = cls.transfer['steps']
        cls.script = cls.steps[1].get('run', '')

    def test_publisher_order(self):
        self.assertEqual(self.transfer['runs-on'], 'ubuntu-24.04')
        self.assertIn('actions/artifacts/', self.steps[0]['run'])
        self.assertEqual(self.steps[1].get('id'), 'install_skopeo')
        self.assertEqual(set(self.steps[1]), {'name', 'id', 'run'})
        self.assertTrue(self.steps[2]['uses'].startswith('actions/download-artifact@'))
        self.assertEqual(self.steps[3]['id'], 'verify_handoff')
        self.assertIn(CHECK + '\nskopeo copy ', self.steps[3]['run'])
        self.assertNotIn('${{', self.script)
        self.assertEqual(self.script.splitlines()[0],
            "sudo env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C bash -euo pipefail <<'ROOT'")
        self.assertTrue(self.script.endswith('\nROOT\n'))

    def test_caller_parity_and_order(self):
        ci = jobs('ci.yml')
        manual = "github.event_name == 'workflow_dispatch'"
        image, rehearse = ci['image'], ci['rehearse']
        self.assertEqual(image['steps'][0]['id'], 'operation')
        self.assertEqual(image['steps'][0]['if'], manual)
        self.assertEqual(rehearse['if'], manual)
        self.assertEqual(rehearse['needs'], ['checks', 'e2e', 'image'])
        for job, index, script in [(image, 1, 'build-tested.sh'), (rehearse, 0, 'local-roundtrip.sh')]:
            with self.subTest(script=script):
                self.assertEqual(job['runs-on'], 'ubuntu-24.04')
                steps = job['steps']
                expected = dict(self.steps[1])
                if job is image:
                    expected['if'] = manual + " || github.event_name == 'pull_request'"
                self.assertEqual(steps[index], expected)
                self.assertTrue(steps[index+1]['uses'].startswith('actions/checkout@'))
                run = next(s for s in steps if 'bash scripts/release/' + script in s.get('run', ''))
                if job is image:
                    self.assertEqual(run['if'], manual)
                    self.assertIn('candidate.py guard', steps[index+2]['run'])
                for step in steps:
                    if step is not steps[index]:
                        self.assertNotIn('apt-get', step.get('run', ''))
                before, sep, _ = (ROOT / 'scripts/release' / script).read_text().partition('\nskopeo ')
                self.assertTrue(sep and before.endswith('\n' + CHECK))

    def exercise(self, case):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'os-release').write_text('ID=ubuntu\nVERSION_CODENAME=noble\n')
            if case != 'missing-key':
                (root / 'keyring').touch()
            # Run just the quoted heredoc in scratch space with shell function doubles.
            self.assertTrue(self.script.startswith("sudo env -i "))
            body = self.script.split('\n', 1)[1].removesuffix('ROOT\n')
            self.assertNotIn('sudo', body)
            body = body.replace('/etc/os-release', './os-release').replace('test -r ' + KEY, 'test -r ./keyring')
            body = body.replace('/tmp/echo-apt.', './echo-apt.')
            stubs = r'''
                install() { mkdir -p "${@: -1}"; }
                rm() {
                  command rm "$@"
                  case "$scenario" in cleanup|both) return 1 ;; esac
                }
                dpkg() {
                  case "$1" in
                    --print-architecture) echo amd64 ;;
                    --compare-versions) test "$2" != 99 && test "$3" = le && test "$4" = "$expected" ;;
                    *) return 2 ;;
                  esac
                }
                dpkg-query() {
                  if test -e installed; then
                    if test "$scenario" = drift; then echo 'install ok installed 99';
                    else echo "install ok installed $expected"; fi
                  elif test "$scenario" = newer; then echo 'install ok installed 99';
                  elif test "$scenario" = existing || test "$scenario" = unavailable; then echo "install ok installed $expected";
                  else return 1; fi
                }
                apt-get() {
                  echo "$*" >> calls
                  cp "$APT_CONFIG" "$1.conf"
                  cp "$dir/ubuntu.list" sources
                  test -d "$dir/lists/partial" && test -d "$dir/archives/partial" || return 17
                  case "$scenario:$1" in
                    index:update|install:install|both:install) return 100 ;;
                    warn-index:update|warn-install:install) echo 'W: Download is performed unsandboxed as root' >&2 ;;
                    unavailable:install) echo 'Reinstallation of skopeo is not possible, it cannot be downloaded.'; return 0 ;;
                  esac
                  if test "$1" = install; then touch installed; fi
                }
            '''
            result = subprocess.run(['bash', '-euo', 'pipefail', '-c', stubs + body], cwd=root,
                env={'PATH':'/usr/bin:/bin', 'expected':PIN, 'scenario':case}, capture_output=True, text=True)
            self.assertEqual(list(root.glob('echo-apt.*')), [], result.stderr)
            calls = (root / 'calls').read_text().splitlines() if (root / 'calls').exists() else []
            expected = ['update', 'install -y --reinstall skopeo=' + PIN]
            count = 0 if case in ('missing-key', 'newer') else 1 if case in ('index', 'warn-index') else 2
            self.assertEqual(calls, expected[:count], result.stderr)
            if case in ('success', 'existing'):
                self.assertEqual(result.returncode, 0, result.stderr)
                self.check_inputs(root)
            else:
                self.assertNotEqual(result.returncode, 0)
                if case in ('cleanup', 'both'):
                    self.assertIn('Failed to clean temporary APT files.', result.stderr)
                if case in ('index', 'install', 'both'):
                    self.assertEqual(result.returncode, 100)

    def check_inputs(self, root):
        sources = (root / 'sources').read_text().splitlines()
        self.assertEqual(sources, [f'deb [arch=amd64 signed-by={KEY}] https://{host}.ubuntu.com/ubuntu {suite} main universe'
            for host, suite in [('archive','noble'), ('archive','noble-updates'), ('security','noble-security')]])
        config = (root / 'update.conf').read_text()
        self.assertEqual(config, (root / 'install.conf').read_text())
        for key, value in [('Dir::Etc::Parts','empty'), ('Dir::Etc::main','blank'),
                           ('Dir::Etc::PreferencesParts','empty'), ('Dir::Etc::Preferences','blank'),
                           ('Dir::Etc::sourceparts','empty'), ('Dir::Etc::sourcelist','ubuntu.list'),
                           ('Dir::State::lists','lists'), ('Dir::Cache::archives','archives')]:
            self.assertRegex(config, key + r' "\./echo-apt\.[a-zA-Z0-9]+/' + value + '";')
        for key, value in [('Dir::Cache::pkgcache',''), ('Dir::Cache::srcpkgcache',''),
                           ('Acquire::AllowInsecureRepositories','false'), ('Acquire::AllowDowngradeToInsecureRepositories','false'),
                           ('Acquire::https::Verify-Peer','true'), ('Acquire::https::Verify-Host','true'),
                           ('Acquire::http::AllowRedirect','false'), ('Acquire::https::AllowRedirect','false'),
                           ('Acquire::Check-Valid-Until','true'), ('APT::Get::AllowUnauthenticated','false'),
                           ('APT::Update::Error-Mode','any')]:
            self.assertIn(f'{key} "{value}";', config)

    def test_install_and_cleanup(self):
        for case in ('success', 'existing', 'missing-key', 'newer', 'index', 'install',
                     'warn-index', 'warn-install', 'unavailable', 'drift', 'cleanup', 'both'):
            with self.subTest(case=case):
                self.exercise(case)
