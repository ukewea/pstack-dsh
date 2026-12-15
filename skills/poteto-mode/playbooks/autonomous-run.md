### Autonomous run

**You own the exit condition. Define done, then drive to it without stopping.**

1. State the exit condition as a checkable predicate before the first iteration, such as tests green, repro fixed, all N PRs merged, or pixel-diff zero.
2. Pick the wake mechanism. DSH has two, and an unattended run usually needs both. A goal keeps the session working across automatic continuation rounds: call `get_goal` before changing an existing goal, create one with `create_goal` when none exists, or use `update_goal` to resume it after a direct human request to continue, and follow the tools' lifecycle gates. A schedule wakes the session at a time: when the user asked for an unattended run (upstream's `/loop`), create one with `schedule_create`, target `this_session`, and an `RRULE` sized to when the result is worth re-checking. An event to watch (CI, a merge, a ref advancing) gets a background watcher (a `bash` job or a `pstack_spawn` child) whose completion notifies you, with a long schedule as the fallback heartbeat. No event gets a fixed-interval schedule. End the turn while you wait instead of polling. Only the top-level session can schedule, so a child that needs a wake reports back to its parent. Delete the schedule with `schedule_edit` when the predicate is met or the run stops. Pick each subagent's route and effort for the job, per the Subagents section.
3. Each iteration makes the smallest change the evidence justifies, verifies it against the predicate, commits if it advanced, and discards changes that didn't help.
   Sequence the work via the **sequence-verifiable-units** principle skill, verifying each unit before the next instead of batching checks at the end.
4. Address mid-run discoveries that support the goal, within the authorized scope, via poteto-mode. Put out-of-band fixes in their own PR when authorized. Do not park reversible work for the human. Ask only for required permission, irreversible actions, product or preference calls no experiment can settle, or a real dead end. Return to the predicate after each side fix.
5. Checkpoint every iteration via the **show-me-your-work** skill, a row for what changed and whether the predicate moved.
6. Stop when the predicate is met and mark the goal complete only after verification. A plateau means pivot, not success. Report a genuine blocker through the goal tools when their gates allow it. Never relax the predicate to declare victory.

**Reply:** the exit condition, iterations run, what landed, what was discarded, final predicate state.
