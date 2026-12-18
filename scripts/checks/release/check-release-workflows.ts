import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { parse } from 'yaml'

interface WorkflowObject {
  [key: string]: unknown
}

export const CHECKOUT_ACTION_REF =
  'actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09'
export const PNPM_SETUP_ACTION_REF =
  'pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1'
export const SETUP_NODE_ACTION_REF =
  'actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444'
export const UPLOAD_ARTIFACT_ACTION_REF =
  'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02'

const RELEASE_ACTION_REFS = [
  CHECKOUT_ACTION_REF,
  PNPM_SETUP_ACTION_REF,
  SETUP_NODE_ACTION_REF,
]

const RELEASE_CLI_PATTERN = /(?:^|\n)\s*pnpm release(?:\s|$)/

function asObject(value: unknown, label: string): WorkflowObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }

  return value as WorkflowObject
}

function getObject(
  parent: WorkflowObject,
  key: string,
  label: string,
): WorkflowObject {
  return asObject(parent[key], `${label}.${key}`)
}

function getSteps(job: WorkflowObject, label: string): WorkflowObject[] {
  const steps = job.steps

  if (!Array.isArray(steps)) {
    throw new TypeError(`${label}.steps must be an array`)
  }

  return steps.map((step, index) => asObject(step, `${label}.steps[${index}]`))
}

function getActionRefs(job: WorkflowObject, label: string): string[] {
  return getSteps(job, label)
    .filter(step => typeof step.uses === 'string')
    .map(step => String(step.uses))
}

function getRunCommands(job: WorkflowObject, label: string): string[] {
  return getSteps(job, label)
    .filter(step => typeof step.run === 'string')
    .map(step => String(step.run).trim())
}

function getStepOrder(job: WorkflowObject, label: string): string[] {
  return getSteps(job, label).map((step, index) => {
    if (typeof step.name === 'string') return step.name
    if (typeof step.uses === 'string') return step.uses
    if (typeof step.run === 'string') return String(step.run).trim()

    throw new Error(`${label}.steps[${index}] must have name, uses, or run`)
  })
}

export function githubExpression(value: string): string {
  const dollar = String.fromCharCode(36)
  return `${dollar}{{ ${value} }}`
}

export function shellVariable(value: string): string {
  const dollar = String.fromCharCode(36)
  return `${dollar}{${value}}`
}

/**
 * The guard that keeps an evidence-free dispatch from publishing.
 *
 * A static pairing report answers "do the pins agree" and leaves every commit
 * field null. `core_commit` is supplied separately by the dispatch input, so a
 * static report plus a syntactically valid SHA would look complete while the
 * pair was never checked. The mode is what distinguishes them, and it has to
 * be asserted in both workflows rather than trusted from the dispatch.
 */
export const PAIRING_MODE_GUARD: readonly string[] = [
  '# A static pairing report carries no Core commit at all, so a',
  '# dispatch that reached here with mode=static is evidence-free even',
  '# though `core_commit` happens to parse. The mode says which question',
  '# was answered; only `online` answers the pairing one.',
  'if [ "$PAIRING_MODE" != "online" ]; then',
  `  echo "::error::pairing_mode is '$PAIRING_MODE'; publish requires an online pairing check"`,
  '  exit 1',
  'fi',
]

/**
 * The version decides the npm dist-tag. This shell is the workflow-side copy of
 * the rule in `scripts/release/channel.ts`; `releaseChannelCases()` documents
 * the mapping both implementations must agree on, and the unit tests assert
 * every case against `resolveChannel()`.
 */
export function releaseChannelScript(): string {
  return [
    'channel_of() {',
    '  case "$1" in',
    '    *-canary.*) echo canary ;;',
    '    *-rc.*) echo rc ;;',
    '    *-beta.*) echo beta ;;',
    '    *-*) echo invalid ;;',
    '    *) echo latest ;;',
    '  esac',
    '}',
    'expected="$(channel_of "$VERSION")"',
    'if [ "$expected" = invalid ]; then',
    '  echo "::error::unsupported prerelease identifier in $VERSION"',
    '  exit 1',
    'fi',
    'if [ "$TAG" != "$expected" ]; then',
    '  echo "::error::version $VERSION must publish under dist-tag $expected, not $TAG"',
    '  exit 1',
    'fi',
  ].join('\n')
}

export const RELEASE_DIST_TAGS = ['beta', 'rc', 'latest'] as const

/** The publish job's Core/UI pinning gate, asserted verbatim by the checker. */
/** The publish job's registry reachability preflight. */
/**
 * The read-only verification command. Shared by the publish workflow and its
 * contract test so the two cannot drift: the report flag is what makes a
 * failed run leave evidence, and the window is what gives npm's propagation
 * tail enough room.
 */
export function verifiedPublishedCommand(): string {
  return [
    'pnpm release:verify:published \\',
    '  --version "$VERSION" \\',
    '  --tag "$TAG" \\',
    '  --latest-baseline "$LATEST_BASELINE" \\',
    '  --release-sha "$RELEASE_SHA" \\',
    '  --report "$VERIFICATION_REPORT"',
  ].join('\n')
}

export function publishPreflightCommand(): string {
  return [
    'pnpm exec tsx scripts/checks/release/check-publish-preflight.ts --version "$VERSION" --tag "$TAG" --out "$PREFLIGHT_REPORT"',
  ].join('\n')
}

/**
 * Offline Core alignment gate run during a release rehearsal. It validates
 * exact package pins without requiring a GitHub token or publishing anything.
 */
export function staticPairingCommand(): string {
  return [
    'pnpm exec tsx scripts/checks/release/check-release-pairing.ts \\',
    '  --version "$VERSION" \\',
    '  --core-version "$CORE_VERSION"',
  ].join('\n')
}

/**
 * The pairing command a publishing workflow must run.
 *
 * `--online` is the part that matters: without it the checker only reads the
 * UI tree, so it would never consult Core's tag or Core's record. A publish
 * that ran the static half and called it verified would be checking nothing
 * about the pair.
 */
export function pairingCommand(version = '$VERSION'): string {
  return [
    'pnpm exec tsx scripts/checks/release/check-release-pairing.ts \\',
    `  --version "${version}" \\`,
    '  --core-version "$CORE_VERSION" \\',
    '  --release-sha "$RELEASE_SHA" \\',
    '  --expected-core-commit "$CORE_COMMIT" \\',
    '  --online \\',
    '  --out "$PAIRING_REPORT"',
  ].join('\n')
}

/**
 * The publish workflow must confirm the release tag still points at the
 * immutable release commit. A lightweight tag resolves straight to a commit
 * while an annotated tag resolves to a tag object first, so compare the peeled
 * commit and let either tag kind satisfy the same release SHA.
 */
