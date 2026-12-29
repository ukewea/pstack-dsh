import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import {
  LlmAdapter,
  ReasoningEffortId,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as forkInProcess from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as spawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as sessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SqliteSessionQuery from '@deepseek-ai/dsh-session-query-sqlite'
import type {} from '@deepseek-ai/dsh-working-directory'
import { registerRolePresets } from '../src/index.ts'
import { defaultSkillsRoot } from '../src/skills-provider.ts'
import { spawnTool } from '../src/tools.ts'
import { mountCodingHostServices } from './coding-host.ts'
import {
  mountAgentLoopTestDependencies,
  mountAgentLoopTestHarness,
} from './support/agent-loop-testkit/lib/index.js'

// The same contract as before, now on the real DSH runtime: real SubagentRuntime, real
// spawn-in-process provider, real child agents and sessions. Only the model is fake, so
// what a child got is read from the first model request it made and from its session.

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private gate: Promise<void> = Promise.resolve()
  private releaseGate = () => {}

  private readonly efforts: string[]

  constructor(efforts: string[]) {
    super()
    this.efforts = efforts
  }

  hold(): void {
    this.gate = new Promise(resolve => { this.releaseGate = resolve })
  }

  release(): void {
    this.releaseGate()
    this.gate = Promise.resolve()
  }

  providerInfo(provider: string) {
    return { id: provider, name: provider }
  }

  async listModels(provider: string) {
    return [
      { provider, id: 'parent-model', name: 'Parent model' },
      { provider, id: 'deepseek-chat', name: 'DeepSeek Chat' },
    ]
  }

  async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return {
      provider,
      id: model,
      name: model,
      inputModalities: ['text'],
      reasoning: { efforts: this.efforts.map(id => ({ id: ReasoningEffortId(id), name: id })) },
    }
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(options.signal?.reason ?? new Error('aborted'))
      if (options.signal?.aborted === true) { abort(); return }
      const finish = () => {
        options.signal?.removeEventListener('abort', abort)
        resolve()
      }
      options.signal?.addEventListener('abort', abort, { once: true })
      this.gate.then(finish, reject)
    })
    const text = 'child-done'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface OpenOptions {
  efforts?: string[]
  maxDepth?: number
  roles?: Record<string, unknown>
  spawnProvider?: string
}

