import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const RANGE = '>=0.2.2-rc.5 <0.2.3-0 || >=0.3.0-rc.2 <0.3.1-0 || >=0.4.0-rc.1 <0.4.1-0'
const ACCEPTED = ['0.2.2-rc.5', '0.2.2', '0.3.0-rc.2', '0.3.0-rc.5', '0.3.0', '0.4.0-rc.1', '0.4.0-rc.2', '0.4.0']
const REJECTED = ['0.2.2-rc.4', '0.2.2-rc.1', '0.2.3-alpha.1', '0.2.3-alpha.4', '0.3.0-rc.1', '0.3.1', '0.3.1-alpha.1', '0.3.1-rc.1', '0.4.0-alpha.3', '0.4.1-alpha.1', '0.4.1', '0.2.1-rc.5']
// DSH checks engines.dsh with includePrerelease (app-boot plugin-compatibility.ts), so this test does too.
const OPTIONS = { includePrerelease: true }

describe('DSH peers span 0.2.2, 0.3.0 and 0.4.0', () => {
  it('accepts 0.2.2-rc.5+, 0.3.0-rc.2+ and 0.4.0-rc.1+ and rejects everything between and around', async () => {
    const manifest = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as {
      engines: Record<string, string>
      peerDependencies: Record<string, string>
    }
    assert.equal(manifest.engines.dsh, RANGE)
    const peers = Object.entries(manifest.peerDependencies).filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
    assert.ok(peers.length > 0)
    for (const [name, range] of peers) {
      assert.equal(range, RANGE, name)
      for (const v of ACCEPTED) assert.equal(semver.satisfies(v, range, OPTIONS), true, `${name} must accept ${v}`)
      for (const v of REJECTED) assert.equal(semver.satisfies(v, range, OPTIONS), false, `${name} must reject ${v}`)
    }
  })
})