export function revalidateReleaseTagScript(versionExpression: string): string {
  return [
    '# A lightweight tag resolves straight to a commit, while an annotated',
    '# tag resolves to a tag object first. Compare the peeled commit so both',
    '# tag kinds verify against the same immutable release SHA.',
    'remote_tag_sha="$(',
    `  git fetch --force --no-tags origin "refs/tags/v${versionExpression}:refs/tags/v${versionExpression}" >/dev/null 2>&1`,
    `  git rev-parse "refs/tags/v${versionExpression}^{commit}"`,
    ')"',
    'test "$remote_tag_sha" = "$RELEASE_SHA"',
  ].join('\n')
}

function getNamedStep(
  job: WorkflowObject,
  name: string,
  label: string,
): WorkflowObject {
  const step = getSteps(job, label).find(candidate => candidate.name === name)

  if (!step) throw new Error(`${label} must contain step "${name}"`)

  return step
}

function getActionStep(
  job: WorkflowObject,
  action: string,
  label: string,
): WorkflowObject {
  const step = getSteps(job, label).find(candidate => candidate.uses === action)

  if (!step) throw new Error(`${label} must contain action "${action}"`)

  return step
}

function readWorkflow(
  root: string,
  name: string,
): {
  source: string
  workflow: WorkflowObject
} {
  const source = readFileSync(
    resolve(root, `.github/workflows/${name}`),
    'utf-8',
  )

  return {
    source,
    workflow: asObject(parse(source) as unknown, name),
  }
}

function formatValue(value: unknown): string {
  const serialized = JSON.stringify(value)
  return serialized === undefined ? String(value) : serialized
}

function expectEqual(
  actual: unknown,
  expected: unknown,
  label: string,
  errors: string[],
): void {
  if (!isDeepStrictEqual(actual, expected)) {
    errors.push(
      `${label} must be ${formatValue(expected)}. Found: ${formatValue(actual)}`,
    )
  }
}

function expectNotContains(
  source: string,
  forbidden: string,
  label: string,
  errors: string[],
): void {
  if (source.includes(forbidden)) {
    errors.push(`${label} must not contain "${forbidden}"`)
  }
}

function expectNotMatch(
  source: string,
  forbidden: RegExp,
  label: string,
  errors: string[],
): void {
  if (forbidden.test(source)) {
    errors.push(`${label} must not match ${forbidden}`)
  }
}

function expectPathAbsent(root: string, path: string, errors: string[]): void {
  if (existsSync(resolve(root, path))) {
    errors.push(`${path} must not exist`)
  }
}

function expectFailClosedStep(
  step: WorkflowObject,
  label: string,
  errors: string[],
): void {
  expectEqual(step.if, undefined, `${label}.if`, errors)
  expectEqual(
    step['continue-on-error'],
    undefined,
    `${label}.continue-on-error`,
    errors,
  )
  expectEqual(step.shell, undefined, `${label}.shell`, errors)
}

function expectFailClosedRunSteps(
  job: WorkflowObject,
  label: string,
  errors: string[],
): void {
  expectEqual(job.defaults, undefined, `${label}.defaults`, errors)
  expectEqual(
    job['continue-on-error'],
    undefined,
    `${label}.continue-on-error`,
    errors,
  )

  getSteps(job, label).forEach((step, index) => {
    if (typeof step.run === 'string') {
      expectFailClosedStep(step, `${label}.steps[${index}]`, errors)
    }
  })
}

