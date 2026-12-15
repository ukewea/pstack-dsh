/**
 * Non-durable SessionData service for AgentLoop tests.
 * @module @deepseek-ai/dsh-agent-loop-testkit/session-data
 */
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset, SessionSeedEventState } from '@deepseek-ai/dsh-session';
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import type { ReadonlySessionData, SessionData, SessionDataCreateOptions, SessionDataReadOptions, SessionDataWriteOptions, SessionStoredStateRows } from '@deepseek-ai/dsh-session-data';
/** Already-decoded stored log handed to {@link MemorySessionDataService.replayDecodedLog}. */
export interface DecodedSessionLog {
    /** Decoded storage metadata; its id identifies the restored Session. */
    readonly header: SessionHeader;
    /** Events retained from the decoding operation, contiguous from seq 0. */
    readonly events: readonly SessionEvent[];
    /** Exact fork-inherited prefix length decoded from storage. */
    readonly inheritedEventCount: SessionLogOffset;
    /** Aliasing state guaranteed by the operation that produced the events. */
    readonly eventState: SessionSeedEventState;
}
/** Options of {@link MemorySessionDataService.replayDecodedLog}. */
export interface ReplayDecodedLogOptions {
    /**
     * Stored checkpoint rows that seed the replayed data's state cells, as the
     * persisted provider seeds a read open from the projection cache: a row is
     * used when its key is live at the row's `stateVersion`, its state passes
     * the `stateSchema`, its seq does not pass the log end, and the transition
     * folds through it to the log end; any other key folds from `init` over
     * the whole log.
     */
    readonly checkpoint?: SessionStoredStateRows;
}
/** {@link SessionDataService} whose data stays in memory; no stored Session exists to open. */
export declare class MemorySessionDataService extends SessionDataService {
    protected createData(header: SessionHeader, options: SessionDataCreateOptions): Promise<SessionData>;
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
    replayDecodedLog(log: DecodedSessionLog, options?: ReplayDecodedLogOptions): SessionData;
    open(id: SessionId, options: SessionDataWriteOptions): Promise<SessionData>;
    open(id: SessionId, options: SessionDataReadOptions): Promise<ReadonlySessionData>;
}
//# sourceMappingURL=session-data.d.ts.map