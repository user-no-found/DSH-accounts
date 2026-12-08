import assert from 'node:assert/strict'
import test from 'node:test'
import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deployOptional, dshSourceApi } from '../lib/host/dsh-source.js'

test('shared DSH source is validated and persisted for other plugins', async t => {
  const home = await mkdtemp(join(tmpdir(), 'accounts-dsh-source-')), source = join(home, 'FnDSH')
  await mkdir(join(source, 'optional'), { recursive: true })
  await writeFile(join(source, 'build.sh'), '#!/bin/sh\n')
  const previousProfile = process.env.DSH_PROFILE
  process.env.DSH_PROFILE = 'web'
  process.env.DSH_HOME = home
  t.after(() => { delete process.env.DSH_HOME; if (previousProfile === undefined) delete process.env.DSH_PROFILE; else process.env.DSH_PROFILE = previousProfile; return rm(home, { recursive: true, force: true }) })
  const request = new Request('http://localhost/api/fndsh-accounts/dsh-source', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', source }),
  })
  const saved = await dshSourceApi(request)
  assert.equal(saved.status, 200)
  const savedView = await saved.json()
  assert.equal(savedView.valid, true)
  assert.equal(savedView.supported, true)
  assert.deepEqual(JSON.parse(await readFile(join(home, 'host-source.json'), 'utf8')), { source })
  const read = await (await dshSourceApi(new Request('http://localhost/api/fndsh-accounts/dsh-source'))).json()
  assert.equal(read.source, source)
})

test('invalid source is rejected', async () => {
  const previousProfile = process.env.DSH_PROFILE
  process.env.DSH_PROFILE = 'web'
  process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'accounts-dsh-invalid-'))
  try {
    const response = await dshSourceApi(new Request('http://localhost/api/fndsh-accounts/dsh-source', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', source: '/not/a/dsh/source' }),
    }))
    assert.equal(response.status, 400)
    assert.equal((await response.json()).valid, false)
  } finally {
    const home = process.env.DSH_HOME
    delete process.env.DSH_HOME
    if (previousProfile === undefined) delete process.env.DSH_PROFILE; else process.env.DSH_PROFILE = previousProfile
    await rm(home, { recursive: true, force: true })
  }
})

test('source sync is unavailable for the Desktop profile', async () => {
  const previousProfile = process.env.DSH_PROFILE, home = await mkdtemp(join(tmpdir(), 'accounts-dsh-desktop-'))
  process.env.DSH_PROFILE = 'desktop'
  process.env.DSH_HOME = home
  try {
    const view = await (await dshSourceApi(new Request('http://localhost/api/fndsh-accounts/dsh-source'))).json()
    assert.equal(view.supported, false)
    const response = await dshSourceApi(new Request('http://localhost/api/fndsh-accounts/dsh-source', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'clear' }),
    }))
    assert.equal(response.status, 400)
  } finally {
    delete process.env.DSH_HOME
    if (previousProfile === undefined) delete process.env.DSH_PROFILE; else process.env.DSH_PROFILE = previousProfile
    await rm(home, { recursive: true, force: true })
  }
})


test('saving creates missing optional payloads without implicit Git repositories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'accounts-optional-')), source = join(root, 'FnDSH'), packages = join(root, 'packages')
  await mkdir(join(source, 'optional'), { recursive: true }); await writeFile(join(source, 'build.sh'), '#!/bin/sh\n')
  await mkdir(join(packages, 'dsh-fixture', 'host', 'demo'), { recursive: true })
  await writeFile(join(packages, 'dsh-fixture', 'host', 'demo', 'fpk-option.json'), JSON.stringify({ id: 'demo', project: 'FnDSH' }))
  await writeFile(join(packages, 'dsh-fixture', 'host', 'demo', 'README.md'), 'demo\n')
  process.env.DSH_HOME = root
  t.after(() => { delete process.env.DSH_HOME; return rm(root, { recursive: true, force: true }) })
  const result = await deployOptional(source, packages)
  assert.deepEqual(result.deployed, ['demo'])
  assert.equal(await readFile(join(source, 'optional', 'FnDSHOptional-demo', 'README.md'), 'utf8'), 'demo\n')
  await assert.rejects(() => lstat(join(source, 'optional', 'FnDSHOptional-demo', '.git')), { code: 'ENOENT' })
  const again = await deployOptional(source, packages)
  assert.deepEqual(again.skipped, ['demo'])
})

async function optionalFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'accounts-optional-safety-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'FnDSH'), packages = join(root, 'packages')
  const payload = join(packages, 'dsh-fixture', 'host', 'demo')
  const target = join(source, 'optional', 'FnDSHOptional-demo')
  await mkdir(join(source, 'optional'), { recursive: true })
  await mkdir(payload, { recursive: true })
  await writeFile(join(payload, 'fpk-option.json'), JSON.stringify({ id: 'demo', project: 'FnDSH' }))
  await writeFile(join(payload, 'README.md'), 'original\n')
  return { root, source, packages, payload, target }
}