function checkReleaseWorkflow(root: string, errors: string[]): void {
  const { source, workflow } = readWorkflow(root, 'release.yml')
  const triggers = getObject(workflow, 'on', 'release')
  const workflowDispatch = getObject(
    triggers,
    'workflow_dispatch',
    'release.on',
  )
  const inputs = getObject(
    workflowDispatch,
    'inputs',
    'release.on.workflow_dispatch',
  )
  const jobs = getObject(workflow, 'jobs', 'release')
  const validateContext = getObject(jobs, 'validate-context', 'release.jobs')
  const dryRunJob = getObject(jobs, 'dry-run', 'release.jobs')
  const release = getObject(jobs, 'release', 'release.jobs')
  const dispatchPublish = getObject(jobs, 'dispatch-publish', 'release.jobs')
  const validateContextSteps = getSteps(
    validateContext,
    'release.jobs.validate-context',
  )
  const dryRunSteps = getSteps(dryRunJob, 'release.jobs.dry-run')
  const releaseSteps = getSteps(release, 'release.jobs.release')
  const dispatchPublishSteps = getSteps(
    dispatchPublish,
    'release.jobs.dispatch-publish',
  )
  const dryRunCommands = dryRunSteps.filter(
    step => typeof step.run === 'string' && RELEASE_CLI_PATTERN.test(step.run),
  )
  const releaseCommands = releaseSteps.filter(
    step => typeof step.run === 'string' && RELEASE_CLI_PATTERN.test(step.run),
  )
  const inlinePublishCommands = validateContextSteps
    .concat(dryRunSteps, releaseSteps, dispatchPublishSteps)
    .filter(
      step => typeof step.run === 'string' && step.run.includes('ci-publish'),
    )
  const dryRunInstallSteps = dryRunSteps.filter(
    step => step.run === 'pnpm install --frozen-lockfile',
  )
  const releaseInstallSteps = releaseSteps.filter(
    step => step.run === 'pnpm install --frozen-lockfile',
  )
  const dryRunCheckout = getActionStep(
    dryRunJob,
    CHECKOUT_ACTION_REF,
    'release.jobs.dry-run',
  )
  const validateContextStep = getNamedStep(
    validateContext,
    'Verify release context',
    'release.jobs.validate-context',
  )
  const validateChannelStep = getNamedStep(
    validateContext,
    'Verify release channel',
    'release.jobs.validate-context',
  )
  const checkout = getActionStep(
    release,
    CHECKOUT_ACTION_REF,
    'release.jobs.release',
  )
  const dryRunRevision = getNamedStep(
    dryRunJob,
    'Verify dispatch revision',
    'release.jobs.dry-run',
  )
  const revision = getNamedStep(
    release,
    'Verify dispatch revision',
    'release.jobs.release',
  )
  const dryRun = getNamedStep(
    dryRunJob,
    'Dry-run release',
    'release.jobs.dry-run',
  )
  const dryRunPairing = getNamedStep(
    dryRunJob,
    'Verify Core version alignment (static)',
    'release.jobs.dry-run',
  )
  const realRelease = getNamedStep(
    release,
    'Verify prepared release',
    'release.jobs.release',
  )
  const tagRelease = getNamedStep(
    release,
    'Tag release',
    'release.jobs.release',
  )
  const releasePairing = getNamedStep(
    release,
    'Verify immutable Core/UI pairing',
    'release.jobs.release',
  )
  const coreImmutable = getNamedStep(
    dispatchPublish,
    'Verify the Core release is immutable',
    'release.jobs.dispatch-publish',
  )
  const dispatchPublishStep = getNamedStep(
    dispatchPublish,
    'Dispatch publish workflow',
    'release.jobs.dispatch-publish',
  )

  expectEqual(
    Object.keys(triggers),
    ['workflow_dispatch'],
    'release.on triggers',
    errors,
  )
  expectEqual(
    Object.keys(jobs),
    ['validate-context', 'dry-run', 'release', 'dispatch-publish'],
    'release.jobs',
    errors,
  )
  expectEqual(
    dryRunCommands.length,
    1,
    'release.jobs.dry-run pnpm release step count',
    errors,
  )
  expectEqual(
    releaseCommands.length,
    0,
    'release.jobs.release pnpm release step count',
    errors,
  )
  expectEqual(
    inlinePublishCommands.length,
    0,
    'release.jobs.release ci-publish step count',
    errors,
  )
  expectEqual(
    getObject(inputs, 'version', 'release.on.workflow_dispatch.inputs'),
    {
      description:
        'Release version, for example 0.1.0-beta.0, 0.2.0-rc.0 or 0.2.0',
      required: true,
      type: 'string',
    },
    'release.on.workflow_dispatch.inputs.version',
    errors,
  )
  expectEqual(
    getObject(inputs, 'core_version', 'release.on.workflow_dispatch.inputs'),
    {
      description:
        'The Zeus Core version this UI release was verified against, for example 0.2.0-rc.5. Required, and never derived from version.',
      required: true,
      type: 'string',
    },
    'release.on.workflow_dispatch.inputs.core_version',
    errors,
  )
  expectEqual(
    getObject(inputs, 'tag', 'release.on.workflow_dispatch.inputs'),
    {
      description: 'npm dist-tag',
      required: true,
      default: 'beta',
      type: 'choice',
      options: [...RELEASE_DIST_TAGS],
    },
    'release.on.workflow_dispatch.inputs.tag',
    errors,
  )
  expectEqual(
    getObject(inputs, 'dry_run', 'release.on.workflow_dispatch.inputs'),
    {
      description: 'Run with --dry-run (no commit, no publish)',
      required: true,
      default: true,
      type: 'boolean',
    },
    'release.on.workflow_dispatch.inputs.dry_run',
    errors,
  )
  expectEqual(
    getObject(workflow, 'permissions', 'release'),
    { contents: 'read' },
    'release.permissions',
    errors,
  )
  expectEqual(workflow.defaults, undefined, 'release.defaults', errors)
  expectEqual(
    getObject(workflow, 'concurrency', 'release'),
    {
      group: `release-${githubExpression('github.repository')}`,
      'cancel-in-progress': false,
    },
    'release.concurrency',
    errors,
  )
  expectEqual(
    validateContext['runs-on'],
    'ubuntu-latest',
    'release.jobs.validate-context.runs-on',
    errors,
  )
  expectEqual(
    getObject(validateContext, 'permissions', 'release.jobs.validate-context'),
    {},
    'release.jobs.validate-context.permissions',
    errors,
  )
  expectEqual(
    getActionRefs(validateContext, 'release.jobs.validate-context'),
    [],
    'release.jobs.validate-context action refs',
    errors,
  )
  expectEqual(
    getObject(validateContext, 'env', 'release.jobs.validate-context'),
    {
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
    },
    'release.jobs.validate-context.env',
    errors,
  )
  expectEqual(
    validateContextStep.run,
    'test "$GITHUB_REF" = "refs/heads/main"',
    'release.jobs.validate-context.steps.Verify release context.run',
    errors,
  )
  expectEqual(
    String(validateChannelStep.run).trim(),
    releaseChannelScript(),
    'release.jobs.validate-context.steps.Verify release channel.run',
    errors,
  )
  expectEqual(
    dryRunJob.needs,
    'validate-context',
    'release.jobs.dry-run.needs',
    errors,
  )
  expectEqual(
    dryRunJob.if,
    githubExpression(
      "github.ref == 'refs/heads/main' && inputs.dry_run == true",
    ),
    'release.jobs.dry-run.if',
    errors,
  )
  expectEqual(
    getObject(dryRunJob, 'permissions', 'release.jobs.dry-run'),
    { contents: 'read' },
    'release.jobs.dry-run.permissions',
    errors,
  )
  expectEqual(
    getObject(dryRunJob, 'env', 'release.jobs.dry-run'),
    {
      PUPPETEER_SKIP_DOWNLOAD: 'true',
      VERSION: githubExpression('inputs.version'),
      CORE_VERSION: githubExpression('inputs.core_version'),
      TAG: githubExpression('inputs.tag'),
    },
    'release.jobs.dry-run.env',
    errors,
  )
  expectEqual(
    getActionRefs(dryRunJob, 'release.jobs.dry-run'),
    RELEASE_ACTION_REFS,
    'release.jobs.dry-run action refs',
    errors,
  )
  expectEqual(
    getObject(dryRunCheckout, 'with', 'release.jobs.dry-run.checkout'),
    {
      'fetch-depth': 0,
      ref: 'main',
      'persist-credentials': false,
    },
    'release.jobs.dry-run.checkout.with',
    errors,
  )
  expectEqual(
    dryRunRevision.run,
    'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
    'release.jobs.dry-run.steps.Verify dispatch revision.run',
    errors,
  )
  expectEqual(
    dryRunInstallSteps.length,
    1,
    'release.jobs.dry-run frozen install step count',
    errors,
  )
  expectEqual(
    String(dryRunPairing.run).trim(),
    staticPairingCommand(),
    'release.jobs.dry-run.steps.Verify Core version alignment (static).run',
    errors,
  )
  expectEqual(
    String(dryRun.run).trim(),
    'pnpm release "$VERSION" --tag "$TAG" --dry',
    'release.jobs.dry-run.steps.Dry-run release.run',
    errors,
  )
  expectNotContains(
    JSON.stringify(dryRunJob),
    'NPM_TOKEN',
    'release.jobs.dry-run',
    errors,
  )
  expectNotContains(
    JSON.stringify(dryRunJob),
    'NODE_AUTH_TOKEN',
    'release.jobs.dry-run',
    errors,
  )

  expectEqual(
    release.needs,
    'validate-context',
    'release.jobs.release.needs',
    errors,
  )
  expectEqual(
    release.if,
    githubExpression(
      "github.ref == 'refs/heads/main' && inputs.dry_run == false",
    ),
    'release.jobs.release.if',
    errors,
  )
  expectEqual(
    getObject(release, 'permissions', 'release.jobs.release'),
    { contents: 'write' },
    'release.jobs.release.permissions',
    errors,
  )
  expectEqual(
    getObject(release, 'outputs', 'release.jobs.release'),
    {
      release_sha: githubExpression('steps.tag_release.outputs.sha'),
      /*
       * `core-commit`, not `core_commit`: the step now writes a hyphenated
       * output key. The underscore version was referenced for months while the
       * step wrote nothing at all, which is why the dispatch job refused with
       * "pairing record coreCommit is not a full SHA" after the tag existed.
       * The pairing check now derives it from the report it just produced, so
       * this key has a producer rather than only consumers.
       */
      core_commit: githubExpression('steps.pairing_core.outputs.core-commit'),
      core_tag: githubExpression('steps.pairing_core.outputs.core-tag'),
      pairing_mode: githubExpression('steps.pairing_core.outputs.mode'),
      channel: githubExpression('steps.pairing_core.outputs.channel'),
      /*
       * How the pair was established, and — when an amendment was used — the
       * protected tag and commit that authorised it.
       *
       * Listed here because this assertion is exhaustive: a new output that
       * nobody declares makes the whole audit surface invisible to it, and the
       * next change to the workflow would be unconstrained. The values come
       * from the pairing report, never from the dispatch, so the run cannot
       * claim a pairing mode the check did not observe.
       */
      pairing_kind: githubExpression('steps.pairing_core.outputs.pairing-kind'),
      amendment_tag: githubExpression(
        'steps.pairing_core.outputs.amendment-tag',
      ),
      amendment_commit: githubExpression(
        'steps.pairing_core.outputs.amendment-commit',
      ),
    },
    'release.jobs.release.outputs',
    errors,
  )
  expectEqual(
    getObject(release, 'env', 'release.jobs.release'),
    {
      PUPPETEER_SKIP_DOWNLOAD: 'true',
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
    },
    'release.jobs.release.env',
    errors,
  )
  expectEqual(
    getActionRefs(release, 'release.jobs.release'),
    [...RELEASE_ACTION_REFS, UPLOAD_ARTIFACT_ACTION_REF],
    'release.jobs.release action refs',
    errors,
  )
  expectEqual(
    getObject(checkout, 'with', 'release.jobs.release.checkout'),
    {
      'fetch-depth': 0,
      ref: 'main',
      'persist-credentials': false,
    },
    'release.jobs.release.checkout.with',
    errors,
  )
  expectEqual(
    revision.run,
    'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
    'release.jobs.release.steps.Verify dispatch revision.run',
    errors,
  )
  expectEqual(
    releaseInstallSteps.length,
    1,
    'release.jobs.release frozen install step count',
    errors,
  )
  expectEqual(
    realRelease.if,
    undefined,
    'release.jobs.release.steps.Verify prepared release.if',
    errors,
  )
  // The publishing job must not re-run the release CLI: the version is committed
  // on main before dispatch so the tag can point at the dispatch revision. It
  // asserts the committed manifest already carries the release version instead.
  const realReleaseRun = String(realRelease.run)
  if (releaseCommands.length !== 0) {
    errors.push(
      'release.jobs.release.steps.Verify prepared release.run: the publishing job must not run the release CLI',
    )
  }
  if (!realReleaseRun.includes('pkg.version !== process.env.VERSION')) {
    errors.push(
      'release.jobs.release.steps.Verify prepared release.run: must assert the committed version against VERSION',
    )
  }
  const porcelainGuards = realReleaseRun.match(
    /test -z "\$\(git status --porcelain\)"/g,
  )
  if (porcelainGuards?.length !== 2) {
    errors.push(
      `release.jobs.release.steps.Verify prepared release.run: expected 2 clean-tree guards, found ${String(porcelainGuards?.length ?? 0)}`,
    )
  }
  expectEqual(
    String(tagRelease.run).trim(),
    [
      'release_sha="$(git rev-parse HEAD)"',
      'tag_api="repos/$GITHUB_REPOSITORY/git/ref/tags/v$VERSION"',
      '',
      'test "$release_sha" = "$GITHUB_SHA"',
      'main_sha="$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/main" --jq \'.object.sha\')"',
      'test "$main_sha" = "$release_sha"',
      '',
      'if tag_sha="$(gh api "$tag_api" --jq \'.object.sha\' 2>/dev/null)"; then',
      '  test "$tag_sha" = "$release_sha"',
      'else',
      '  gh api --method POST "repos/$GITHUB_REPOSITORY/git/refs" \\',
      '    --raw-field ref="refs/tags/v$VERSION" \\',
      '    --raw-field sha="$release_sha" >/dev/null',
      'fi',
      '',
      'test "$(gh api "$tag_api" --jq \'.object.sha\')" = "$release_sha"',
      'echo "sha=$release_sha" >> "$GITHUB_OUTPUT"',
    ].join('\n'),
    'release.jobs.release.steps.Tag release.run',
    errors,
  )
  expectEqual(
    tagRelease.id,
    'tag_release',
    'release.jobs.release.steps.Tag release.id',
    errors,
  )
  expectEqual(
    getObject(tagRelease, 'env', 'release.jobs.release.steps.Tag release'),
    { GH_TOKEN: githubExpression('github.token') },
    'release.jobs.release.steps.Tag release.env',
    errors,
  )
  // Only the steps that read GitHub state carry the workflow token.
  expectEqual(
    releaseSteps
      .filter(step => JSON.stringify(step.env || '').includes('github.token'))
      .map(step => step.name),
    ['Verify immutable Core/UI pairing', 'Tag release'],
    'release.jobs.release GitHub token steps',
    errors,
  )
  expectNotContains(
    JSON.stringify(release),
    'NPM_TOKEN',
    'release.jobs.release',
    errors,
  )
  expectNotContains(
    JSON.stringify(release),
    'NODE_AUTH_TOKEN',
    'release.jobs.release',
    errors,
  )

  expectEqual(
    dispatchPublish.needs,
    'release',
    'release.jobs.dispatch-publish.needs',
    errors,
  )
  expectEqual(
    dispatchPublish.if,
    githubExpression(
      "github.ref == 'refs/heads/main' && inputs.dry_run == false",
    ),
    'release.jobs.dispatch-publish.if',
    errors,
  )
  expectEqual(
    dispatchPublish['runs-on'],
    'ubuntu-latest',
    'release.jobs.dispatch-publish.runs-on',
    errors,
  )
  expectEqual(
    getObject(dispatchPublish, 'permissions', 'release.jobs.dispatch-publish'),
    { actions: 'write', contents: 'read' },
    'release.jobs.dispatch-publish.permissions',
    errors,
  )
  expectEqual(
    getObject(dispatchPublish, 'env', 'release.jobs.dispatch-publish'),
    {
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
      RELEASE_SHA: githubExpression('needs.release.outputs.release_sha'),
      CORE_COMMIT: githubExpression('needs.release.outputs.core_commit'),
      PAIRING_MODE: githubExpression('needs.release.outputs.pairing_mode'),
    },
    'release.jobs.dispatch-publish.env',
    errors,
  )
  expectEqual(
    getActionRefs(dispatchPublish, 'release.jobs.dispatch-publish'),
    [],
    'release.jobs.dispatch-publish action refs',
    errors,
  )
  expectEqual(
    String(dispatchPublishStep.run).trim(),
    [
      'gh workflow run publish.yml \\',
      '  --repo "$GITHUB_REPOSITORY" \\',
      '  --ref "v$VERSION" \\',
      '  --raw-field version="$VERSION" \\',
      '  --raw-field tag="$TAG" \\',
      '  --raw-field release_sha="$RELEASE_SHA" \\',
      '  --raw-field core_version="$CORE_VERSION" \\',
      '  --raw-field core_commit="$CORE_COMMIT" \\',
      '  --raw-field pairing_mode="$PAIRING_MODE"',
    ].join('\n'),
    'release.jobs.dispatch-publish.steps.Dispatch publish workflow.run',
    errors,
  )
  expectEqual(
    getObject(
      dispatchPublishStep,
      'env',
      'release.jobs.dispatch-publish.steps.Dispatch publish workflow',
    ),
    {
      GH_TOKEN: githubExpression('github.token'),
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
      RELEASE_SHA: githubExpression('needs.release.outputs.release_sha'),
      CORE_VERSION: githubExpression('inputs.core_version'),
      CORE_COMMIT: githubExpression('needs.release.outputs.core_commit'),
      PAIRING_MODE: githubExpression('needs.release.outputs.pairing_mode'),
    },
    'release.jobs.dispatch-publish.steps.Dispatch publish workflow.env',
    errors,
  )
  expectEqual(
    getStepOrder(validateContext, 'release.jobs.validate-context'),
    ['Verify release context', 'Verify release channel'],
    'release.jobs.validate-context step order',
    errors,
  )
  expectEqual(
    getStepOrder(dryRunJob, 'release.jobs.dry-run'),
    [
      CHECKOUT_ACTION_REF,
      'Verify dispatch revision',
      PNPM_SETUP_ACTION_REF,
      SETUP_NODE_ACTION_REF,
      'pnpm install --frozen-lockfile',
      'Verify Core version alignment (static)',
      'Dry-run release',
    ],
    'release.jobs.dry-run step order',
    errors,
  )
  expectEqual(
    getStepOrder(release, 'release.jobs.release'),
    [
      CHECKOUT_ACTION_REF,
      'Verify dispatch revision',
      PNPM_SETUP_ACTION_REF,
      SETUP_NODE_ACTION_REF,
      'pnpm install --frozen-lockfile',
      'Verify prepared release',
      'Verify immutable Core/UI pairing',
      'Preserve pairing evidence',
      'Tag release',
    ],
    'release.jobs.release step order',
    errors,
  )
  expectEqual(
    getStepOrder(dispatchPublish, 'release.jobs.dispatch-publish'),
    ['Verify the Core release is immutable', 'Dispatch publish workflow'],
    'release.jobs.dispatch-publish step order',
    errors,
  )
  expectFailClosedRunSteps(
    validateContext,
    'release.jobs.validate-context',
    errors,
  )
  expectFailClosedRunSteps(dryRunJob, 'release.jobs.dry-run', errors)
  expectFailClosedRunSteps(release, 'release.jobs.release', errors)
  expectFailClosedRunSteps(
    dispatchPublish,
    'release.jobs.dispatch-publish',
    errors,
  )
  expectEqual(
    getRunCommands(validateContext, 'release.jobs.validate-context'),
    ['test "$GITHUB_REF" = "refs/heads/main"', releaseChannelScript()],
    'release.jobs.validate-context run command order',
    errors,
  )
  expectEqual(
    getRunCommands(dryRunJob, 'release.jobs.dry-run'),
    [
      'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
      'pnpm install --frozen-lockfile',
      staticPairingCommand(),
      'pnpm release "$VERSION" --tag "$TAG" --dry',
    ],
    'release.jobs.dry-run run command order',
    errors,
  )
  expectEqual(
    getRunCommands(release, 'release.jobs.release'),
    [
      'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"',
      'pnpm install --frozen-lockfile',
      String(realRelease.run).trim(),
      String(releasePairing.run).trim(),
      String(tagRelease.run).trim(),
    ],
    'release.jobs.release run command order',
    errors,
  )
  expectEqual(
    getRunCommands(dispatchPublish, 'release.jobs.dispatch-publish'),
    [String(coreImmutable.run).trim(), String(dispatchPublishStep.run).trim()],
    'release.jobs.dispatch-publish run command order',
    errors,
  )
  expectNotContains(source, 'github.event.inputs', 'release.yml', errors)
  expectNotContains(source, 'secrets: inherit', 'release.yml', errors)
  expectNotContains(source, 'NPM_PUBLISH_TOKEN', 'release.yml', errors)
  expectNotContains(source, 'default@', 'release.yml', errors)
  expectNotContains(source, '--force', 'release.yml', errors)
  expectNotMatch(source, /^\s*git tag\s+-d(?:\s|$)/m, 'release.yml', errors)
  expectNotMatch(
    source,
    /^\s*git push\b[^\n]*--delete(?:\s|$)/m,
    'release.yml',
    errors,
  )
  expectNotMatch(
    source,
    /^\s*git push\b[^\n]+refs\/heads\/main/m,
    'release.yml',
    errors,
  )
  expectNotMatch(source, /^\s+git push\s*$/m, 'release.yml', errors)
  expectNotMatch(source, /^\s*git push(?:\s|$)/m, 'release.yml', errors)
}

