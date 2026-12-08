import * as assert from 'assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawnSync } from 'child_process';

const workflow = fs.readFileSync(
    path.resolve(__dirname, '../../../.github/workflows/version-release.yml'),
    'utf8'
);
const commitStep = workflow.match(
    /- name: 'Commit Version Bump'[\s\S]*?run: \|\r?\n([\s\S]*?)(?=\r?\n\s*- name:)/
)?.[1];
assert.ok(commitStep, 'Version bump step must exist');
const script = commitStep.replace(/^ {18}/gm, '');
const versionStep = workflow.match(
    /- name: 'Calculate Next Version'[\s\S]*?run: \|\r?\n([\s\S]*?)(?=\r?\n\s*- name:)/
)?.[1];
assert.ok(versionStep, 'Version calculation step must exist');
const versionScript = versionStep.replace(/^ {18}/gm, '');
const bash =
    process.platform === 'win32'
        ? path.resolve(
              execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(),
              '../../../bin/bash.exe'
          )
        : 'bash';

function runVersion(releaseType: string, version: string, tags: string[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-version-'));
    const outputFile = path.join(dir, 'output');
    fs.writeFileSync(outputFile, '');
    const result = spawnSync(
        bash,
        [
            '-e',
            '-c',
            `
node() { echo "$CURRENT_VERSION"; }
git() {
  case " $EXISTING_TAGS " in
    *" \${4#refs/tags/} "*) return 0 ;;
    *) return 1 ;;
  esac
}
${versionScript.replace(/\$\{\{ github\.event\.inputs\.release_type \}\}/g, releaseType)}
`,
        ],
        {
            encoding: 'utf8',
            env: {
                ...process.env,
                CURRENT_VERSION: version,
                EXISTING_TAGS: tags.join(' '),
                GITHUB_OUTPUT: outputFile,
            },
        }
    );
    const outputs = fs.readFileSync(outputFile, 'utf8');
    fs.rmSync(dir, { recursive: true, force: true });
    return { ...result, outputs };
}

function runCommit(
    options: {
        pushFailures?: number;
        rebaseFails?: boolean;
        testFailureAt?: number;
        upstreamChanges?: boolean;
    } = {}
) {
    return spawnSync(
        bash,
        [
            '-e',
            '-c',
            `
pushes=0
rebases=0
tests=0
git() {
  echo "git $*" >&2
  case "$1" in
    rev-parse) echo "$rebases" ;;
    rebase)
      ${options.rebaseFails ? 'return 1' : ':'}
      ${options.upstreamChanges ? 'rebases=$((rebases + 1))' : ':'}
      ;;
    push)
      pushes=$((pushes + 1))
      if [ "$pushes" -le "${options.pushFailures ?? 0}" ]; then return 1; fi
      ;;
  esac
  return 0
}
npm() {
  echo "npm $*" >&2
  if [ "$1" = test ]; then
    tests=$((tests + 1))
    if [ "$tests" -eq "${options.testFailureAt ?? 0}" ]; then return 1; fi
  fi
  return 0
}
sleep() { :; }
${script.replace(/\$\{\{ steps\.version\.outputs\.new_version \}\}/g, '1.17.0')}
`,
        ],
        {
            encoding: 'utf8',
            env: { ...process.env, RELEASE_BRANCH: 'main' },
        }
    );
}

describe('Release version bump', () => {
    it('serializes releases across branches without cancelling an active release', () => {
        assert.match(workflow, /group: version-release\s*\n/);
        assert.match(workflow, /cancel-in-progress: false/);
    });

    it('skips existing tags while preserving the requested release type', () => {
        for (const [type, current, tags, expected] of [
            ['minor', '1.18.2', ['v1.19.0', 'v1.20.0'], '1.21.0'],
            ['major', '1.18.2', ['v2.0.0', 'v3.0.0'], '4.0.0'],
            ['patch', '1.18.2', ['v1.18.3', 'v1.18.4'], '1.18.5'],
            ['minor', '1.18.2', [], '1.19.0'],
        ] as [string, string, string[], string][]) {
            const result = runVersion(type, current, tags);
            assert.equal(result.status, 0, result.stderr);
            const outputLines = result.outputs.split(/\r?\n/);
            assert.ok(outputLines.includes(`new_version=${expected}`));
            assert.ok(outputLines.includes(`tag_name=v${expected}`));
        }
    });

    it('rejects unsupported release types', () => {
        const result = runVersion('invalid', '1.18.2', ['v1.18.2']);
        assert.notEqual(result.status, 0);
        assert.match(result.stdout, /::error::Unsupported release type: invalid/);
    });

    it('tests before committing both version files and pushes without force', () => {
        const result = runCommit();
        assert.equal(result.status, 0, result.stderr);
        assert.match(
            result.stderr,
            /npm ci --ignore-scripts\nnpm test\ngit add package.json package-lock.json\ngit commit/
        );
        assert.match(
            result.stderr,
            /git fetch origin main\ngit rebase origin\/main\ngit rev-parse HEAD\ngit push origin HEAD:refs\/heads\/main/
        );
        assert.doesNotMatch(result.stderr, /--force/);
    });

    it('rebases and reruns migration tests before retrying a rejected push', () => {
        const result = runCommit({ pushFailures: 1, upstreamChanges: true });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stderr.match(/git push /g)?.length, 2);
        assert.equal(result.stderr.match(/git rebase /g)?.length, 2);
        assert.equal(result.stderr.match(/npm test/g)?.length, 3);
    });

    it('does not create a version commit when migration tests fail', () => {
        const result = runCommit({ testFailureAt: 1 });
        assert.notEqual(result.status, 0);
        assert.doesNotMatch(result.stderr, /git commit|git push/);
    });

    it('does not push if rebasing fails', () => {
        const result = runCommit({ rebaseFails: true });
        assert.notEqual(result.status, 0);
        assert.doesNotMatch(result.stderr, /git push/);
    });

    it('does not push if migration tests fail after rebasing', () => {
        const result = runCommit({ upstreamChanges: true, testFailureAt: 2 });
        assert.notEqual(result.status, 0);
        assert.equal(result.stderr.match(/npm test/g)?.length, 2);
        assert.doesNotMatch(result.stderr, /git push/);
    });

    it('fails explicitly after three rejected pushes', () => {
        const result = runCommit({ pushFailures: 3 });
        assert.notEqual(result.status, 0);
        assert.equal(result.stderr.match(/git push /g)?.length, 3);
        assert.match(result.stdout, /::error::Unable to push the version bump after 3 attempts/);
    });
});
