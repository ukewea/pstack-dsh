/**
 * Shared service mounting, real AgentLoop drivers, and structural Agent stubs
 * for agent-loop tests. Callers retain ownership of their contexts, adapters,
 * optional plugins, agents, and teardown.
 * @module @deepseek-ai/dsh-agent-loop-testkit
 */
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentOptions, InboxTarget } from '@deepseek-ai/dsh-agent';
import type { Session, SessionHeader, SessionId, UserMessage } from '@deepseek-ai/dsh-session';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
export { createInboxStub, unsupportedInbox } from './inbox.ts';
export { unsupportedModel } from './model.ts';
export { provideWorkingDirectoryFixture } from './working-directory-fixture.ts';
export { MemorySessionDataService } from './session-data.ts';
export type { DecodedSessionLog, ReplayDecodedLogOptions } from './session-data.ts';
export { checkpointRowsOf, restoreCheckpoint } from './session-checkpoint.ts';
export type { CheckpointRows, RestoredCheckpoint } from './session-checkpoint.ts';
export { createDetachedSession, createLiveSession, createUnpublishedSession, prepareStoredSession, replaySessionFixture } from './session-fixtures.ts';
export type { LiveSessionOptions, PrepareStoredSessionOptions, ReplaySessionFixtureOptions, UnpublishedSessionOptions } from './session-fixtures.ts';
/** Test driver for production Agents created by a mounted AgentLoop. */
export interface AgentLoopTestHarness {
    /**
     * Create a production Agent and fresh Session owned by the harness context.
     * @param id - shared Agent and Session identity.
     * @param options - concrete loop options.
     * @param meta - optional fresh-session workspace metadata.
     * @returns the published production Agent after creation completes.
     */
    create(id: SessionId, options?: AgentOptions, meta?: Pick<SessionHeader, 'cwd'>): Promise<Agent>;
    /**
     * Admit pending messages through the production loop driver's claim operation.
     * @param agent - Agent returned by this harness's `create` method.
     * @param target - boundary whose pending input is admitted.
     * @param turn - turn that owns the admitted messages.
     * @returns next-step messages followed by one next-turn message when requested.
     */
    claim(agent: Agent, target: InboxTarget, turn: number): UserMessage[];
}
/** Configuration forwarded to the prerequisite service plugins. */
export interface AgentLoopTestDependenciesOptions {
    /** Mount the real directory owner, its runtime context, and a local filesystem for directory-aware tests. */
    readonly workingDirectory?: boolean;
    /** Configuration for the system-prompt registry. */
    readonly systemPrompt?: NonNullable<Parameters<typeof SystemPrompt.Config>[0]>;
    /** Configuration for the tool registry. */
    readonly tools?: {
        mode?: 'native' | 'ptc';
        maxParallelSubCalls?: number;
    };
}
/**
 * Register and announce an already-constructed structural Agent fixture with
 * source `startup`, returning the awaitable Cordis effect disposer. The
 * caller-scoped effect unregisters and emits `agent/disposed` on dispose.
 * @param ctx - context carrying the mounted AgentRegistry whose scope owns the registration.
 * @param agent - unpublished fixture implementing the full runtime Agent interface.
 * @returns the awaitable Cordis effect disposer with single-shot teardown.
 */
export declare function registerTestAgent(ctx: Context, agent: Agent): ReturnType<Context['effect']>;
/**
 * Create an Agent over one Session whose `ctx` carries its own scope, as the Agent loop mints it, without registering
 * it. Registrations through that `ctx`, such as a tool restriction, apply to this Agent alone.
 * @param ctx - context with the `tools` service.
 * @param session - the Agent's Session, whose id the Agent takes.
 * @param options - model options of the Agent.
 * @returns the Agent, which the caller enters and announces.
 */
export declare function scopedAgent(ctx: Context, session: Session, options?: Agent['options']): Promise<Agent>;
/**
 * Register an Agent over one Session, as {@link scopedAgent} creates it.
 * @param ctx - context with the `agents` and `tools` services.
 * @param session - the Agent's Session, whose id the Agent takes.
 * @param options - model options of the Agent.
 * @returns the registered Agent, announced with `agent/created`.
 */
export declare function registerScopedAgent(ctx: Context, session: Session, options?: Agent['options']): Promise<Agent>;
/**
 * Mount the standard prerequisite services for an AgentLoop test.
 *
 * The function deliberately does not mount AgentLoop or register an adapter,
 * so tests retain control of load order and the topology under test. The
 * context owns every mounted service and remains responsible for disposal. A
 * plugin-load failure rejects the promise; services activated earlier in the
 * sequence remain context-owned and unwind with that context.
 * @param ctx - test context that owns the mounted services.
 * @param options - optional service configuration forwarded without mutation.
 * @returns after every prerequisite service has activated.
 */
export declare function mountAgentLoopTestDependencies(ctx: Context, options?: AgentLoopTestDependenciesOptions): Promise<void>;
/**
 * Create a production Agent that the test context disposes on unload.
 * @param ctx - test context with the Agent registry and loop mounted.
 * @param sessionId - shared Agent and Session identity.
 * @param agentOptions - loop options for this Agent.
 * @param meta - optional initial working directory.
 * @returns the published Agent.
 */
export declare function createTestAgent(ctx: Context, sessionId: SessionId, agentOptions?: AgentOptions, meta?: Pick<SessionHeader, 'cwd'>): Promise<Agent>;
/**
 * Mount the production AgentLoop and expose its narrow test-driver operations.
 * Mount {@link mountAgentLoopTestDependencies} and any load-order-sensitive
 * consumers before calling this helper. The context owns the loop and every
 * Agent returned by the harness.
 * @param ctx - test context with the AgentLoop prerequisite services active.
 * @returns a driver that creates production Agents and claims their real Inbox.
 */
export declare function mountAgentLoopTestHarness(ctx: Context): Promise<AgentLoopTestHarness>;
//# sourceMappingURL=index.d.ts.map