function checkPublishWorkflow(root: string, errors: string[]): void {
  const { source, workflow } = readWorkflow(root, 'publish.yml')
  const triggers = getObject(workflow, 'on', 'publish')
  const workflowCall = getObject(triggers, 'workflow_call', 'publish.on')
  const inputs = getObject(workflowCall, 'inputs', 'publish.on.workflow_call')
  const secrets = getObject(workflowCall, 'secrets', 'publish.on.workflow_call')
  const workflowDispatch = getObject(
    triggers,
    'workflow_dispatch',
    'publish.on',
  )
  const dispatchInputs = getObject(
    workflowDispatch,
    'inputs',
    'publish.on.workflow_dispatch',
  )
  const jobs = getObject(workflow, 'jobs', 'publish')
  const publish = getObject(jobs, 'publish', 'publish.jobs')
  const publishSteps = getSteps(publish, 'publish.jobs.publish')
  const runCommands = getRunCommands(publish, 'publish.jobs.publish')
  const publishCommands = publishSteps.filter(
    step => typeof step.run === 'string' && step.run.includes('ci-publish'),
  )
  const inlineReleaseCommands = publishSteps.filter(
    step => typeof step.run === 'string' && RELEASE_CLI_PATTERN.test(step.run),
  )
  const checkout = getActionStep(
    publish,
    CHECKOUT_ACTION_REF,
    'publish.jobs.publish',
  )
  const publishStep = getNamedStep(
    publish,
    'Publish package',
    'publish.jobs.publish',
  )
  const verifyPublished = getNamedStep(
    publish,
    'Verify published packages',
    'publish.jobs.publish',
  )
  const verifyTag = getNamedStep(
    publish,
    'Verify release tag',
    'publish.jobs.publish',
  )
  const checkoutIndex = publishSteps.indexOf(checkout)
  const verifyTagIndex = publishSteps.indexOf(verifyTag)
  const installIndex = publishSteps.findIndex(
    step => step.run === 'pnpm install --frozen-lockfile',
  )
  const captureLatestBaseline = getNamedStep(
    publish,
    'Capture latest dist-tag baseline',
    'publish.jobs.publish',
  )
  const revalidateTag = getNamedStep(
    publish,
    'Revalidate release tag',
    'publish.jobs.publish',
  )
  const verifyContext = getNamedStep(
    publish,
    'Verify dispatch context',
    'publish.jobs.publish',
  )
  const installSteps = getSteps(publish, 'publish.jobs.publish').filter(
    step => step.run === 'pnpm install --frozen-lockfile',
  )

  expectEqual(
    Object.keys(triggers),
    ['workflow_call', 'workflow_dispatch'],
    'publish.on triggers',
    errors,
  )
  expectEqual(Object.keys(jobs), ['publish'], 'publish.jobs', errors)
  expectEqual(workflow.defaults, undefined, 'publish.defaults', errors)
  expectEqual(publish.if, undefined, 'publish.jobs.publish.if', errors)
  expectEqual(
    publishCommands.length,
    1,
    'publish.jobs.publish ci-publish step count',
    errors,
  )
  expectEqual(
    inlineReleaseCommands.length,
    0,
    'publish.jobs.publish pnpm release step count',
    errors,
  )
  expectEqual(
    getObject(inputs, 'version', 'publish.on.workflow_call.inputs'),
    { required: true, type: 'string' },
    'publish.on.workflow_call.inputs.version',
    errors,
  )
  expectEqual(
    getObject(inputs, 'tag', 'publish.on.workflow_call.inputs'),
    { required: true, type: 'string' },
    'publish.on.workflow_call.inputs.tag',
    errors,
  )
  expectEqual(
    getObject(inputs, 'release_sha', 'publish.on.workflow_call.inputs'),
    { required: true, type: 'string' },
    'publish.on.workflow_call.inputs.release_sha',
    errors,
  )
  expectEqual(
    getObject(inputs, 'core_version', 'publish.on.workflow_call.inputs'),
    { required: true, type: 'string' },
    'publish.on.workflow_call.inputs.core_version',
    errors,
  )
  expectEqual(
    getObject(inputs, 'core_commit', 'publish.on.workflow_call.inputs'),
    { required: true, type: 'string' },
    'publish.on.workflow_call.inputs.core_commit',
    errors,
  )
  expectEqual(
    getObject(inputs, 'pairing_mode', 'publish.on.workflow_call.inputs'),
    { required: true, type: 'string' },
    'publish.on.workflow_call.inputs.pairing_mode',
    errors,
  )
  expectEqual(
    dispatchInputs,
    {
      version: {
        description: 'Release version without the v prefix',
        required: true,
        type: 'string',
      },
      tag: {
        description: 'npm dist-tag',
        required: true,
        type: 'choice',
        options: [...RELEASE_DIST_TAGS],
      },
      release_sha: {
        description: 'Immutable release commit SHA',
        required: true,
        type: 'string',
      },
      core_version: {
        description: 'Exact published Zeus Core version',
        required: true,
        type: 'string',
      },
      core_commit: {
        description: 'Immutable paired Zeus Core commit SHA',
        required: true,
        type: 'string',
      },
      pairing_mode: {
        description: 'How the pair was established (must be `online`)',
        required: true,
        type: 'string',
      },
    },
    'publish.on.workflow_dispatch.inputs',
    errors,
  )
  expectEqual(
    getObject(secrets, 'NPM_PUBLISH_TOKEN', 'publish.on.workflow_call.secrets'),
    { required: true },
    'publish.on.workflow_call.secrets.NPM_PUBLISH_TOKEN',
    errors,
  )
  expectEqual(
    getObject(workflow, 'concurrency', 'publish'),
    {
      group: `publish-${githubExpression('github.repository')}`,
      'cancel-in-progress': false,
    },
    'publish.concurrency',
    errors,
  )
  expectEqual(
    getObject(publish, 'permissions', 'publish.jobs.publish'),
    { contents: 'read', 'id-token': 'write' },
    'publish.jobs.publish.permissions',
    errors,
  )
  expectEqual(
    getActionRefs(publish, 'publish.jobs.publish'),
    // Four evidence artifacts use the same pinned action: the pairing record,
    // the publish preflight, the latest-tag baseline, and the registry
    // verification report. The last two are what make a failure re-checkable
    // after the runner is gone.
    [
      ...RELEASE_ACTION_REFS,
      UPLOAD_ARTIFACT_ACTION_REF,
      UPLOAD_ARTIFACT_ACTION_REF,
      UPLOAD_ARTIFACT_ACTION_REF,
      UPLOAD_ARTIFACT_ACTION_REF,
    ],
    'publish.jobs.publish action refs',
    errors,
  )
  expectEqual(
    publish.environment,
    'Release',
    'publish.jobs.publish.environment',
    errors,
  )
  expectEqual(
    String(verifyContext.run).trim(),
    [
      releaseChannelScript(),
      'test "$GITHUB_REF" = "refs/tags/v$VERSION"',
      'test "$GITHUB_SHA" = "$RELEASE_SHA"',
      'if ! [[ "$CORE_COMMIT" =~ ^[0-9a-f]{40}$ ]]; then',
      '  echo "::error::core_commit must be a full 40-character SHA"',
      '  exit 1',
      'fi',
      ...PAIRING_MODE_GUARD,
    ].join('\n'),
    'publish.jobs.publish.steps.Verify dispatch context.run',
    errors,
  )
  expectEqual(
    getObject(
      verifyContext,
      'env',
      'publish.jobs.publish.steps.Verify dispatch context',
    ),
    {
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
      RELEASE_SHA: githubExpression('inputs.release_sha'),
      CORE_COMMIT: githubExpression('inputs.core_commit'),
      PAIRING_MODE: githubExpression('inputs.pairing_mode'),
    },
    'publish.jobs.publish.steps.Verify dispatch context.env',
    errors,
  )
  expectEqual(
    getObject(checkout, 'with', 'publish.jobs.publish.checkout'),
    {
      'fetch-depth': 0,
      ref: githubExpression('inputs.release_sha'),
      'persist-credentials': false,
    },
    'publish.jobs.publish.checkout.with',
    errors,
  )
  expectEqual(
    String(verifyTag.run).trim(),
    [
      'test "$(git rev-parse HEAD)" = "$RELEASE_SHA"',
      `test "$(git rev-parse "refs/tags/v${shellVariable('VERSION')}^{commit}")" = "$RELEASE_SHA"`,
      'git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main"',
      'git merge-base --is-ancestor -- "$RELEASE_SHA" refs/remotes/origin/main',
    ].join('\n'),
    'publish.jobs.publish.steps.Verify release tag.run',
    errors,
  )
  expectEqual(
    getObject(
      verifyTag,
      'env',
      'publish.jobs.publish.steps.Verify release tag',
    ),
    {
      VERSION: githubExpression('inputs.version'),
      RELEASE_SHA: githubExpression('inputs.release_sha'),
    },
    'publish.jobs.publish.steps.Verify release tag.env',
    errors,
  )
  expectEqual(
    installSteps.length,
    1,
    'publish.jobs.publish frozen install step count',
    errors,
  )
  expectEqual(
    checkoutIndex < verifyTagIndex,
    true,
    'publish.jobs.publish checkout precedes release tag verification',
    errors,
  )
  expectEqual(
    verifyTagIndex < installIndex,
    true,
    'publish.jobs.publish release tag verification precedes install',
    errors,
  )
  expectEqual(
    runCommands,
    [
      [
        releaseChannelScript(),
        'test "$GITHUB_REF" = "refs/tags/v$VERSION"',
        'test "$GITHUB_SHA" = "$RELEASE_SHA"',
        'if ! [[ "$CORE_COMMIT" =~ ^[0-9a-f]{40}$ ]]; then',
        '  echo "::error::core_commit must be a full 40-character SHA"',
        '  exit 1',
        'fi',
        ...PAIRING_MODE_GUARD,
      ].join('\n'),
      [
        'test "$(git rev-parse HEAD)" = "$RELEASE_SHA"',
        `test "$(git rev-parse "refs/tags/v${shellVariable('VERSION')}^{commit}")" = "$RELEASE_SHA"`,
        'git fetch --no-tags origin "+refs/heads/main:refs/remotes/origin/main"',
        'git merge-base --is-ancestor -- "$RELEASE_SHA" refs/remotes/origin/main',
      ].join('\n'),
      'pnpm install --frozen-lockfile',
      'pnpm build',
      'pnpm check:build-output',
      'pnpm release:verify:pack',
      'node scripts/privacy/scan-release-artifacts.mjs',
      pairingCommand(),
      revalidateReleaseTagScript('$VERSION'),
      publishPreflightCommand(),
      'pnpm release:capture:latest --output "$LATEST_BASELINE"',
      [
        'pnpm exec tsx scripts/checks/release/check-release-channel.ts --version "$VERSION" --tag "$TAG" --context publish',
        'pnpm run ci-publish --version "$VERSION" --tag "$TAG"',
      ].join('\n'),
      verifiedPublishedCommand(),
    ],
    'publish.jobs.publish run command order',
    errors,
  )
  expectEqual(
    captureLatestBaseline.id,
    undefined,
    'publish.jobs.publish.steps.Capture latest dist-tag baseline.id',
    errors,
  )
  expectEqual(
    String(captureLatestBaseline.run).trim(),
    'pnpm release:capture:latest --output "$LATEST_BASELINE"',
    'publish.jobs.publish.steps.Capture latest dist-tag baseline.run',
    errors,
  )
  expectEqual(
    getObject(
      captureLatestBaseline,
      'env',
      'publish.jobs.publish.steps.Capture latest dist-tag baseline',
    ),
    {
      LATEST_BASELINE: `${githubExpression(
        'runner.temp',
      )}/published-latest-baseline.json`,
    },
    'publish.jobs.publish.steps.Capture latest dist-tag baseline.env',
    errors,
  )
  expectEqual(
    String(revalidateTag.run).trim(),
    revalidateReleaseTagScript('$VERSION'),
    'publish.jobs.publish.steps.Revalidate release tag.run',
    errors,
  )
  expectEqual(
    getObject(
      revalidateTag,
      'env',
      'publish.jobs.publish.steps.Revalidate release tag',
    ),
    {
      VERSION: githubExpression('inputs.version'),
      RELEASE_SHA: githubExpression('inputs.release_sha'),
      GH_TOKEN: githubExpression('github.token'),
    },
    'publish.jobs.publish.steps.Revalidate release tag.env',
    errors,
  )
  expectEqual(
    getStepOrder(publish, 'publish.jobs.publish'),
    [
      'Verify dispatch context',
      CHECKOUT_ACTION_REF,
      'Verify release tag',
      PNPM_SETUP_ACTION_REF,
      SETUP_NODE_ACTION_REF,
      'pnpm install --frozen-lockfile',
      'Build packages',
      'Verify build outputs',
      'Verify release tarballs',
      'Scan release tarballs for private content',
      'Verify immutable Core/UI pairing',
      'Preserve pairing evidence',
      'Revalidate release tag',
      'Verify registry reachability and the recovery set',
      'Preserve publish preflight evidence',
      'Capture latest dist-tag baseline',
      // The baseline must be durable before publishing: if the workflow fails
      // at verification, a later read-only re-check has to reuse the original
      // pre-release state instead of regenerating one from the result.
      'Preserve latest dist-tag baseline',
      'Publish package',
      'Verify published packages',
      'Preserve registry verification evidence',
    ],
    'publish.jobs.publish step order',
    errors,
  )
  expectFailClosedRunSteps(publish, 'publish.jobs.publish', errors)
  expectEqual(
    String(publishStep.run).trim(),
    [
      'pnpm exec tsx scripts/checks/release/check-release-channel.ts --version "$VERSION" --tag "$TAG" --context publish',
      'pnpm run ci-publish --version "$VERSION" --tag "$TAG"',
    ].join('\n'),
    'publish.jobs.publish.steps.Publish package.run',
    errors,
  )
  expectEqual(
    getObject(publishStep, 'env', 'publish.jobs.publish.steps.Publish package'),
    {
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
      NODE_AUTH_TOKEN: githubExpression('secrets.NPM_PUBLISH_TOKEN'),
    },
    'publish.jobs.publish.steps.Publish package.env',
    errors,
  )

  const verifyPairing = getNamedStep(
    publish,
    'Verify immutable Core/UI pairing',
    'publish.jobs.publish',
  )
  expectEqual(
    String(verifyPairing.run).trim(),
    pairingCommand(),
    'publish.jobs.publish.steps.Verify immutable Core/UI pairing.run',
    errors,
  )
  expectEqual(
    getObject(
      verifyPairing,
      'env',
      'publish.jobs.publish.steps.Verify immutable Core/UI pairing',
    ),
    /*
     * A caller-supplied Core SHA is compared to the independently verified
     * Core tag. It never substitutes for resolving the tag itself.
     */
    {
      VERSION: githubExpression('inputs.version'),
      CORE_VERSION: githubExpression('inputs.core_version'),
      CORE_COMMIT: githubExpression('inputs.core_commit'),
      RELEASE_SHA: githubExpression('inputs.release_sha'),
      PAIRING_REPORT: `${githubExpression('runner.temp')}/release-pairing.json`,
      GH_TOKEN: githubExpression('github.token'),
    },
    'publish.jobs.publish.steps.Verify immutable Core/UI pairing.env',
    errors,
  )
  // Packing must be verified before the publish gate, and the gate must run
  // before the only step that can write to the npm registry.
  const pairingIndex = publishSteps.indexOf(verifyPairing)
  expectEqual(
    installIndex < pairingIndex &&
      pairingIndex < publishSteps.indexOf(publishStep),
    true,
    'publish.jobs.publish pairing gate position',
    errors,
  )
  expectEqual(
    String(verifyPublished.run).trim(),
    verifiedPublishedCommand(),
    'publish.jobs.publish.steps.Verify published packages.run',
    errors,
  )
  expectEqual(
    getObject(
      verifyPublished,
      'env',
      'publish.jobs.publish.steps.Verify published packages',
    ),
    {
      LATEST_BASELINE: `${githubExpression(
        'runner.temp',
      )}/published-latest-baseline.json`,
      VERIFICATION_REPORT: `${githubExpression(
        'runner.temp',
      )}/registry-verification.json`,
      RELEASE_SHA: githubExpression('inputs.release_sha'),
      VERSION: githubExpression('inputs.version'),
      TAG: githubExpression('inputs.tag'),
      // The window is part of the contract: a shorter one is what failed
      // beta.35, so the workflow must ask for the full ten minutes.
      ZEUS_REGISTRY_VERIFICATION_WINDOW_SECONDS: '600',
    },
    'publish.jobs.publish.steps.Verify published packages.env',
    errors,
  )
  expectNotContains(source, 'npm@latest', 'publish.yml', errors)
  expectNotContains(source, 'npm i -g', 'publish.yml', errors)
  expectNotContains(source, 'default@', 'publish.yml', errors)
  expectNotContains(source, '--tag latest', 'publish.yml', errors)
  expectNotContains(source, '--expected-latest', 'publish.yml', errors)
}

