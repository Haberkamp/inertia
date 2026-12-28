#!/usr/bin/env node
// Publishes this fork's @inertiajs/core and @inertiajs/react as @larasell-dev/inertia-core and
// @larasell-dev/inertia-react. The names change only while publishing, so the packages keep
// upstream's package.json and rebase onto new Inertia releases without conflicts.
//
//   node larasell/publish.mjs 3.12.0-larasell.1            # build and publish
//   node larasell/publish.mjs 3.12.0-larasell.1 --dry-run  # extra flags go to pnpm publish
//
// React imports '@inertiajs/core' as upstream does, so it depends on core under that name through
// an npm alias. Apps install both the same way, and their imports don't change:
//
//   "@inertiajs/core": "npm:@larasell-dev/inertia-core@3.12.0-larasell.1",
//   "@inertiajs/react": "npm:@larasell-dev/inertia-react@3.12.0-larasell.1"
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const [version, ...flags] = process.argv.slice(2)
const upstream = JSON.parse(readFileSync('packages/core/package.json', 'utf8')).version

if (!version || !version.startsWith(`${upstream}-larasell.`)) {
  console.error(`Pass the version to publish: ${upstream}-larasell.<n>, after the Inertia version this is based on.`)
  process.exit(1)
}

// owner/name on GitHub: the Actions run's, or the origin remote's when publishing by hand
const repository =
  process.env.GITHUB_REPOSITORY ??
  execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' })
    .trim()
    .replace(/^.*github\.com[:/]/, '')
    .replace(/\.git$/, '')
const packages = {
  core: '@larasell-dev/inertia-core',
  react: '@larasell-dev/inertia-react',
}

const run = (command, args, cwd = '.') => execFileSync(command, args, { cwd, stdio: 'inherit' })
const originals = new Map()

// Built before renaming, while pnpm still sees react depend on the workspace's core and builds it first
run('pnpm', ['-r', '--filter', './packages/core', '--filter', './packages/react', 'build'])

try {
  for (const [dir, name] of Object.entries(packages)) {
    const path = `packages/${dir}/package.json`
    const original = readFileSync(path, 'utf8')
    const manifest = JSON.parse(original)
    originals.set(path, original)

    manifest.name = name
    manifest.version = version
    manifest.description = `${manifest.description ?? ''} Larasell's fork, with a testing kit for running Inertia without a server.`.trim()
    // npm's provenance check needs the repository the package was built from
    manifest.repository = { type: 'git', url: `git+https://github.com/${repository}.git`, directory: `packages/${dir}` }

    if (manifest.dependencies?.['@inertiajs/core']) {
      manifest.dependencies['@inertiajs/core'] = `npm:${packages.core}@${version}`
    }

    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
  }

  // Core first, as react depends on it. A prerelease version needs its npm tag spelled out.
  for (const dir of Object.keys(packages)) {
    run('pnpm', ['publish', '--no-git-checks', '--access', 'public', '--tag', 'latest', ...flags], `packages/${dir}`)
  }
} finally {
  for (const [path, original] of originals) {
    writeFileSync(path, original)
  }
}
