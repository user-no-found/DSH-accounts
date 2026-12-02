import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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
    delete process.env.DSH_HOME
    if (previousProfile === undefined) delete process.env.DSH_PROFILE; else process.env.DSH_PROFILE = previousProfile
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


test('saving deploys installed optional payloads as independent repositories', async t => {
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
  const again = await deployOptional(source, packages)
  assert.deepEqual(again.skipped, ['demo'])
})