/**
 * `verify-published-release.yml` re-checks a release after npm has propagated
 * it. The whole reason it exists is that re-running the publish workflow to
 * make a verification check green is unacceptable: it re-enters the publish
 * path to answer a read-only question.
 *
 * So the contract is mostly prohibitions, and they are checked against parsed
 * step bodies rather than the file text — a comment saying "no npm publish"
 * must not trip a check that guards against `npm publish`.
 */
function checkVerifyPublishedWorkflow(root: string, errors: string[]): void {
  const { source, workflow } = readWorkflow(
    root,
    'verify-published-release.yml',
  )
  const triggers = getObject(workflow, 'on', 'verify.on')
  const dispatch = getObject(
    triggers,
    'workflow_dispatch',
    'verify.on.workflow_dispatch',
  )
  const inputs = getObject(
    dispatch,
    'inputs',
    'verify.on.workflow_dispatch.inputs',
  )

  for (const input of [
    'version',
    'tag',
    'release_sha',
    'publish_run_id',
    'baseline_artifact',
  ]) {
    const value = getObject(inputs, input, 'verify.on.workflow_dispatch.inputs')
    expectEqual(
      value.required,
      true,
      `verify input "${input}" required`,
      errors,
    )
  }

  const permissions = getObject(workflow, 'permissions', 'verify.permissions')
  expectEqual(
    permissions.contents,
    'read',
    'verify.permissions.contents',
    errors,
  )

  const jobs = getObject(workflow, 'jobs', 'verify.jobs')
  const verify = getObject(jobs, 'verify', 'verify.jobs.verify')
  const jobPermissions = getObject(
    verify,
    'permissions',
    'verify.jobs.verify.permissions',
  )
  expectEqual(
    jobPermissions.contents,
    'read',
    'verify.jobs.verify.permissions.contents',
    errors,
  )

  /*
   * The commands that would make this a publish path. Checked per step body,
   * with shell comments stripped, so documentation cannot trip it and a real
   * command cannot hide behind formatting.
   */
  const FORBIDDEN =
    /\b(?:npm|pnpm)\s+(?:publish|dist-tag|unpublish)\b|\bnpm\s+(?:deprecate|owner|access)\b/

  for (const step of getSteps(verify, 'verify.jobs.verify')) {
    const run = typeof step.run === 'string' ? step.run : ''
    const commands = run
      .split('\n')
      .map(line => line.replace(/(^|\s)#.*$/, ''))
      .join('\n')

    if (FORBIDDEN.test(commands)) {
      errors.push(
        `verify.jobs.verify step "${String(step.name ?? 'unnamed')}" must not publish, retag or unpublish`,
      )
    }

    const env =
      step.env && typeof step.env === 'object' && !Array.isArray(step.env)
        ? (step.env as WorkflowObject)
        : {}
    for (const secret of [
      'NPM_PUBLISH_TOKEN',
      'NODE_AUTH_TOKEN',
      'NPM_TOKEN',
    ]) {
      if (JSON.stringify(env).includes(`secrets.${secret}`)) {
        errors.push(
          `verify.jobs.verify step "${String(step.name ?? 'unnamed')}" must not read secrets.${secret}`,
        )
      }
    }
  }

  /*
   * The baseline has to come from the original publish run. Regenerating it
   * here would compare the release against the post-release registry, which
   * passes no matter what was published.
   */
  const restore = getNamedStep(
    verify,
    'Restore the original latest dist-tag baseline',
    'verify.jobs.verify',
  )
  const restoreRun = String(restore.run ?? '')
  if (!restoreRun.includes('gh run download')) {
    errors.push(
      'verify.jobs.verify must restore the baseline with `gh run download` from the original publish run',
    )
  }
  if (restoreRun.includes('release:capture:latest')) {
    errors.push(
      'verify.jobs.verify must not regenerate the baseline; it must reuse the original publish artifact',
    )
  }

  // Evidence survives a failed verdict; otherwise a red run proves nothing.
  const upload = getActionStep(
    verify,
    UPLOAD_ARTIFACT_ACTION_REF,
    'verify.jobs.verify',
  )
  if (upload.if !== 'always()') {
    errors.push(
      'verify.jobs.verify evidence upload must run with if: always() so a failure still leaves a report',
    )
  }

  // The tag this run verifies must be the tag it checks out.
  expectNotContains(source, 'ref: main', 'verify-published-release.yml', errors)
}

export function checkReleaseWorkflowContract(root = process.cwd()): string[] {
  const errors: string[] = []

  expectPathAbsent(root, '.github/workflows/npm-dist-tag.yml', errors)
  expectPathAbsent(root, 'scripts/commands/remove-npm-dist-tag.ts', errors)

  try {
    checkReleaseWorkflow(root, errors)
    checkPublishWorkflow(root, errors)
    checkVerifyPublishedWorkflow(root, errors)
  } catch (error) {
    errors.push(
      `Release workflow contract could not be read: ${(error as Error).message}`,
    )
  }

  return errors
}