test('conflicting optional files preserve user edits, extra files, Git metadata and ownership record', async t => {
  const { source, packages, target } = await optionalFixture(t)
  assert.deepEqual((await deployOptional(source, packages)).deployed, ['demo'])
  const marker = join(source, 'optional', '.FnDSHOptional-demo.installed.json')
  const recorded = await readFile(marker, 'utf8')
  await mkdir(join(target, '.git'))
  await writeFile(join(target, '.git', 'HEAD'), 'original history\n')
  await writeFile(join(target, 'README.md'), 'local edit\n')
  await writeFile(join(target, 'notes.txt'), 'user-only\n')
  const result = await deployOptional(source, packages)
  assert.deepEqual(result.deployed, [])
  assert.match(result.errors[0], /目标已存在.*手动/)
  assert.equal(await readFile(join(target, 'README.md'), 'utf8'), 'local edit\n')
  assert.equal(await readFile(join(target, '.git', 'HEAD'), 'utf8'), 'original history\n')
  assert.equal(await readFile(join(target, 'notes.txt'), 'utf8'), 'user-only\n')
  assert.equal(await readFile(marker, 'utf8'), recorded)
})

test('payload upgrades report a conflict instead of replacing an existing installation', async t => {
  const { source, packages, payload, target } = await optionalFixture(t)
  await deployOptional(source, packages)
  await writeFile(join(payload, 'README.md'), 'updated payload\n')
  assert.equal((await deployOptional(source, packages)).errors.length, 1)
  assert.equal(await readFile(join(target, 'README.md'), 'utf8'), 'original\n')
})

test('equivalent installations preserve extra user files and skip all writes', async t => {
  const { source, packages, target } = await optionalFixture(t)
  await deployOptional(source, packages)
  await mkdir(join(target, '.git'))
  await writeFile(join(target, '.git', 'HEAD'), 'user history\n')
  await writeFile(join(target, 'notes.txt'), 'extra\n')
  assert.deepEqual((await deployOptional(source, packages)).skipped, ['demo'])
  assert.equal(await readFile(join(target, '.git', 'HEAD'), 'utf8'), 'user history\n')
  assert.equal(await readFile(join(target, 'notes.txt'), 'utf8'), 'extra\n')
})

test('symlinked optional targets are refused without touching their destination', async t => {
  const { root, source, packages, target } = await optionalFixture(t)
  const external = join(root, 'unrelated')
  await mkdir(external); await writeFile(join(external, 'README.md'), 'private\n')
  await symlink(external, target)
  assert.equal((await deployOptional(source, packages)).errors.length, 1)
  assert.equal(await readFile(join(external, 'README.md'), 'utf8'), 'private\n')
  assert.equal((await lstat(target)).isSymbolicLink(), true)
})

test('payload links are rejected before creating a target', async t => {
  const { root, source, packages, payload, target } = await optionalFixture(t)
  await writeFile(join(root, 'unrelated'), 'secret\n')
  await symlink(join(root, 'unrelated'), join(payload, 'linked.txt'))
  assert.match((await deployOptional(source, packages)).errors[0], /链接/)
  await assert.rejects(() => lstat(target), { code: 'ENOENT' })
})

test('the Host reports deployment conflicts as HTTP 409 while preserving the saved source path', async t => {
  const { root, source, packages, target } = await optionalFixture(t)
  await writeFile(join(source, 'build.sh'), '#!/bin/sh\n')
  await deployOptional(source, packages)
  await writeFile(join(target, 'README.md'), 'user changes\n')
  const installed = join(root, 'profiles', process.env.DSH_PROFILE ?? 'web', 'node_modules', '@fndsh')
  await mkdir(installed, { recursive: true })
  await symlink(join(packages, 'dsh-fixture'), join(installed, 'dsh-fixture'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = root
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous })
  const result = await dshSourceApi(new Request('http://localhost/api/fndsh-accounts/dsh-source', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'save', source }),
  }))
  assert.equal(result.status, 409)
  assert.match((await result.json()).message, /手动/)
  assert.equal(JSON.parse(await readFile(join(root, 'host-source.json'), 'utf8')).source, source)
  assert.equal(await readFile(join(target, 'README.md'), 'utf8'), 'user changes\n')
})

test('concurrent deployment never overwrites another operation', async t => {
  const { source, packages, target } = await optionalFixture(t)
  const results = await Promise.all([deployOptional(source, packages), deployOptional(source, packages)])
  assert.equal(results.flatMap(result => result.deployed).length, 1)
  assert.equal(await readFile(join(target, 'README.md'), 'utf8'), 'original\n')
})
