import AgentRegistry from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import LlmRuntime from "@deepseek-ai/dsh-llm";
import { createScope } from "@deepseek-ai/dsh-scope";
import SessionStore, { Session } from "@deepseek-ai/dsh-session-store";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import ToolRuntime from "@deepseek-ai/dsh-tools";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import * as PtcToolRegistry from "@deepseek-ai/dsh-tool-registry-ptc";
import FsLocal from "@deepseek-ai/dsh-fs-local";
import WorkingDirectory from "@deepseek-ai/dsh-working-directory";
import * as WorkingDirectoryContext from "@deepseek-ai/dsh-working-directory-context";
import { buildSessionHeader, checkSessionLog } from "@deepseek-ai/dsh-session";
import { ArraySessionData, SessionDataService, appendInheritedSeedMarker } from "@deepseek-ai/dsh-session-data";
import { SessionPersistenceNotFoundError } from "@deepseek-ai/dsh-session-persistence";
//#region lib/types/inbox.js
/**
* Create a mutable in-memory Inbox stub for tests that exercise only the public
* queue operations. Durable events, projection validation, and live Inbox
* notifications require a real Agent created by the AgentLoop test harness.
* @returns an Inbox backed by two process-local arrays.
*/
function createInboxStub() {
	const pending = {
		"next-turn": [],
		"next-step": []
	};
	const locate = (messageId) => {
		for (const target of ["next-turn", "next-step"]) {
			const index = pending[target].findIndex((message) => message.id === messageId);
			if (index >= 0) return {
				target,
				index
			};
		}
	};
	return {
		get nextTurn() {
			return pending["next-turn"];
		},
		get nextStep() {
			return pending["next-step"];
		},
		clear() {
			pending["next-step"].splice(0);
			pending["next-turn"].splice(0);
		},
		append(target, message) {
			pending[target].push(message);
		},
		prepend(target, message) {
			pending[target].unshift(message);
		},
		replace(messageId, message) {
			const location = locate(messageId);
			if (location === void 0) return false;
			pending[location.target].splice(location.index, 1, message);
			return true;
		},
		remove(messageId) {
			const location = locate(messageId);
			if (location === void 0) return false;
			pending[location.target].splice(location.index, 1);
			return true;
		},
		splice(target, start, deleteCount, inserted) {
			return pending[target].splice(start, deleteCount, ...inserted);
		}
	};
}
/**
* Create an unsupported Inbox placeholder for Agent stubs whose tests do not exercise Inbox behavior.
* @returns an Inbox whose pending lists are empty and whose mutation methods throw.
*/
function unsupportedInbox() {
	const rejectMutation = () => {
		throw new Error("this test Agent does not support Inbox mutations");
	};
	return {
		nextTurn: [],
		nextStep: [],
		clear: rejectMutation,
		append: rejectMutation,
		prepend: rejectMutation,
		replace: rejectMutation,
		remove: rejectMutation,
		splice: rejectMutation
	};
}
//#endregion
//#region lib/types/model.js
/**
* Create an unsupported Model placeholder for structural Agent stubs.
* @returns a Model whose operations throw at the first unexpected dependency.
*/
function unsupportedModel() {
	const reject = () => {
		throw new Error("this test Agent does not support model selection");
	};
	return {
		current: reject,
		select: reject
	};
}
//#endregion
//#region lib/types/working-directory-fixture.js
/**
* Supply fixed directory values without filesystem checks or durable changes; every Session selects the
* local execution host.
* @param ctx - context owning this test collaborator.
* @param defaultDirectory - fallback for fixtures without a Session directory.
*/
function provideWorkingDirectoryFixture(ctx, defaultDirectory = process.cwd()) {
	const get = (session) => session.header.cwd ?? defaultDirectory;
	ctx.provide("workingDirectory", {
		defaultDirectory,
		get,
		ensure: (agent) => Promise.resolve(get(agent.session)),
		host: () => void 0
	});
}
//#endregion
//#region lib/types/session-data.js
/**
* Non-durable SessionData service for AgentLoop tests.
* @module @deepseek-ai/dsh-agent-loop-testkit/session-data
*/
/** {@link SessionDataService} whose data stays in memory; no stored Session exists to open. */
var MemorySessionDataService = class extends SessionDataService {
	createData(header, options) {
		return Promise.resolve().then(() => {
			const log = checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, "snapshot");
			if (options.parentSource !== void 0) appendInheritedSeedMarker(log);
			return new ArraySessionData(log, this);
		});
	}
	/**
	* Wrap an already-decoded stored log as independent writable memory data.
	* This is the provider's restore counterpart to {@link create}: validation
	* follows the supplied aliasing state, so independently owned events are
	* adopted and deeply frozen shared events keep their identity without
	* copying. No bytes are read or written. The caller constructs the Session
	* from the returned data with `Session.fromData(data, { mode: 'restore' })`.
	* @param log - decoded header and events owned by the caller.
	* @param options - optional checkpoint rows that seed the state cells.
	* @returns new writable data over the validated log.
	* @throws when the header, envelopes, sequence, inherited cut, or surface log fails validation,
	*   or when this service instance has expired (`SESSION_DATA_SERVICE_UNAVAILABLE`).
	*/
	replayDecodedLog(log, options) {
		this.assertLive(log.header.id);
		const data = new ArraySessionData(checkSessionLog(log.header.id, log.header, log.events, log.inheritedEventCount, log.eventState), this);
		if (options?.checkpoint !== void 0) this.states.restoreFromCheckpoint(data, options.checkpoint);
		return data;
	}
	open(id, _options) {
		return Promise.resolve().then(() => {
			this.assertLive(id);
			throw new SessionPersistenceNotFoundError(id);
		});
	}
};
//#endregion
//#region lib/types/session-checkpoint.js
/**
* Checkpoint-row helpers for state tests: encode a Session's persisted states
* as stored rows, and replay a complete log that resumes from such rows, so a
* test can check that a checkpoint plus the remaining events equals a full
* replay.
* @module @deepseek-ai/dsh-agent-loop-testkit/session-checkpoint
*/
/**
* Encode the persisted states of a Session or its data as stored rows, as the
* projection cache writes them: one row per key registered with a
* `stateVersion`, at the seq the key's state reflects, with the state cloned.
* A released key that still holds a cell for the Session keeps its last row;
* a key stopped by a failed transition keeps its row at the seq it stopped
* at, which the zero-I/O read serves and a seeding read open drops on the
* same failure. The rows are encoded from the subject's `getStates()`.
* @param _ctx - test context; unused, kept so callers keep one calling form with {@link restoreCheckpoint}.
* @param subject - Session or data whose registered states are read.
* @returns the rows keyed by state key.
*/
function checkpointRowsOf(_ctx, subject) {
	const snapshot = ("readonlyView" in subject ? subject.readonlyView() : subject).getStates();
	const rows = {};
	for (const [key, meta] of Object.entries(snapshot.meta)) {
		if (meta.stateVersion === void 0) continue;
		rows[key] = {
			ver: meta.stateVersion,
			seq: meta.seq,
			val: structuredClone(snapshot.states[key])
		};
	}
	return rows;
}
/**
* Replay a complete decoded log through the test's Memory Session data
* provider, seeding every registered state from its row in `rows` as a read
* open seeds it from the projection cache, then read every registered unit at
* the log end. The State Map checks a row twice, by `stateSchema` and by
* `apply`: a row it rejects (absent, another `stateVersion`, a seq past the
* log end, a state the key's `stateSchema` refuses, or one the transition
* cannot fold through) leaves its key to fold from `init` over the whole log;
* a key whose transition throws while folding from `init` stops at the prefix
* it accepted, reported through the snapshot's `meta` and `error`, its
* refreshed row at that seq. A restored state the unit's `viewSchema` rejects
* is not rejected here: the snapshot read throws.
* @param ctx - test context with `MemorySessionDataService` and the projection registry mounted.
* @param rows - stored rows the replay resumes from.
* @param log - the complete log, contiguous from seq 0.
* @returns the projection snapshot and the refreshed rows at the log end.
* @throws when `ctx.sessionData` is not the Memory provider, or when the log fails validation.
*/
function restoreCheckpoint(ctx, rows, log) {
	const provider = ctx.get("sessionData");
	if (!(provider instanceof MemorySessionDataService)) throw new Error("restoreCheckpoint needs MemorySessionDataService mounted as ctx.sessionData");
	const data = provider.replayDecodedLog(log, { checkpoint: rows });
	return {
		snapshot: ctx.sessionProjections.getProjections(data),
		checkpoint: checkpointRowsOf(ctx, data)
	};
}
//#endregion
//#region lib/types/session-fixtures.js
/**
* Session fixtures for tests: an independent writable log, a Session
* published through the real Store lifecycle, and an already-decoded stored
* log replayed without I/O. These are test helpers, not product constructors.
* @module @deepseek-ai/dsh-agent-loop-testkit/session-fixtures
*/
/** Forward the creation inputs shared by both writable fixtures. */
function creationOptions(options) {
	return {
		...options.seed === void 0 ? {} : { seed: options.seed },
		...options.inheritedEventCount === void 0 ? {} : { inheritedEventCount: options.inheritedEventCount }
	};
}
/** Release data whose publication failed without replacing the primary failure. */
async function closeAfterFailure(data) {
	await data.close().catch((_closeError) => {});
}
/**
* Resolve the in-memory provider mounted by this test. The fixtures keep no
* provider, Context, or fallback of their own.
* @param ctx - calling test Context.
* @param fixture - fixture name used in the precondition error.
* @returns the mounted Memory provider.
* @throws when `ctx.sessionData` is absent or is not a Memory provider.
*/
function memoryDataFor(ctx, fixture) {
	const provider = ctx.get("sessionData");
	if (!(provider instanceof MemorySessionDataService)) throw new Error(`${fixture} requires ctx.sessionData mounted as MemorySessionDataService in the calling test setup`);
	return provider;
}
/**
* Create an independent, writable, unpublished Session from a fresh
* {@link MemorySessionDataService} log. Use it for unit and projection tests
* that need a real event log without a Store, persistence, or `session/*` events.
*
* Each call asks the Memory provider mounted by the calling test to create the
* data for `buildSessionHeader(id, meta)` or the supplied `header`. The
* provider keeps no Session state and each call returns a new independent log.
* The concrete `Session` is then constructed with `Session.fromData(data, {
* mode: 'create', projections })`. Memory data owns neither a write handle nor
* external resources, so the returned Session keeps accepting synchronous
* appends. It is never entered into a Store and publishes nothing; its events
* stay in this process and are never stored. The fixture creates no Context or
* plugin and holds no module-level provider state.
* @param ctx - calling test Context with `MemorySessionDataService` mounted as `ctx.sessionData`.
* @param options - identity, storage metadata, seed, inherited cut, and projections.
* @returns the writable Session, with seq 0 and no events when nothing was seeded.
* @throws when the calling Context has no Memory provider, the header or seed fails validation or
*   surface replay, including an explicit `header` whose id differs from `options.id`, or when a
*   seeded event requires a missing message projection.
*/
async function createUnpublishedSession(ctx, options) {
	if (options.header !== void 0 && options.header.id !== options.id) throw new Error(`session header id "${options.header.id}" does not match session id "${options.id}"`);
	const data = await memoryDataFor(ctx, "createUnpublishedSession").create(options.header ?? buildSessionHeader(options.id, options.meta), creationOptions(options));
	return Session.fromData(data, {
		mode: "create",
		...options.projections === void 0 ? {} : { projections: options.projections }
	});
}
/**
* Create an unentered Session over data of whichever `sessionData` service the
* calling test mounts, as the agent loop creates data. The persisted service
* keeps the data in memory when no persistence backend is mounted; with one,
* creation stores the header and seed, later appends buffer until `flush`,
* and an effect of the calling fiber closes the write handle at unload. The
* Session is constructed with `Session.fromData(data, { mode: 'create',
* projections })`, never enters a Store, and publishes no `session/*` event.
* Use it for fixture logs and replays in a test whose provider is not the
* Memory one; {@link createUnpublishedSession} is the Memory-only form.
* @param ctx - calling test Context with `ctx.sessionData` mounted; its fiber releases the data.
* @param options - identity, storage metadata, seed, inherited cut, and projections.
* @returns the unentered Session over the provider's data.
* @throws when `ctx.sessionData` is not mounted, an explicit `header` carries another id, or the
*   provider, the header, the seed, or surface replay rejects the log.
*/
async function createDetachedSession(ctx, options) {
	if (options.header !== void 0 && options.header.id !== options.id) throw new Error(`session header id "${options.header.id}" does not match session id "${options.id}"`);
	const provider = ctx.get("sessionData");
	if (provider === void 0) throw new Error("createDetachedSession requires ctx.sessionData mounted in the calling test setup");
	const data = await provider.create(options.header ?? buildSessionHeader(options.id, options.meta), creationOptions(options));
	ctx.effect(() => () => data.close(), "testkit.createDetachedSession()");
	return Session.fromData(data, {
		mode: "create",
		...options.projections === void 0 ? {} : { projections: options.projections }
	});
}
/** Fiber states that can no longer own a newly published Session. */
const INACTIVE_STATES = new Set([
	5,
	4,
	3
]);
/** Refuse publication once the calling fiber has started or completed unload. */
function assertCallerActive(ctx) {
	if (ctx.fiber.uid === null || INACTIVE_STATES.has(ctx.fiber.state)) throw new Error("createLiveSession cannot publish: the calling fiber unloaded before publication");
}
/**
* Create a Session and publish it into `ctx.sessions` through the real Store
* lifecycle. Use it for Host and API flow tests that need a live Session
* without a running AgentLoop.
*
* `ctx` must already have an active `SessionStore` and `sessionData` provider.
* The fixture uses the mounted provider as is: {@link MemorySessionDataService}
* mounted by the test, the persisted service from
* `mountAgentLoopTestDependencies`, or a provider wired to a real backend. It
* never installs or replaces a service on `ctx`. A Store-only test setup must
* mount its chosen provider explicitly before calling this helper. Both
* services are read with `ctx.get`, so the calling fiber needs no `inject`
* entry for them. The fixture builds the header with
* `buildSessionHeader(id, meta)`, creates the data through the mounted
* provider's `create`, and prepares the
* Store-owned Session with `ctx.sessions.prepare(data, { mode:
* 'create' })` so the Store's registered message projections apply. Buffered
* seed events and constructor markers reach the provider's write handle
* through `data.flush()` before publication, after which a persistence
* backend routes live events itself.
*
* One `ctx.effect` owned by the calling fiber is registered before the first
* await and performs the whole creation. If the fiber unloads while the
* provider is creating data or flushing the prefix, teardown waits for that
* task; the fixture observes the inactive fiber before publication, releases
* acquired data, and rejects the caller without entering or announcing the
* Session. On success the effect enters the Session and announces it,
* yielding a disposer that closes data before detaching. The returned Session
* accepts appends immediately, and each append publishes `session/event`.
* When the fiber unloads, the Session publishes `session/disposed` and is
* removed from `get` and `list`. A close failure during unload is logged
* through `ctx.logger` and does not prevent the detach.
*
* The caller always supplies a branded, descriptive id. The fixture has no
* counter and never invents `session-<n>` names.
*
* Failure never leaves a half-published Session. A provider `create` rejection
* propagates with nothing acquired. After data was acquired, the returned
* promise rejects only once rollback and `data.close()` have settled: a
* `prepare`, `flush`, or caller-unload failure enters nothing, while a
* throwing `session/created` listener detaches the entry and publishes the
* paired `session/disposed` before closing. The original failure is rethrown
* even when close also fails. A backend that already stored the flushed prefix
* keeps those bytes; the fixture releases the write handle and never deletes
* stored data.
* @param ctx - calling Context with `ctx.sessions` and `ctx.sessionData` mounted; it owns the published Session.
* @param options - explicit strongly named id, seed, header metadata, and inherited cut.
* @returns the live Session after its creation announcement completed.
* @throws when `ctx.sessions` or `ctx.sessionData` is not mounted, the calling fiber unloads
*   before publication, the header or seed is invalid, the provider fails to create, prepare, or
*   flush the data, or a `session/created` listener vetoes publication.
*/
async function createLiveSession(ctx, options) {
	const store = ctx.get("sessions");
	if (store === void 0) throw new Error("createLiveSession requires a calling Context with a mounted SessionStore (ctx.sessions)");
	const provider = ctx.get("sessionData");
	if (provider === void 0) throw new Error("createLiveSession requires ctx.sessionData; mount MemorySessionDataService in the calling test setup");
	const id = options.id;
	const outcome = Promise.withResolvers();
	ctx.effect(async function* () {
		let data;
		let detach;
		try {
			const owned = await provider.create(buildSessionHeader(id, options.meta), creationOptions(options));
			data = owned;
			assertCallerActive(ctx);
			const session = prepareStoredSession(ctx, owned, { mode: "create" });
			await owned.flush();
			assertCallerActive(ctx);
			detach = store.enter(session);
			try {
				store.announce(session);
			} catch (error) {
				detach();
				detach = void 0;
				throw error;
			}
			outcome.resolve(session);
			yield async () => {
				await owned.close().catch((error) => {
					ctx.logger.warn(`createLiveSession: closing data for session "${session.id}" failed: ${String(error)}`);
				});
				detach?.();
			};
		} catch (error) {
			detach?.();
			if (data !== void 0) await closeAfterFailure(data);
			outcome.reject(error);
		}
	}, "testkit.createLiveSession()");
	return await outcome.promise;
}
/**
* Replay an already-decoded log as an independent Session restored with
* `mode: 'restore'`. This is a read-only fixture over values the test already
* owns: a storage backend or format-migration test that has decoded a header,
* events, and their ownership state can observe the Session that adoption
* yields without a provider round trip. For the real stored-Session path,
* mount a persistence backend and call `ctx.sessionData.open`; this helper
* neither opens nor writes storage and never publishes `session/*` events.
*
* The {@link MemorySessionDataService.replayDecodedLog} mounted by the calling
* test validates the decoded values and wraps them as memory data; this helper
* never constructs an array data implementation, checks the log itself, or
* keeps a provider of its own. It then calls
* `Session.fromData(data, { mode: 'restore', projections })`, so
* inherited-cut validation, adoption or existing deep freezing without
* copying, surface replay, the durable inherited marker, and the closing
* resume marker all come from the same code as any restored Session.
* Construction appends the ordinary
* `session/end-seed` resume marker unless the decoded log already ends with
* one. The returned Session accepts in-memory appends like any independent
* Session; nothing is persisted or published.
* @param ctx - calling test Context with `MemorySessionDataService` mounted as `ctx.sessionData`.
* @param options - identity, decoded header and events, inherited cut, aliasing state, and projections.
* @returns the restored independent Session.
* @throws when the calling Context has no Memory provider, the header or event envelopes fail
*   validation, events are not contiguous from seq 0, the inherited cut disagrees with the header
*   or log, surface replay fails, or a message projection is missing or rejects.
*/
function replaySessionFixture(ctx, options) {
	if (options.header.id !== options.id) throw new Error(`session header id "${options.header.id}" does not match session id "${options.id}"`);
	const data = memoryDataFor(ctx, "replaySessionFixture").replayDecodedLog({
		header: options.header,
		events: options.events,
		inheritedEventCount: options.inheritedEventCount,
		eventState: options.eventState
	});
	return Session.fromData(data, {
		mode: "restore",
		...options.projections === void 0 ? {} : { projections: options.projections }
	});
}
/**
* Prepare a Store-owned, unentered Session from writable Session data through
* the calling test Context's mounted Store. This test helper forwards directly
* to the public `ctx.sessions.prepare` contract and does not flush,
* enter, announce, or take ownership of `data`; the caller still owns those
* lifecycle steps and releases the data when preparation or publication fails.
* @param ctx - calling test Context with `ctx.sessions` mounted.
* @param data - writable Session data whose id names the Session and that no Session was constructed from.
* @param options - construction mode forwarded unchanged.
* @returns the store-owned Session before enter and announce.
* @throws when `ctx.sessions` is not mounted, a live Session already has the data id, or construction fails.
*/
function prepareStoredSession(ctx, data, options) {
	return ctx.sessions.prepare(data, options);
}
//#endregion
//#region lib/types/index.js
/**
* Shared service mounting, real AgentLoop drivers, and structural Agent stubs
* for agent-loop tests. Callers retain ownership of their contexts, adapters,
* optional plugins, agents, and teardown.
* @module @deepseek-ai/dsh-agent-loop-testkit
*/
/**
* Register and announce an already-constructed structural Agent fixture with
* source `startup`, returning the awaitable Cordis effect disposer. The
* caller-scoped effect unregisters and emits `agent/disposed` on dispose.
* @param ctx - context carrying the mounted AgentRegistry whose scope owns the registration.
* @param agent - unpublished fixture implementing the full runtime Agent interface.
* @returns the awaitable Cordis effect disposer with single-shot teardown.
*/
function registerTestAgent(ctx, agent) {
	return ctx.effect(async function* () {
		yield ctx.agents.enter(agent);
		await ctx.agents.announce(agent, "startup");
	}, "registerTestAgent()");
}
/**
* Create an Agent over one Session whose `ctx` carries its own scope, as the Agent loop mints it, without registering
* it. Registrations through that `ctx`, such as a tool restriction, apply to this Agent alone.
* @param ctx - context with the `tools` service.
* @param session - the Agent's Session, whose id the Agent takes.
* @param options - model options of the Agent.
* @returns the Agent, which the caller enters and announces.
*/
async function scopedAgent(ctx, session, options = {}) {
	let scoped;
	const value = {
		id: session.id,
		options,
		session,
		model: unsupportedModel(),
		inbox: unsupportedInbox(),
		status: "idle",
		get ctx() {
			return scoped;
		},
		followup: () => {},
		steer: () => {},
		inject: () => {},
		send: () => {},
		wake: () => {},
		cancel() {},
		runMaintenance: (task) => task(new AbortController().signal),
		whenIdle: () => Promise.resolve()
	};
	await ctx.plugin(Object.assign((inner) => {
		scoped = createScope(inner, value).ctx;
	}, { inject: ["tools"] }));
	return value;
}
/**
* Register an Agent over one Session, as {@link scopedAgent} creates it.
* @param ctx - context with the `agents` and `tools` services.
* @param session - the Agent's Session, whose id the Agent takes.
* @param options - model options of the Agent.
* @returns the registered Agent, announced with `agent/created`.
*/
async function registerScopedAgent(ctx, session, options = {}) {
	const value = await scopedAgent(ctx, session, options);
	await registerTestAgent(ctx, value);
	return value;
}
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
async function mountAgentLoopTestDependencies(ctx, options = {}) {
	await ctx.plugin(LlmRuntime);
	await ctx.plugin(SessionStore);
	await ctx.plugin(PersistedSessionDataService);
	await ctx.plugin(SessionProjectionRegistry);
	await ctx.plugin(SystemPrompt, options.systemPrompt ?? {});
	if (options.workingDirectory) {
		if (ctx.get("fs") === void 0) await ctx.plugin(FsLocal);
		await ctx.plugin(WorkingDirectory);
		await ctx.plugin(WorkingDirectoryContext);
	}
	await ctx.plugin(ToolRuntime);
	if (options.tools?.mode === "ptc") await ctx.plugin(PtcToolRegistry, { ...options.tools.maxParallelSubCalls !== void 0 ? { maxParallelSubCalls: options.tools.maxParallelSubCalls } : {} });
	else await ctx.plugin(NativeToolRegistry);
	await ctx.plugin(AgentRegistry);
}
/**
* Create a production Agent that the test context disposes on unload.
* @param ctx - test context with the Agent registry and loop mounted.
* @param sessionId - shared Agent and Session identity.
* @param agentOptions - loop options for this Agent.
* @param meta - optional initial working directory.
* @returns the published Agent.
*/
async function createTestAgent(ctx, sessionId, agentOptions = {}, meta = {}) {
	return (await ctx.agents.create({
		sessionId,
		agentOptions,
		meta
	})).agent;
}
/**
* Mount the production AgentLoop and expose its narrow test-driver operations.
* Mount {@link mountAgentLoopTestDependencies} and any load-order-sensitive
* consumers before calling this helper. The context owns the loop and every
* Agent returned by the harness.
* @param ctx - test context with the AgentLoop prerequisite services active.
* @returns a driver that creates production Agents and claims their real Inbox.
*/
async function mountAgentLoopTestHarness(ctx) {
	await ctx.plugin(AgentLoop, {});
	return {
		create: (id, options, meta) => createTestAgent(ctx, id, options, meta),
		claim: (agent, target, turn) => agent.inbox.claim(target, turn)
	};
}
//#endregion
export { MemorySessionDataService, checkpointRowsOf, createDetachedSession, createInboxStub, createLiveSession, createTestAgent, createUnpublishedSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, prepareStoredSession, provideWorkingDirectoryFixture, registerScopedAgent, registerTestAgent, replaySessionFixture, restoreCheckpoint, scopedAgent, unsupportedInbox, unsupportedModel };