async function waitFor(label: string, ready: () => boolean): Promise<void> {
  const started = Date.now()
  while (!ready()) {
    if (Date.now() - started > 5000) throw new Error(`timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

async function openRuntime(options: OpenOptions = {}) {
  const home = await mkdtemp(join(tmpdir(), 'pstack-contract-'))
  const parentDir = join(home, 'parent')
  await mkdir(parentDir)
  if (options.roles !== undefined) {
    await writeFile(join(home, 'pstack-dsh.json'), JSON.stringify({ version: 1, roles: options.roles }))
  }
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await mountCodingHostServices(ctx)
  const adapter = new RecordingAdapter(options.efforts ?? ['low', 'high'])
  ctx.llm.registerAdapter(['deepseek-official'], adapter)
  const harness = await mountAgentLoopTestHarness(ctx)
  // Background children are continuable, and the runtime keeps them only with session persistence.
  const sessions = join(home, 'sessions')
  await mkdir(sessions)
  await ctx.plugin(sessionPersistenceJsonl, { root: sessions, compression: 'none' })
  await ctx.plugin(SqliteSessionQuery, { path: join(home, 'query.sqlite'), openAt: 'never' })
  await ctx.plugin(Loader)
  await ctx.plugin(AgentPresetRegistry, { default: 'pstack-poteto' })
  registerRolePresets(ctx)
  await ctx.plugin(SubagentRuntime, { maxDepth: options.maxDepth ?? 2, maxActiveSubagents: 8 })
  const runtime = ctx.subagents
  if (typeof runtime.startActivation !== 'function') {
    throw new Error('Installed @deepseek-ai/dsh-subagent has no startActivation. Install a DSH 0.2.2-rc.5+, 0.3.0-rc.2+ or 0.4.0-rc.1+ tree. This test does not skip.')
  }
  await ctx.plugin(spawnInProcess, { providerName: 'spawn' })
  await ctx.plugin(forkInProcess, { providerName: 'fork' })
  const parent = await harness.create(SessionId(`parent-${home.slice(-6)}`), {
    provider: 'deepseek-official',
    model: 'parent-model',
    reasoningEffort: ReasoningEffortId('low'),
  }, { cwd: parentDir })
  // A settled background child reaches its parent as one user message whose source says so.
  const parentNotices: { kind?: string; sender?: string }[] = []
  ctx.on('session/event', (session, event) => {
    if (session.id !== parent.id || event.type !== 'user/message') return
    const source = (event.data as { source?: { kind?: string; senderSessionId?: string } }).source
    if (source?.kind !== 'subagent-settled') return
    parentNotices.push({ kind: source.kind, sender: source.senderSessionId })
  })
  const tool = spawnTool({
    subagents: runtime,
    llm: ctx.llm,
    dshHome: home,
    env: { DSH_HOME: home, DEEPSEEK_API_KEY: 'test-key' },
    ...options.spawnProvider === undefined ? {} : { spawnProvider: options.spawnProvider },
  })
  const children = () => ctx.agents.list().filter(agent => agent.id !== parent.id)
  const childRequests = () => adapter.requests.filter(request => String(request.sessionId) !== parent.id)
  const close = async () => {
    adapter.release()
    await ctx.fiber.dispose()
  }
  return { ctx, home, adapter, runtime, parent, tool, parentNotices, children, childRequests, close }
}

function routeOf(request: GenerateOptions | undefined) {
  return {
    provider: request?.provider,
    model: request?.model,
    effort: request?.reasoningEffort === undefined ? undefined : String(request.reasoningEffort),
  }
}

function textOf(request: GenerateOptions | undefined): string {
  return JSON.stringify(request?.messages ?? [])
}

function signal() {
  return new AbortController().signal
}

function settledValue(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && key in value ? (value as Record<string, unknown>)[key] : undefined
}

const FEATURE_HIGH = { feature: { inherit: false, routes: [{ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'high' }] } }

describe('pstack spawn on the real DSH subagent runtime', () => {
  it('returns the runtime child id and notifies that parent once', async () => {
    const live = await openRuntime({ roles: FEATURE_HIGH })
    try {
      live.adapter.hold()
      const value = await live.tool.execute({
        description: 'build flag',
        prompt: 'add json',
        role: 'feature',
        run_in_background: true,
      }, { agent: live.parent, signal: signal() })
      assert.equal(settledValue(value, 'kind'), 'activation')
      const childId = String(settledValue(value, 'subagentId'))
      await waitFor('child request', () => live.childRequests().length === 1)
      const first = live.childRequests()[0]
      assert.equal(String(first?.sessionId), childId)
      assert.deepEqual(routeOf(first), { provider: 'deepseek-official', model: 'deepseek-chat', effort: 'high' })
      assert.match(textOf(first), /add json/)
      // poteto-agent reads poteto-mode from this absolute path and resolves leaf skills beside it.
      assert.ok(textOf(first).includes(join(defaultSkillsRoot(), 'poteto-mode', 'SKILL.md')))
      assert.equal(live.parentNotices.length, 0)
      live.adapter.release()
      await waitFor('child settled', () => live.children().length === 0 && live.parent.status === 'idle' && live.parentNotices.length > 0)
      await new Promise(resolve => setTimeout(resolve, 50))
      assert.deepEqual(live.parentNotices, [{ kind: 'subagent-settled', sender: childId }])
      assert.equal(live.adapter.requests.filter(request => String(request.sessionId) === live.parent.id).length, 1)
    } finally {
      await live.close()
    }
  })

  it('does not leak one role route into the next child', async () => {
    const live = await openRuntime({ roles: { ...FEATURE_HIGH, 'bug-fix': { inherit: true, routes: [] } } })
    try {
      await live.tool.execute({ description: 'one', prompt: 'first', role: 'feature', run_in_background: false }, { agent: live.parent, signal: signal() })
      await live.tool.execute({ description: 'two', prompt: 'second', role: 'bug-fix', run_in_background: false }, { agent: live.parent, signal: signal() })
      assert.deepEqual(live.childRequests().map(routeOf), [
        { provider: 'deepseek-official', model: 'deepseek-chat', effort: 'high' },
        { provider: 'deepseek-official', model: 'parent-model', effort: 'low' },
      ])
    } finally {
      await live.close()
    }
  })

  it('refuses a route that the live catalog cannot select', async () => {
    const live = await openRuntime({
      efforts: ['high'],
      roles: { feature: { inherit: false, routes: [{ provider: 'deepseek-official', model: 'deepseek-chat', reasoningEffort: 'max' }] } },
    })
    try {
      await assert.rejects(() => live.tool.execute({
        description: 'nope',
        prompt: 'go',
        role: 'feature',
      }, { agent: live.parent, signal: signal() }), /does not list reasoning effort/)
      assert.equal(live.children().length, 0)
      assert.equal(live.adapter.requests.length, 0)
    } finally {
      await live.close()
    }
  })

  it('refuses an explicit effort when the selectable route lists none', async () => {
    const live = await openRuntime({ efforts: [], roles: FEATURE_HIGH })
    try {
      await assert.rejects(() => live.tool.execute({
        description: 'nope',
        prompt: 'go',
        role: 'feature',
      }, { agent: live.parent, signal: signal() }), /does not list reasoning effort/)
      assert.equal(live.children().length, 0)
      assert.equal(live.adapter.requests.length, 0)
    } finally {
      await live.close()
    }
  })

  it('refuses comment-sicko when the provider cannot apply a preset', async () => {
    // fork-in-process shares the parent context, so it cannot apply an independent preset.
    const live = await openRuntime({ spawnProvider: 'fork' })
    try {
      await assert.rejects(() => live.tool.execute({
        description: 'kill comments',
        prompt: 'review',
        role: 'comment-sicko',
      }, { agent: live.parent, signal: signal() }), /requires agent preset/)
      assert.equal(live.children().length, 0)
      assert.equal(live.adapter.requests.length, 0)
    } finally {
      await live.close()
    }
  })

  it('starts comment-sicko on its own preset when the provider can apply one', async () => {
    const live = await openRuntime()
    try {
      live.adapter.hold()
      const pending = live.tool.execute({
        description: 'kill comments',
        prompt: 'review',
        role: 'comment-sicko',
        run_in_background: false,
      }, { agent: live.parent, signal: signal() })
      await waitFor('comment-sicko request', () => live.childRequests().length === 1)
      const child = live.children()[0]
      assert.equal(child?.session.header.agentPreset, 'pstack-comment-sicko')
      const first = live.childRequests()[0]
      assert.match(textOf(first), /I hate comments/)
      assert.doesNotMatch(textOf(first), /poteto-mode\/SKILL\.md/)
      live.adapter.release()
      await pending
    } finally {
      await live.close()
    }
  })

  it('rejects a child that would pass the runtime depth cap', async () => {
    const live = await openRuntime({ maxDepth: 1 })
    try {
      live.adapter.hold()
      const outer = live.tool.execute({
        description: 'depth one',
        prompt: 'go',
        role: 'feature',
        run_in_background: false,
      }, { agent: live.parent, signal: signal() })
      await waitFor('depth-one child', () => live.children().length === 1)
      const child = live.children()[0] as Agent
      assert.equal(child.session.header.delegationDepth, 1)
      await assert.rejects(() => live.tool.execute({
        description: 'too deep',
        prompt: 'go',
        role: 'feature',
      }, { agent: child, signal: signal() }), /exceeds maxDepth/)
      assert.equal(live.children().length, 1)
      live.adapter.release()
      await outer
    } finally {
      await live.close()
    }
  })

  it('gives parallel children the directories they were given', async () => {
    const live = await openRuntime()
    try {
      const first = join(live.home, 'tree-a')
      const second = join(live.home, 'tree-b')
      await mkdir(first)
      await mkdir(second)
      live.adapter.hold()
      const pending = Promise.all([
        live.tool.execute({ description: 'a', prompt: 'one', role: 'feature', cwd: first, run_in_background: false }, { agent: live.parent, signal: signal() }),
        live.tool.execute({ description: 'b', prompt: 'two', role: 'bug-fix', cwd: second, run_in_background: false }, { agent: live.parent, signal: signal() }),
      ])
      await waitFor('both children', () => live.childRequests().length === 2)
      assert.deepEqual(
        live.children().map(agent => live.ctx.workingDirectory.get(agent.session)).sort(),
        (await Promise.all([realpath(first), realpath(second)])).sort(),
      )
      live.adapter.release()
      await pending
    } finally {
      await live.close()
    }
  })

  it('waits in the tool when background is false and does not also notify the parent', async () => {
    const live = await openRuntime()
    try {
      live.adapter.hold()
      let done = false
      const pending = live.tool.execute({
        description: 'wait',
        prompt: 'now',
        role: 'feature',
        run_in_background: false,
      }, { agent: live.parent, signal: signal() }).finally(() => { done = true })
      await waitFor('child request', () => live.childRequests().length === 1)
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(done, false)
      live.adapter.release()
      const value = await pending
      assert.equal(settledValue(value, 'kind'), 'foreground')
      assert.equal(settledValue(value, 'stopReason'), 'completed')
      await new Promise(resolve => setTimeout(resolve, 50))
      assert.equal(live.parentNotices.length, 0)
      assert.equal(live.adapter.requests.filter(request => String(request.sessionId) === live.parent.id).length, 0)
    } finally {
      await live.close()
    }
  })

  it('does not start a child when the caller already aborted', async () => {
    const live = await openRuntime()
    try {
      const controller = new AbortController()
      controller.abort()
      await assert.rejects(() => live.tool.execute({
        description: 'stop',
        prompt: 'go',
        role: 'feature',
      }, { agent: live.parent, signal: controller.signal }))
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.equal(live.children().length, 0)
      assert.equal(live.adapter.requests.length, 0)
    } finally {
      await live.close()
    }
  })

  it('blocks write, edit, and bash through the comment-sicko tool guard', async () => {
    const loaded: unknown = await import(new URL('../presets/role.mjs', import.meta.url).href)
    if (!isRolePreset(loaded)) throw new Error('presets/role.mjs does not export apply')
    const guards: ((execution: { name: string }) => string | undefined)[] = []
    loaded.apply({
      tools: {
        guard(guard: (execution: { name: string }) => string | undefined) { guards.push(guard) },
      },
    }, { restrictWrites: true })
    const guard = guards[0]
    if (guard === undefined) throw new Error('comment-sicko preset registered no tool guard')
    for (const name of ['write', 'edit', 'bash', 'read']) {
      assert.equal(guard({ name }), name === 'read' ? undefined : `pstack preset denies ${name}`)
    }
  })
})

function isRolePreset(value: unknown): value is {
  apply: (
    ctx: { tools: { guard(guard: (execution: { name: string }) => string | undefined): void } },
    config?: { restrictWrites?: boolean },
  ) => void
} {
  return typeof value === 'object' && value !== null && 'apply' in value && typeof value.apply === 'function'
}
