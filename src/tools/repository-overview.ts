import { getJsonObject, resolveRepositoryTarget } from "../support/specguard-api.js";
import { optionalBoolean, optionalString } from "./args.js";
import type { ToolDefinition, ToolResult } from "./types.js";

/**
 * `GET /api/v1/repository` as a tool — shipped today in the platform
 * (`specguard/config/routes.rb`, `Api::V1::RepositoriesController`).
 *
 * == Why this endpoint is the right second tool
 *
 * It is the agent-readable half of the repository dashboard, and its controller
 * says why it exists in the first line of its own comment: *without* it "an
 * agent can learn the suite's size only by running the suite and POSTing it — it
 * cannot ask". That is the cold-start requirement in Project Goals (SPGD-1) and
 * it is already met server-side; what was missing is a way for an agent to reach
 * it without writing HTTP and Bearer plumbing into its prompt. This tool is
 * exactly that gap and nothing more.
 *
 * One request answers what the suite is, what the last CI run cost, where the
 * time went (by file, by directory, by individual example), and how the suite
 * has grown — so the tool is described in those terms rather than as "get
 * repository", which is not a question anybody asks.
 *
 * == `repository` chooses WHICH REPOSITORY, and the credential changes with it
 *
 * Everything above answers about the one repository the configured `sgk_` key
 * RESOLVES TO — with five repositories in play, four of them are invisible to
 * every agent holding a single-repository key. `repository` is the ask that
 * fixes that: name one by its numeric id (the id `list_repositories` reports;
 * its `owner/name` also resolves on a deployment that accepts it — the plural
 * endpoint looks the repository up inside the
 * calling credential's own read boundary) and the tool calls the PLURAL
 * endpoint, `GET /api/v1/repositories/:id`, which serves the same
 * `RepositoryOverview` body with every parameter below honoured exactly as the
 * singular one serves it — with ONE DELIBERATE OMISSION this branch owns:
 * `api_key` is ABSENT from the plural body, not null. That block describes the
 * credential that made the REQUEST, and the singular controller is the only
 * caller that has one to describe (`RepositoriesController#show` passes
 * `api_key_block: serialized_api_key`; `UserRepositoriesController#show`
 * passes none and says why at length: a block of nulls would be a sentence
 * about a credential that does not exist, because this request was made with
 * an agent or person key, and the repository's own `sgk_` keys are not the
 * caller's to describe). So the `api_key.last_used_at` paragraph below is
 * about the SINGULAR response; under `repository` the key is simply not there,
 * and its absence is the plural surface's shape — never this bridge dropping
 * a key. The two health blocks come from `RepositoryOverview` itself and DO
 * travel. The ladder moves; the subject moves; `api_key` does not.
 *
 * THE CREDENTIAL MOVES WITH IT, because the endpoints refuse each other's
 * tokens before any table is read: the singular path still authenticates with
 * `SPECGUARD_API_KEY` (`sgk_`, one repository), while the plural path answers
 * with EITHER member credential, whichever is set — `SPECGUARD_AGENT_API_KEY`
 * (`sga_`, the agent credential minted for exactly this: one key, many
 * repositories, each read bounded by the key's own granted set server-side)
 * preferred, and `SPECGUARD_USER_API_KEY` (`sgu_`, a person key whose
 * accessible set is the boundary ids are resolved inside instead) when no
 * agent key is set. With both set the agent key wins, so the plural answer
 * stays inside the same set `list_repositories` reports — scope consistency,
 * not preference. Omitting `repository` is byte-for-byte today's request, and
 * an operator who sets neither member variable never sees this half of the
 * tool exist — the blank-is-no-ask rule every argument here follows covers
 * `repository` too, so a blank value falls back to the singular path rather
 * than sending a guaranteed-404 id.
 *
 * == The response is passed through, not re-modelled
 *
 * Every figure in that body is annotated in the controller with the reason for
 * its exact shape, and several of those reasons are about honesty rather than
 * convenience: `null` where a value was not measured (never a zero that would
 * read as a measurement), counts served beside the figures they are the
 * denominator of, `tie_break_served: true` stating the window order IS
 * reproducible from the fields served — every ordering block serves it true
 * since SPGD-2014, when the history rows gained the `id` their order
 * tie-breaks on. Any reshaping here — flattening, defaulting a null to 0,
 * re-sorting a list — would discard the distinction the controller spent that
 * care preserving. So the body goes back as it arrived.
 *
 * == `branch` narrows the history, and only the history
 *
 * That asymmetry is a documented property of the endpoint rather than a
 * surprise, and it is stated in the schema because an agent that has not read
 * the controller would otherwise read `latest_run` as belonging to the branch it
 * asked for.
 *
 * == `spec_directory` opens an area the ranking only names
 *
 * `latest_run.spec_directories` ranks the heaviest directories and is served
 * unconditionally, so an agent can already see WHERE the time went — but the
 * ranking is at the area grain and cannot say which files inside the area spent
 * it. `?spec_directory=` is the endpoint's answer to that, and the server has
 * served it since the controller took `RequestedSpecDirectoryParam`: the key
 * `latest_run.spec_directory_files` opens from `null` to a populated object the
 * moment the parameter is sent. This bridge withheld it by not offering the
 * parameter, which made the ranking a dead end for every agent that reached it
 * through MCP.
 *
 * The parameter is forwarded and nothing about it is interpreted here. The
 * server owns the whole meaning of the answer — `null` for "you did not ask",
 * `rows: []` for "asked, matched nothing" (a renamed or deleted directory is an
 * ordinary way to arrive, not an error), and a non-String shape read as no ask
 * at all. A blank one sends no parameter, exactly as `branch` does and for the
 * same reason: `getJson` omits an `undefined` value, so `optionalString` is the
 * whole of the blank-handling in both cases.
 *
 * == `spec_file` and `repeated_description` are the same argument, twice more
 *
 * At that point the endpoint served a FOUR-rung drill-down ladder and this
 * bridge forwarded two of them. The sentence above — "this bridge withheld it
 * by not offering the parameter, which made the ranking a dead end for every
 * agent that reached it through MCP" — was true verbatim of two further rungs,
 * and the block was doubled: `additionalProperties: false` REJECTED the
 * argument before the call, and `run()` would have dropped it anyway. Both
 * rankings are served unconditionally to every caller, so the agent was shown
 * the door and denied the handle:
 *
 *   `latest_run.spec_files`            → `spec_file_examples`            (`spec_file`)
 *   `latest_run.repeated_descriptions` → `repeated_description_examples` (`repeated_description`)
 *
 * Both follow `spec_directory` exactly — one schema property, one
 * `optionalString` call, one query key — because the pass-through above means
 * the drilled keys populate the moment the parameter is forwarded, with no
 * serializer or rendering work anywhere on this side.
 *
 * The fourth rung is worth naming separately: `repeated_description_examples`
 * is reachable from NO other key. `slowest_examples` is the run-wide top ten
 * and a group's members are usually absent from it entirely, and walking
 * `spec_file_examples` over each path in the group's `files_seen` is N
 * unrelated lists each cut at 50 BY DURATION, with no guarantee any of the
 * group's members survive the cut in any of them. Withholding this one
 * parameter withheld the capability, not merely a shortcut to it.
 *
 * == `unstable_test` is the fifth rung, and the same argument once more
 *
 *   `unstable_tests.rows` → `unstable_tests.unstable_test_runs` (`unstable_test`)
 *
 * A flakiness row says `run_count: 30`, `failed_run_count: 4`,
 * `outcome_words: ["failed", "passed"]`. Those three figures are IDENTICAL for
 * two windows that call for opposite work: four failures in runs 27–30 is a
 * REGRESSION, and the work is to find the commit between run 26 and run 27;
 * four failures in runs 3, 11, 19 and 26 is genuine FLAKINESS, where there is
 * no culprit commit and the work is quarantine or shared state. The RUN
 * SEQUENCE is the only thing that separates them, and it is derivable from
 * nothing else this bridge returns — `history` has no per-test grain, and both
 * example drill-ins carry `outcome` for the LATEST RUN alone. So this is the
 * fourth rung's argument again: withholding the parameter withheld the
 * capability rather than a shortcut to it, and an agent told to "fix the flaky
 * tests" hunts nondeterminism in tests that fail deterministically.
 *
 * TWO THINGS DIFFER FROM ITS FOUR SIBLINGS, and both are stated in the schema
 * because neither is guessable from the ladder. The answer lands INSIDE the
 * flakiness block — `unstable_tests.unstable_test_runs`, not under
 * `latest_run.*` where the two example drill-ins live — and `branch` is a hard
 * PREREQUISITE rather than a suggestion: `unstable_tests` is served only for a
 * branch-narrowed window, so this parameter sent alone yields no block at all
 * to drill into. Every sibling works on a plain call; this one does not.
 *
 * THE SEQUENCE RUNS NEWEST RUN FIRST, and that is stated in the schema too,
 * because this is the one list on this tool where the direction IS the payload.
 * The window is `Repository#recent_test_runs`, ordered `created_at: :desc`, and
 * `SpecObservation.outcome_sequence_in` PRESERVES that order rather than
 * re-sorting it. Read front-to-back as run 1 → run N, the regression above
 * reads as four failures at the START of the window that have passed since —
 * a fixed flake, the exact inversion of the truth, with no error anywhere to
 * signal it. The consequence worth stating outright: the run a failure STARTED
 * at is the LAST row of the leading failed block, not the first. The 200 cap
 * takes rows off the OLD end for the same reason, so a truncated sequence is
 * still the recent runs.
 *
 * The run a row belongs to is read off its `commit_sha` / `test_run_id` and
 * NEVER off its index. `rows.length` is not the window's `run_count`: a run
 * that recorded nothing under the description contributes no row, and a
 * description carried by two examples in one run contributes two. Same
 * direction as `history` is not same index into it.
 *
 * == `commit_sha` is not a sixth rung — it moves the ladder
 *
 * The five parameters above narrow what is served ABOUT a run that
 * `Api::V1::RepositoriesController#latest_test_run` had already chosen. This
 * one CHOOSES THAT RUN, which the controller states in those terms: `?branch=`
 * asks about a SERIES, this asks WHICH RUN. It is read once, in that memo, so
 * every run-grain block moves together — `latest_run` and its rollups, the
 * five RUN-GRAIN drill-ins (`spec_directory_files`, `spec_file_examples`,
 * `repeated_description_examples`, `unannotated_examples` — the flag-style
 * rung documented below — and `slowest_examples`, which `layer` narrows),
 * `shards`, both growth windows and `previous_test_run`.
 *
 * That is five of the SIX drill-ins on this tool, and the excluded one is
 * worth naming because it is the composition an agent will actually try:
 * `unstable_test_runs` is read over the BRANCH WINDOW (`history_runs`), not off
 * the anchored run, so it does not move with this parameter. Sent together,
 * `?commit_sha=` and `?unstable_test=` answer about different things on
 * purpose — one run, and the window that run sits in.
 *
 * Withholding it here withheld a capability that the tool was ALREADY
 * DISCLOSING THE NEED FOR. `branch`'s own description names the failure:
 * "`latest_run` always names the repository's newest run, which on a busy repo
 * may be on another branch". And `unstable_test`'s teaches `commit_sha` as the
 * canonical run handle — read the run off each row's `commit_sha`, never off
 * its index — while every `unstable_test_runs` row carries one. The bridge
 * handed shas out and accepted none back, with `additionalProperties: false`
 * refusing the argument before a request was made, so the agent that most needs
 * it — one that edits tests, pushes, waits for CI and re-reads SpecGuard to
 * check its own work — could not work around it. On a repository where anything
 * else pushed in between, it was silently answered about another commit.
 *
 * `renderText` is the whole body verbatim, so this bridge has been SERVING the
 * `run_anchor` block since the API shipped it — with its only informative state
 * structurally unreachable. `requested_commit_sha` was always `nil` through the
 * bridge, so every MCP call read `source: "default"`, `resolved: true`. A
 * disclosure block cannot disclose a fallback to a client that cannot make the
 * ask that falls back.
 *
 * TWO THINGS ARE STATED IN THE SCHEMA because neither is guessable from the
 * ladder. `history` is NOT re-anchored — it stays the recent runs, narrowed
 * only by `branch` — so the `history[0] == latest_run` identity holds on a
 * default call and is NOT expected to hold under an explicit ask; that is the
 * contract, and a client needing the identity back omits the parameter. And an
 * unknown sha DOES NOT 404: a stale bookmark, a pruned run and a commit whose
 * CI never reported are ordinary ways to arrive, so the endpoint falls back to
 * the newest run and SAYS SO (`source: "requested"`, `resolved: false`, the raw
 * ask kept in `requested_commit_sha`, `commit_sha`/`branch` naming what was
 * actually served). Nothing else about the response looks unusual, which is why
 * the schema tells the agent to read `run_anchor.resolved`.
 *
 * == `run_id` names ONE ROW, the handle `commit_sha` cannot give
 *
 * A sha is not unique in `test_runs`: a CI re-run of one commit is a SECOND
 * row, and the sha ask always answers the NEWEST of them — which is precisely
 * the row `run_id` (SPGD-2018, the console's `?run=<id>` of SPGD-1927/1928)
 * exists to get past. The id is served on `latest_run.id` and every
 * `history[].id` (SPGD-2014), the same number `remove_repository_run` deletes
 * — before this argument existed an agent could DELETE a run it could not
 * first INSPECT. The two asks compose at the read site exactly as the console
 * resolves them: a run ask resolves FIRST, the sha ask is consulted only when
 * there is no run ask, and `run_anchor` echoes both (`requested_run_id`
 * appended last, nil when not asked) so a client can see which ask was
 * honoured. A missed id — unknown, deleted, or another repository's, which the
 * scoped lookup cannot serve — falls back to the newest run with
 * `resolved: false` and the raw ask echoed, never a 404; a malformed shape
 * (`run[]=`, `0`, `abc`, NUL, over-bigint) is the server's no ask and the
 * response is byte-identical to the un-asked body.
 *
 * == `runs_before` pages `history` past its cap, and moves nothing else
 *
 * `history` is a hard-capped window (10 rows, 30 under `branch`), and
 * `history_window` used to serve only `limit`/`returned`, so a run older than
 * the newest page was unnameable — and therefore unreachable by `run_id` and by
 * `remove_repository_run`, which both take an id. `runs_before` (SPGD-2020, the
 * console's keyset cursor of SPGD-1984) is forwarded as `?runs_before=`; the
 * cursor to send next is `history_window.next_runs_before`, and
 * `history_window.total_count` sizes the walk. The server moves the `history`
 * PAGE only — `latest_run` and the window-grain blocks stay on the newest runs,
 * and `history_window.window_blocks_anchor` says so. A missed id is disclosed
 * (`runs_before_resolved: false`), a malformed shape is the server's no ask.
 * Forwarded unvalidated, exactly like `run_id`.
 *
 * == `compare_to` re-points the BASELINE, the one thing `commit_sha` does not
 *
 * `commit_sha` picks the run this body DESCRIBES; `compare_to` names the branch
 * the six run-pair growth blocks measure that run AGAINST. It lands in exactly
 * one server place — `RepositoryOverview#previous_test_run`, the memo every
 * run-pair block already flows through — so the baseline of `layer_run_growth`,
 * `layer_runtime_growth`, `directory_run_growth`, `directory_runtime_growth`,
 * `directory_run_file_growth`, `directory_runtime_file_growth` (and of the
 * `previous_test_run` row itself) becomes the newest run on the NAMED branch at
 * or before the anchored run, REPLACING the same-branch predecessor the ask
 * would otherwise have drawn. SPGD-2009 (specguard PR #530). Without it, an
 * agent reading its own PR branch's first run got `no_previous_run` on all six
 * blocks and could not ask "vs main" — the one pair the pull-request shape
 * makes it want, and the one a plain curl user could already send.
 *
 * The server absorbs a same-branch ask COMPLETELY — byte-for-byte the no-ask
 * response — and it absorbs a blank one and every malformed shape the same way
 * (`RequestedCompareToParam` reads `.presence` and refuses nothing), so the
 * value is forwarded UNVALIDATED, exactly like `layer`: a second opinion here
 * about what a branch name looks like would only ever disagree with the one
 * that matters. A blank sends nothing, through the same omit-undefined path
 * every argument here is declined by.
 *
 * THREE THINGS ARE STATED IN THE SCHEMA, because each is a silent misread
 * otherwise. Under an HONOURED ask the six `*_window` contract blocks flip
 * `basis` to `named_branch_baseline` and gain `baseline_branch` (the branch the
 * baseline run was drawn from) and `requested_compare_to` (the raw ask,
 * echoed) — the pair that tells a cross-branch comparison from a same-branch
 * one, which `branch` alone cannot say because `branch` inside a window block
 * still names the ANCHOR run's branch. A MISSED ask — no run on the named
 * branch at or before the anchored run — serves `state:
 * "baseline_unavailable"` with `comparable: false` and
 * `baseline_commit_sha: null`, NEVER a fallback to the same-branch predecessor:
 * silently measuring against a different branch than the URL names is the one
 * falsehood the ask must never produce. And the `?branch=` window blocks
 * (`directory_growth`, `layer_growth` and the other window pairs) are NOT
 * re-pointed — they read the shared branch-window walk and compare the window's
 * two endpoints, so the ask names a run-pair baseline and touches none of them.
 *
 * == `unannotated_examples` is the one that is a FLAG rather than a name
 *
 *   `latest_run.total_specs` − `annotated_specs` → `latest_run.unannotated_examples`
 *
 * The argument for forwarding it is the ladder's again — the parameter was
 * withheld by not being offered, `additionalProperties: false` refused it before
 * a request was made, and `renderText` has therefore been serving
 * `unannotated_examples: null` (the server's "you did not ask" spelling) to a
 * client structurally incapable of asking. What is new is WHOSE question it
 * answers. This is the adoption metric of Project Goals (SPGD-1): an agent told
 * to raise annotation coverage was served `annotated_ratio` and a `null`, so it
 * learned how far it had to go and could not name a single test to annotate. A
 * plain `curl` user could.
 *
 * ONE THING DIFFERS FROM ALL SIX SIBLINGS, and it is the reason this forward is
 * not a copy of the previous five. Every parameter above names a WHICH — which
 * branch, which commit, which area, which file, which description, which test —
 * because each opens the rows behind a LINE of a ranking the client had already
 * read. This one opens a POPULATION rather than a pick: the figure it drills out
 * of is a SUBTRACTION on the run itself, and a subtraction has no rows to have
 * keys, so there is nothing for the ask itself to NAME. So the server reads only
 * whether the parameter was NAMED, which `RequestedUnannotatedExamplesParam`
 * states outright — the value is not read, and THAT INCLUDES `false`:
 * `?unannotated_examples=false` opens the block exactly as `=true` does.
 *
 * That is a hazard on this side rather than a curiosity, and it is why the
 * argument is a BOOLEAN coerced with `optionalBoolean` and the query key is
 * built rather than stringified. `getJson` omits only `undefined`, so
 * `String(false)` would put `unannotated_examples=false` on the URL and open a
 * hundred-row block for the one caller who asked explicitly for it NOT to be
 * opened — the exact misreading the server's guard file exists to prevent, made
 * on the other side of the wire. The key is sent as `"true"` on an affirmative
 * ask and is `undefined` otherwise, so declining and omitting are the same wire
 * request. That matches how every other parameter here is declined: none of them
 * has an "off" value either.
 *
 * WHICH POPULATION IT OPENS IS NOT FIXED, and that is the half this file first
 * got wrong. `specguard` `55e3a09` made `?spec_file=` and `?spec_directory=`
 * narrow this block when either rides along with the flag — the same two
 * parameters that open their own drill-ins beside it — so the ask has FOUR
 * shapes rather than one: the whole run, one file, one area, or the AND of a
 * file and an area. The flag still names nothing, because the narrowing is named
 * by those two parameters and not by this one; what changed is that "the
 * population" is no longer a definite article. `SpecObservation.unannotated_in`
 * appends both predicates to the WHERE that the `COUNT(*) OVER ()` window of
 * `UNANNOTATED_POPULATION_COUNTS` rides, so `recorded_count` counts the NARROWED
 * population rather than the run's — and the controller echoes `spec_file` and
 * `spec_directory` back INSIDE the block, as the server read them and `null`
 * when not sent, for exactly that reason: `recorded_count` is the one figure
 * here a client reconciles against `total_specs - annotated_specs`, and a
 * silently narrowed count breaks that reconciliation. The echo is what makes the
 * count's population readable.
 *
 * ⭐ AND THE ONE ASK NOW OPENS TWO BLOCKS, THE SECOND OF WHICH IS A RANKING.
 * `specguard` `9df1b3d` added `latest_run.unannotated_directories` under this
 * SAME flag — no new parameter, no new value, nothing extra for a client to send
 * — so every call that already asks for the worklist is already being served the
 * map beside it. It answers what the worklist cannot: the worklist is WHICH
 * TESTS to go and annotate, and the map is WHERE THE DEBT IS, rolled up by area,
 * which is what a reader picks the next `?spec_directory=` narrowing FROM. That
 * is the same shape `spec_directory`'s own description states one parameter
 * over — one ask, several blocks, each in its own grain — so it is said here in
 * that form rather than in a new one.
 *
 * ⭐ SPGD-2000 ADDED A THIRD UNDER A NARROWING. `latest_run.unannotated_files`
 * is served on the SAME ask when `?spec_directory=` rides and `?spec_file=` does
 * not — the console panel SPGD-1998 added, one grain down from the map: the
 * files of the picked area carrying debt, ranked like the map, `file_count`
 * disclosing the cut, and the same operands-only rule. Its gate is the
 * narrowing's — a file ask keeps it `null` (the narrowed worklist IS the answer)
 * — and its empty read is NEVER the map's `null`: an area-narrowed worklist has
 * no ambiguous zero to discriminate, so an unknown area, a fully-annotated one
 * and a run that recorded no rows all read a present block with `rows: []` and
 * `file_count: 0`. Stated in the schema description below the map, not as a new
 * parameter.
 *
 * TWO CAPS UNDER ONE ASK, and the difference is the KIND of list rather than the
 * grain. `UNANNOTATED_EXAMPLES_LIMIT` is 100 and `UNANNOTATED_DIRECTORIES_LIMIT`
 * is 10, and the server's constant says why: the hundred caps a WORKLIST, sized
 * for a batch somebody opens, annotates and re-delivers in one sitting; the ten
 * caps a RANKING, which exists only to name where the debt is concentrated, and
 * a reader who cannot pick from ten areas is not helped by eighty. The ORDERS
 * differ for the same reason — the worklist is file-navigable, and the map is
 * `unannotated_count DESC, path ASC`: ranked by debt, with path as a tiebreak
 * only. A fully-annotated area is a REAL ROW here with `unannotated_count: 0`
 * against its real `recorded_count`, never an omission. Those rows sort last
 * COLLECTIVELY, so on a run with more areas than the cap they are cut and never
 * seen, but on a run inside the cap they ARE LISTED and listed is correct. So
 * `rows.size` is not a count of areas WITH debt — read each row's
 * `unannotated_count` for that; and `directory_count` counts EVERY area the run
 * touched, not every area with debt, and never `rows.size` either.
 *
 * ⭐ THE TWO KEYS OF THIS ONE BLOCK DISAGREE IN TWO PLACES, ON PURPOSE, and both
 * are counting traps rather than curiosities. `serialized_unannotated_directories`
 * discloses both at unusual length precisely because the machine-readable
 * consumer is the one that would otherwise discover them by arithmetic — and
 * this bridge IS that consumer.
 *
 * (a) SCOPE. `unannotated_examples.recorded_count` NARROWS with `?spec_file=` /
 * `?spec_directory=`; `unannotated_directories` stays WHOLE-RUN under both. So
 * under a narrowing the worklist's `recorded_count` is NOT the sum of the map's
 * `unannotated_count`s, AND NEITHER FIGURE IS WRONG: the first counts the one
 * area or file you named, the second ranks the whole run. The map is whole-run
 * BY DESIGN, because it is the thing a client picks a narrowing FROM and a map
 * that narrowed to the area you had already picked would answer nothing — one
 * row, echoing the parameter back. The sum is short of the run's total whenever
 * `directory_count > rows.size` besides, narrowing or no narrowing. This is why
 * the reconciliation rule above is scoped to the WORKLIST's count and to that
 * count alone.
 *
 * (b) NULL VERSUS EMPTY. On a run that recorded no per-example rows at all, with
 * the flag sent, `unannotated_examples` is a PRESENT block with `rows: []` and
 * `recorded_count: 0`, while `unannotated_directories` is `null`. That is not an
 * inconsistency to iron out. The sibling's zero is ambiguous by construction —
 * "fully annotated" and "recorded nothing at all" reach the same
 * `recorded_count: 0` there — and this key is how a client tells them apart: a
 * PRESENT map beside that zero means the run has a per-area grain and the zero
 * is the SUCCESS state; a `null` map means the run recorded nothing and the zero
 * is an ABSENCE of data. Serving `rows: []` here instead would spend a
 * distinction a client has no other way to make.
 *
 * THE `commit_sha` ROSTERS above and in README.md COUNT ONE KEY PER DRILL-IN PARAMETER (five, with `layer`), and
 * the reason is the roster's UNIT, not anything about this block's shape. That
 * roster carries ONE REPRESENTATIVE KEY PER DRILL-IN PARAMETER, not one entry
 * per response key: `spec_directory` opens THREE blocks (see its own
 * description below), yet only `spec_directory_files` is on the roster —
 * `directory_run_file_growth` and `directory_runtime_file_growth` are absent
 * from it for exactly this reason, and the guard in
 * `test/tools/repository-overview.test.ts` enforces it that way, deriving the
 * obligation from the schema's PARAMETERS and mapping each to the single key it
 * represents. `unannotated_directories` is a SECOND BLOCK OF AN EXISTING
 * PARAMETER'S ASK and adds no parameter, so it is not a roster entry. It is at
 * run grain and does re-anchor, and is covered there by "`latest_run` and its
 * rollups".
 *
 * FOUR THINGS ARE STATED IN THE SCHEMA. It is at RUN GRAIN, so it moves with
 * `commit_sha` like everything else under `latest_run` — unlike `unstable_test`,
 * which does not. A FULLY-ANNOTATED run answers `rows: []` /
 * `recorded_count: 0` with 200, never a 404 and never the no-ask `null`: that is
 * the state the metric exists to reach, so an agent walking a repository to
 * completion must see the block go empty rather than watch it vanish at the
 * moment it succeeded and be unable to tell that from its own parameter having
 * been dropped. The pair above — that `spec_file`/`spec_directory` narrow this
 * population when they ride along, and are echoed back so the client can tell
 * which population `recorded_count` is of. And the second block this one ask
 * opens, with its own cap, its own ranking order and both of the disagreements
 * above, because a pass-through `renderText` puts that key in front of every
 * agent whether or not anything here has named it.
 *
 * == `delivery_health` and `credential_health` are that rule applied to the
 * == blocks that say WHETHER TO BELIEVE THE REST
 *
 * The sentence directly above is the whole argument, and until now it was
 * unapplied at the top level of the very same body. `Api::V1::RepositoriesController`
 * serves both blocks UNCONDITIONALLY — it says "SERVED ON EVERY RESPONSE" in
 * capitals at both sites — so `renderText` has been handing them to every MCP
 * agent since they shipped, while this description enumerated the response in
 * exhaustive detail and named neither.
 *
 * NOTHING HERE OPENS THEM, which is exactly why nothing here caught the
 * omission. Every other block this file discusses arrived attached to a
 * parameter, and the roster guard in `test/tools/repository-overview.test.ts`
 * derives its obligation from `inputSchema.properties` — so a block that adds no
 * property is structurally invisible to it, as `unannotated_directories` was one
 * section up. The only other check on this string is a `length >= 80` floor. The
 * schema is UNTOUCHED by this change for that reason: the two are response
 * blocks, not asks, and a reader must not be able to infer a flag that does not
 * exist.
 *
 * WHAT THEY ANSWER IS "WHY IS THIS DATA LYING TO ME", which is the one question
 * an agent cannot answer from any other key here. `delivery_health` is the
 * staleness verdict — `refusing?`, `last_rejection_at`, and the endpoint's own
 * refusal reasons per retained delivery — and without it a `latest_run` that is
 * days old reads as a suite nobody ran rather than a suite the platform stopped
 * accepting. `credential_health` covers the one failure `delivery_health`
 * structurally cannot: a 401 resolves no repository and writes no
 * `IngestRejection` row, so an auth-broken pipeline leaves every rejection
 * figure at zero. It reports the state anyway because it need not observe the
 * 401 — it owns the key row and stamped the instant the token was retired.
 *
 * A QUIET ANSWER IS A POSITIVE FINDING, and that is stated outright rather than
 * left to be inferred, on the controller's own reasoning at both sites: an agent
 * that is served `refusing: false` must be able to tell "nothing was refused"
 * from "SpecGuard does not track that", and the difference is not visible in the
 * value. A human reads the dashboard panels for this; an agent reads only what
 * this string told it to look for.
 *
 * TWO FURTHER KEYS ARE NAMED HERE FOR THE SAME REASON, both found by taking the
 * membership question as a GREP over the endpoint's top-level keys rather than
 * as a reading of this file. `api_key.last_used_at` is the claim the two health
 * blocks exist to CORRECT — it is stamped on the way in, before the payload is
 * looked at, so a repository whose every delivery is refused serves its freshest
 * timestamp beside its stalest run, and the controller answers that with
 * `acceptance_reported_by` / `rotation_reported_by` naming the keys that answer
 * what it cannot. Naming the correction and not the claim would have been half a
 * sentence. (The claim itself is served by the SINGULAR body only — the plural
 * one under `repository` omits the whole `api_key` block, the deliberate
 * omission documented at the branch above — so the correction paragraph in the
 * description says which surface the instruction applies to rather than sending
 * a plural-path reader hunting for a key that is not there.) And the truncation
 * contract, which is NOT the uniform family it looks like from the
 * key names: only eight lists have a `*_window` sibling at all, MOST lists under `latest_run`
 * carry an inline `limit` beside `rows` instead, four of those windows serve no bound of their
 * own, `rejections_window` serves a bound, an order and a population (largest-bucket-first
 * `retained_clients` beside `retained_total` — both facts about the WINDOW its list is cut from,
 * never a restatement of the page), and the lists this census found carrying
 * no bound anywhere are `credential_health.keys` and BOTH `latest_run.shards` lists (`rows`,
 * ranked slowest-first off `TestRun#shard_durations`, and `per_shard`, in delivery order off
 * `#shard_reports`), each complete by construction. So the rule is stated in the direction that
 * stays true as the endpoint grows, and whose correctness does NOT depend on that list being
 * exhaustive: a bound BESIDE a list means a page, and no bound means the whole set. Quantifying
 * over the capped cases instead — "every ranking is capped, except..." — is what put a false
 * universal here twice, because the census that produced it counted lists that HAVE a bound and
 * never asked how many have none. It sends an agent looking for a disclosure that does not exist
 * and leaves it unable to tell "complete by construction" from "silently cut", which is the exact
 * misreading the two blocks above were named to prevent.
 *
 * == `suite_size_measured`, `shard_count` and `timed_shard_count` are that rule
 * == applied a FOURTH time, to the keys that say WHETHER TWO ROWS MAY BE
 * == DIFFERENCED AT ALL
 *
 * The same argument, the same blind spot, the same remedy — and the remaining
 * unapplied case. `serialized_history_row` in `Api::V1::RepositoriesController`
 * puts all three on EVERY `history[]` row, and `suite_size_measured` is served a
 * SECOND time on `latest_run`, deliberately from the same predicate so that a
 * single response body cannot describe one row twice and disagree with itself
 * (in the unfiltered window `history[0]` IS `latest_run`). Until now this string
 * named none of the three, while selling history differencing outright: the
 * `branch` parameter below tells an agent that consecutive all-branch rows "must
 * not be differenced", which teaches the differencing and names only the one
 * hazard that happens to be expressible as a parameter.
 *
 * THEY ARE ONE BLOCK BECAUSE THEY ARE ONE QUESTION. `suite_size_measured` says
 * whether a row is a measurement at all; `shard_count` is the denominator of
 * `total_specs` (a SUM over the shards RECORDED, and what `TestRun#assembled_like?`
 * reads to decide differenceability); `timed_shard_count` is the denominator of
 * `duration_seconds` (a MAX over the shards that REPORTED, whose absence lets a
 * client report the controller's "70% speedup produced entirely by telemetry
 * loss"). An agent that differences two rows without all three gets a number
 * wearing a SHA and a timestamp that make it read as a checked fact.
 *
 * THE LAST SENTENCE OF THE DESCRIPTION WAS ALSO WRONG IN ITS REACH, not merely
 * silent. "A null is 'not measured', never zero" routes a reader to NULLNESS as
 * the measured/not-measured signal, but `TestRun#suite_size_measured?` is
 * `total_specs_count.to_i.positive?` — so a run that reported zero tests serves a
 * NON-NULL `total_specs: 0` beside `suite_size_measured: false`. A reader obeying
 * the string's own stated rule reads that row as "measured, 0 tests" where the
 * server says "not a measurement". The sentence's true content about nulls is
 * kept; what is added is the bound, that the rule does not run backwards. The
 * controller serialized the boolean rather than leaving the client to re-derive
 * it from `total_specs` precisely so the two could not drift — and this bridge's
 * silence was forcing every MCP agent into exactly that re-derivation.
 *
 * THE SCHEMA IS UNTOUCHED, for the reason stated one section up: these are
 * RESPONSE keys, not asks, and a reader must not be able to infer a flag that
 * does not exist. And NO GUARD CAN CATCH A REGRESSION OF THIS CHANGE — every
 * roster guard in `test/tools/repository-overview.test.ts` opens with
 * `inputSchema.properties` and derives its obligation from a PARAMETER, so a
 * block that adds none is invisible to them by construction, and the only other
 * check on this string is a `length >= 80` floor. That is why the reasoning is
 * recorded here at this length: this comment is the only thing standing between
 * these three keys and a silent re-wording that drops them again.
 */
const getRepositoryOverview: ToolDefinition = {
  name: "get_repository_overview",

  title: "Get SpecGuard repository overview",

  description:
    "Ask SpecGuard what a repository's test suite looks like, WITHOUT running it. Returns the " +
    "repository the configured API key resolves to, its latest CI run (total and annotated spec " +
    "counts, annotated ratio, wall-clock and per-shard cost), where that run spent its time " +
    "(heaviest spec files, heaviest directories, slowest individual examples with file and line), " +
    "which descriptions are repeated across the suite (the overcoverage ranking: one description " +
    "carried by many examples, and which files it is spread over), " +
    "which areas of the suite grew or shrank and which got slower or faster since the previous run " +
    "on the same branch — `compare_to` names another branch for that previous run to be drawn from, " +
    "which is the ask a feature branch whose CI has reported once needs (the per-area comparisons, at BOTH the example-count grain and the " +
    "runtime grain — an area where an existing spec was made slow gains no examples and appears " +
    "only in the runtime one — and how the run-wide declared-layer mix moved, `layer_run_growth` at the count grain and `layer_runtime_growth` at the time grain since the previous run, and `layer_growth` across the `branch` window), " +
    "the recent run history for growth over time, and the branches that have runs. " +
    "Everything above is answered about ONE repository, and WHICH one has two spellings: by " +
    "default it is the repository the configured sgk_… repository key resolves to, and passing " +
    "`repository` (a numeric id from `list_repositories`, or `owner/name`) instead asks about that named " +
    "repository under the agent key — one ask that changes the subject and nothing else, so " +
    "every parameter below means the same thing either way. " +
    "Pass `branch` for three more: which tests fail intermittently rather than consistently (the " +
    "cross-run flakiness ranking), which DURABLE tests cost the most wall clock across the " +
    "window (`slowest_tests`, below), and how the areas moved across the whole branch window " +
    "rather than between the last two runs. " +
    "Four of those rankings open: pass `spec_directory` to see the spec files inside one of the " +
    "heaviest directories — and, in the same answer, which of those files grew and which got " +
    "slower — `spec_file` to see the individual examples inside one of the heaviest files, " +
    "`repeated_description` to see the examples that all share one repeated description, or " +
    "`unstable_test` (alongside `branch`) to see one flaky test's outcome run by run, which is " +
    "the only way to tell a regression from genuine flakiness. " +
    "Every row of `unstable_tests.rows[]` AND of `unstable_tests.shared_description_rows[]` also " +
    "carries `declared_layers` — the sorted DISTINCT set of `@intent layer:` values that test's " +
    "examples declared anywhere in the window. `[]` means no run in the window declared one: NOT " +
    "`unreadable`, and NOT a measured `unit`. A partially annotated test lists only what was " +
    "declared, and more than one entry means the test changed layer mid-window. It is " +
    "DECLARED-ONLY — the stored column, never inferred from the spec path or `files_seen`. " +
    "`slowest_tests_window` + `slowest_tests` are the CROSS-RUN runtime ranking, a top-level " +
    "pair beside `unstable_tests`: one row per DURABLE test (a moved or renamed test keeps its " +
    "history), ranked by its window `total_seconds` descending, nulls last. It is a DIFFERENT " +
    "GRAIN from `latest_run.slowest_examples`, which is ONE run at coordinate grain " +
    "(file and line) and cannot be summed across responses without splitting a moved test in " +
    "two. BOTH are `null` without `branch` (`slowest_tests_window.grouped` says so: it is true " +
    "exactly when `slowest_tests` is non-null) — runtimes across branches are runtimes of " +
    "different code, so an unfiltered window is refused rather than answered. " +
    "`slowest_tests.state` is FOUR-WAY and only the last may be read as a result: `no_runs` " +
    "(the window is empty), `unrecorded` (the anchor run wrote no per-example rows), " +
    "`unresolved` (it wrote rows and none has been matched to a durable test yet — the " +
    "ORDINARY state for the seconds after an ingest, because identity resolution is " +
    "asynchronous) and `ranked`. Only `ranked` with `rows: []` means nothing in the suite is " +
    "slow; an empty list in any other state is work not done. `anchor_run` " +
    "(`test_run_id`, `commit_sha`, `branch`, `ingested_at`; `null` only in `no_runs`) names the " +
    "run that decided MEMBERSHIP: the candidates are the NEWEST run's slowest tests and the " +
    "window only supplies their history, so a test that ran earlier in the window but is absent " +
    "from the newest run is NOT listed. `truncated` / `unexamined_count` / `limit` disclose the " +
    "candidate cap, with `candidate_count` and the `rows` length as the operands — size the " +
    "population from those, never from `rows.length`. `recorded_count`, `unresolved_count`, " +
    "`candidate_count`, `resolved_count` and `timed_count` are `null` — NOT `0` — in every " +
    "state that returned before the read that would have produced them; a `0` is a MEASURED " +
    "zero (a window that excluded nothing). Alongside them: `recorded`, `resolved`, " +
    "`excluded_unresolved_rows`, `untimed_count`, `complete` and `run_count`. Each " +
    "`slowest_tests.rows[]` row carries `spec_identity_id` (the join key between responses), " +
    "`total_seconds` and `slowest_seconds` (`null` when nothing was timed — never a zero), " +
    "`moved` / `renamed` with their operands `files_seen` / `descriptions`, and " +
    "`declared_layers` — the sorted DISTINCT set of `@intent layer:` values that test declared " +
    "in the window; `[]` means none declared, and it is DECLARED-ONLY, never inferred from the " +
    "spec path. " +
    "Add `layer` (with `branch`) to ask for the slowest tests of ONE declared layer across the " +
    "window — `layer` narrows `slowest_tests` as well as `slowest_examples`; the window echo " +
    "is `slowest_tests_window.layer` (see `layer`). " +
    "All of those describe the repository's NEWEST run, which on a busy repository may be another " +
    "branch's: pass `commit_sha` to be answered about ONE named run instead — after pushing a " +
    "commit and waiting for CI, say — then read `run_anchor` to confirm which run you were served, " +
    "because an unknown sha falls back to the newest rather than erroring. " +
    "Pass `unannotated_examples: true` to list the individual tests carrying no `@intent` — the " +
    "examples behind the annotated ratio, which is otherwise a percentage with nothing to act on — " +
    "and, in the same answer, which AREAS of the suite carry the most of them. " +
    "HOW MUCH OF THE SUITE SPECGUARD CAN READ IS A DIFFERENT QUESTION FROM HOW MUCH IS ANNOTATED, " +
    "and `latest_run.intent_readings` answers it on every response with no flag to pass. A test " +
    "written in the ordinary `Class#method behavior` shape yields an entity, an action and a " +
    "behavior from its own description, so SpecGuard reads it even with no annotation: " +
    "`intent_readings.derived` counts those, `authored` counts the annotated ones, and `unreadable` " +
    "is the ONLY figure on this endpoint that means tests SpecGuard can say nothing about. Never " +
    "read `total_specs - annotated_specs` as that population — on a suite that has never been " +
    "annotated it is the whole suite, and almost all of it is readable. " +
    "WHICH LAYER THE SUITE DECLARES IS A THIRD, SEPARATE QUESTION, answered on every response by " +
    "`latest_run.layer_counts`, a sibling of `intent_readings`: five operands — `unit`, " +
    "`integration`, `request`, `system` and `undeclared` — that sum to `intent_readings.recorded`. " +
    "It is `null`, NOT five zeros, when the run stored no per-example rows, because a zero would " +
    "read as a measured none. The layers are DECLARED only — an `@intent` annotation said so — and " +
    "NEVER inferred from the directory path, so a test under `spec/models` that declared nothing " +
    "is `undeclared`; and `undeclared` is NOT `unreadable` (a test can be perfectly readable and " +
    "declare no layer). The operands carry no pyramid verdict; reading the mix is yours. " +
    "WHERE THE MACHINE TIME WENT BY LAYER is `latest_run.layer_durations`, a sibling of `layer_counts` " +
    "with the same five keys, each `{total_seconds, timed_count}`. `total_seconds` is `null`, NOT 0, for " +
    "a layer with no timed example, so an untimed layer is not a free one; `timed_count` (at most that " +
    "layer's `layer_counts` entry) is the real denominator for any average. The whole key is `null` when " +
    "the run stored no per-example rows. It is a SUM of example durations — machine time and NOT wall " +
    "clock — so it can exceed `duration_seconds` on a parallel or sharded run. The layer is DECLARED " +
    "only, never inferred from the path, and the operands carry no pyramid verdict. " +
    "HOW THE DECLARED-LAYER MIX MOVED SINCE THE PREVIOUS RUN is `layer_run_growth`, with its contract " +
    "block `layer_run_growth_window` — both TOP-LEVEL siblings of `directory_run_growth`, NOT inside " +
    "`latest_run` (the delta is not in `latest_run.layer_counts`). They compare the latest run with the " +
    "previous run ON THE LATEST RUN'S OWN BRANCH — `compare_to` names another branch for that previous " +
    "run to be drawn from — so no `branch` is needed, and `commit_sha` re-anchors " +
    "them with the rest of the run-grain blocks exactly as it does the area pair. `layer_run_growth` is " +
    "`null` in EVERY non-comparable state — NEVER a block of zeros, so `null` is not \"no change\" — and " +
    "`layer_run_growth_window.state` names why: `latest_unmeasured`, `previous_unmeasured`, " +
    "`assembled_differently`, `neither_recorded`, `previous_unrecorded`, `latest_unrecorded`, or " +
    "`comparable`, plus `no_latest_run` (CI never reported) and `no_previous_run` (the first run on the " +
    "branch). `layer_run_growth_window.comparable` is true exactly when `layer_run_growth` is non-null; " +
    "the window also carries `basis`, `branch`, `anchor_commit_sha` and `baseline_commit_sha`. When " +
    "comparable, `layer_run_growth` is `{layers, baseline_recorded_count, anchor_recorded_count}`, where " +
    "`layers` holds `unit`, `integration`, `request`, `system` and `undeclared`, each " +
    "`{baseline_count, anchor_count, change}`. A layer that did not move reads `change: 0` — a measured " +
    "zero, not an absence — and the five `change` values sum to `anchor_recorded_count` minus " +
    "`baseline_recorded_count`. The layers are DECLARED only, never inferred from the path, and " +
    "`undeclared` is NOT `unreadable`; the operands carry no pyramid verdict, so reading the shift is " +
    "yours. " +
    "HOW THE TIME EACH DECLARED LAYER ACCOUNTS FOR MOVED SINCE THE PREVIOUS RUN is `layer_runtime_growth`, " +
    "with its contract block `layer_runtime_growth_window` — both TOP-LEVEL siblings of " +
    "`directory_run_growth`, NOT inside `latest_run`, exactly as the count pair is. It answers \"did my " +
    "push make the request layer N seconds slower?\", which `layer_run_growth` (example counts) and " +
    "`directory_runtime_growth` (per path, not per declared layer) cannot. They compare the latest run " +
    "with the previous run ON THE LATEST RUN'S OWN BRANCH — `compare_to` names another branch for that " +
    "previous run to be drawn from — so no `branch` is needed, and `commit_sha` " +
    "re-anchors them with the rest of the run-grain blocks. `layer_runtime_growth` is `null` in EVERY " +
    "non-comparable state — NEVER a block of zeros, so `null` is not \"no change\" — and " +
    "`layer_runtime_growth_window.state` names why: the `layer_run_growth` states `latest_unmeasured`, " +
    "`previous_unmeasured`, `assembled_differently`, `neither_recorded`, `previous_unrecorded` and " +
    "`latest_unrecorded`, plus three about timing — `neither_timed`, `previous_untimed` and " +
    "`latest_untimed` (a run recorded example rows but timed none of them, so there is nothing to " +
    "subtract) — and `comparable`, `no_latest_run` (CI never reported) and `no_previous_run` (the first " +
    "run on the branch). `layer_runtime_growth_window.comparable` is true exactly when " +
    "`layer_runtime_growth` is non-null; the window also carries `basis`, `branch`, `anchor_commit_sha` " +
    "and `baseline_commit_sha`. When comparable, `layer_runtime_growth` is `{layers}`, where `layers` " +
    "holds `unit`, `integration`, `request`, `system` and `undeclared`, each `{baseline_seconds, " +
    "anchor_seconds, baseline_timed_count, anchor_timed_count, baseline_count, anchor_count, change}`. " +
    "`change` is anchor minus baseline in seconds and is `null` — NOT 0 — when either side's layer was " +
    "untimed (a layer with no timed example is not a zero-second layer, and reading it as one would " +
    "turn a telemetry gap into a speedup); a layer that was timed on both sides and did not move reads " +
    "`change: 0`, a measured zero. The `*_timed_count` fields are the denominators the seconds were " +
    "summed over. It is a SUM of machine time, NOT wall clock, so it can exceed `duration_seconds` on a " +
    "parallel or sharded run. The layers are DECLARED only, never inferred from the path, and a test " +
    "changing its declared `@intent` layer reads as one layer gaining time and another losing it; no " +
    "verdict is given on a slow layer, so reading the shift is yours. " +
    "HOW THE DECLARED-LAYER MIX MOVED ACROSS THE `branch` WINDOW is `layer_growth`, with its contract " +
    "block `layer_growth_window` — both TOP-LEVEL siblings of `directory_growth`, NOT inside `latest_run`, " +
    "and BRANCH-GATED exactly as `directory_growth` is: without `branch` both `layer_growth` is `null` and " +
    "`layer_growth_window` reads `grouped: false` with `state: null` (no query ran, and there is no " +
    "all-branches fallback). It is the window grain of `layer_run_growth`, which compares only the latest " +
    "run with the previous one and needs no branch: ask `layer_run_growth` \"what did my push change?\" and " +
    "`layer_growth` \"how has the pyramid drifted over the window?\", because one example added and one " +
    "removed per push reads ±1 per push there and is never flagged. It compares the two ENDPOINTS of the " +
    "window — `layer_growth_window.basis` is `\"two_endpoints\"` — and is NOT a series: an example added " +
    "in run 12 and removed in run 25 reads `change: 0`. The baseline is found by the same walk as " +
    "`directory_growth`, so for one window the two carry the same `baseline_commit_sha` and `runs_back`. " +
    "The window block carries `basis`, `branch_scope`, `branch`, `grouped`, `state`, `comparable`, " +
    "`anchor_commit_sha`, `baseline_commit_sha` and `runs_back`. `layer_growth` is `null` in EVERY " +
    "non-comparable state — NEVER a block of zeros, so `null` is not \"no change\" — and " +
    "`layer_growth_window.state` names why, one of eight: `anchor_unmeasured`, `no_earlier_run`, " +
    "`no_measured_baseline`, `no_comparable_composition`, `neither_recorded`, `baseline_unrecorded`, " +
    "`anchor_unrecorded` or `comparable`. `layer_growth_window.comparable` is true exactly when " +
    "`layer_growth` is non-null. When comparable, `layer_growth` is " +
    "`{layers, baseline_recorded_count, anchor_recorded_count}`, where `layers` holds `unit`, " +
    "`integration`, `request`, `system` and `undeclared`, each `{baseline_count, anchor_count, change}`. A " +
    "layer that did not move reads `change: 0` — a measured zero, not an absence — and the five `change` " +
    "values sum to `anchor_recorded_count` minus `baseline_recorded_count`. The layers are DECLARED only, " +
    "never inferred from the path, and `undeclared` is NOT `unreadable`; the operands carry no pyramid " +
    "verdict, so reading the drift is yours. " +
    "HOW THE MACHINE TIME MOVED ACROSS THE `branch` WINDOW is two more pairs, the TIME siblings of " +
    "`directory_growth` and `layer_growth`: `layer_runtime_window_growth` with its contract block " +
    "`layer_runtime_window_growth_window` (declared-layer time) and `directory_runtime_window_growth` " +
    "with its contract block `directory_runtime_window_growth_window` (per-AREA time). All four are " +
    "TOP-LEVEL siblings of `directory_growth` and `layer_growth`, NOT inside `latest_run`, and " +
    "BRANCH-GATED exactly as they are: without `branch` both growth keys are `null` and both window " +
    "blocks read `grouped: false` with `state: null` (no query ran, and there is no all-branches " +
    "fallback). They are the window grain of `layer_runtime_growth` and `directory_runtime_growth`, " +
    "which compare only the latest run with the previous one and need no branch: ask those \"did my " +
    "push make something slower?\" and these \"how has the time drifted over the window?\", because a " +
    "small slowdown and a small speedup per push cancel here and are never flagged. They compare the " +
    "two ENDPOINTS of the window — each window block's `basis` is `\"two_endpoints\"` — and are NOT a " +
    "series: a layer or area slowed in run 12 and sped up in run 25 reads `change: 0`. The baseline is " +
    "found by the same walk as `directory_growth`, so for one window all of them carry the same " +
    "`baseline_commit_sha` and `runs_back`. Each window block carries `basis`, `branch_scope`, " +
    "`branch`, `grouped`, `state`, `comparable`, `anchor_commit_sha`, `baseline_commit_sha` and " +
    "`runs_back`; `directory_runtime_window_growth_window` also carries `order` " +
    "(`abs_change_desc_nulls_last,path_asc` — an area an end did not time sorts after every timed " +
    "one), `tie_break_served` and `limit`, and echoes `layer` ONLY when `layer` was asked (that pair " +
    "is narrowed by `layer`; `layer_runtime_window_growth` is NOT). Each growth key is `null` in EVERY " +
    "non-comparable state — NEVER a block of zeros, so `null` is not \"no change\" — and the window " +
    "block's `state` names why, one of eleven: `anchor_unmeasured`, `no_earlier_run`, " +
    "`no_measured_baseline`, `no_comparable_composition`, `neither_recorded`, `baseline_unrecorded`, " +
    "`anchor_unrecorded`, `neither_timed`, `baseline_untimed`, `anchor_untimed` or `comparable` (the " +
    "three timing states mean an end recorded example rows but timed none of them, so there is " +
    "nothing to subtract). Each window block's `comparable` is true exactly when its growth key is " +
    "non-null. When comparable, `layer_runtime_window_growth` is `{layers}`, where `layers` holds " +
    "`unit`, `integration`, `request`, `system` and `undeclared`, each `{baseline_seconds, " +
    "anchor_seconds, baseline_timed_count, anchor_timed_count, baseline_count, anchor_count, change}`; " +
    "`directory_runtime_window_growth` is `{rows, directory_count, truncated, baseline_recorded_count, " +
    "anchor_recorded_count, baseline_timed_count, anchor_timed_count, limit}` (plus `layer` when " +
    "asked), `rows` being per-area operands and `change`. `change` is anchor minus baseline in seconds " +
    "and is `null` — NOT 0 — when either end was untimed (an untimed layer or area is not a " +
    "zero-second one, and reading it as one would turn a telemetry gap into a speedup); one timed on " +
    "both ends that did not move reads `change: 0`, a measured zero. The `*_timed_count` fields are " +
    "the denominators the seconds were summed over. It is a SUM of machine time, NOT wall clock, so " +
    "it can exceed `duration_seconds` on a parallel or sharded run. Layers are DECLARED only, never " +
    "inferred from the path; no verdict is given on a slow layer or area, so reading the shift is " +
    "yours. " +
    "WHICH FILES MOVED ACROSS THE `branch` WINDOW is two more pairs, the FILE grain of `directory_growth` " +
    "and `directory_runtime_window_growth`: `directory_file_growth` with its contract block " +
    "`directory_file_growth_window` (which spec files of ONE area gained or lost examples) and " +
    "`directory_runtime_window_file_growth` with its contract block " +
    "`directory_runtime_window_file_growth_window` (which of them got slower or faster). All four are " +
    "TOP-LEVEL siblings, NOT inside `latest_run`, and the two bodies are `null` unless `branch` AND " +
    "`spec_directory` are both asked (the window blocks are always present: without both they read " +
    "`grouped: false` with `state: null`, and `path` restates the ask, `null` when no area was asked; " +
    "no query ran); `layer` narrows both. They compare the two ENDPOINTS of the window — `basis` is " +
    "`\"two_endpoints\"` — and are NOT a series: a file that changed in run 12 and changed back in " +
    "run 25 reads `change: 0`, and a MOVED file reads as one removed file beside one new file. Each " +
    "window block's `state` and `comparable` are the PARENT area block's verdict, not re-derived from " +
    "the file rows — for `directory_file_growth` the eight states of `directory_growth_window` and " +
    "`layer_growth_window`, for `directory_runtime_window_file_growth` the eleven of " +
    "`directory_runtime_window_growth_window` — and each carries `path`, `order`, `tie_break_served`, " +
    "`limit` and the same `basis`, `branch_scope`, `branch`, `grouped`, `anchor_commit_sha`, " +
    "`baseline_commit_sha` and `runs_back` as the area window blocks, plus `layer` ONLY when `layer` " +
    "was asked. Each body is `null` in EVERY non-comparable state — NEVER a block of zeros. When " +
    "comparable, `directory_file_growth` is `{rows, file_count, truncated, baseline_recorded_count, " +
    "anchor_recorded_count}` (plus `layer` when asked), each row `{path, baseline_count, anchor_count, " +
    "change, moved, new_file, removed_file}`; `directory_runtime_window_file_growth` adds " +
    "`baseline_timed_count` and `anchor_timed_count` — the four denominators are the AREA's own, not " +
    "the whole run's — and its rows are `{path, baseline_seconds, anchor_seconds, change, comparable, " +
    "moved, new_file, removed_file, timing_gap}`, where `change` is `null` — NOT 0 — for a new, " +
    "removed or untimed end (the seconds are `null` for an untimed or absent end, and `timing_gap` " +
    "says both ends have the file and one reported no timing). `file_count` is the area's file total " +
    "counted BEFORE the `limit`, so `truncated` is judged against it and never against " +
    "`rows.length`. " +
    "The same " +
    "`layer_counts` rides each row of `spec_directories`, each row of `spec_files` and each row of " +
    "`repeated_descriptions` (the same five operands, DECLARED only and never inferred from the path, " +
    "measured zeros, summing to that row's `recorded_count`), the `spec_directory_files` area block " +
    "and each of its file rows, and every per-example row of `slowest_examples`, " +
    "`spec_file_examples` and `repeated_description_examples` carries `intent_layer` and " +
    "`declared_intent` (`{entity, action, behavior}` or `null`, declared only). " +
    "TWO BLOCKS COME BACK ON EVERY RESPONSE — no parameter to pass, no flag to set — and they " +
    "answer what everything above silently depends on: is SpecGuard still being fed? " +
    "`delivery_health` is why the figures may be STALE: `refusing` is a comparison of stamps, not a " +
    "live wire — true when the newest refusal is newer than the newest ACCEPTED run, and true when " +
    "nothing has ever been accepted — so read it with `last_rejection_at` and judge recency " +
    "yourself, because a repository refused once and quiet since still answers true. Each retained " +
    "rejection carries the endpoint's own reasons and, where the client reported one, the client " +
    "version that sent it, plus `served_by` — the build of the SpecGuard deployment that refused it, " +
    "stamped on the row at write time. That stamp answers a question the deployment's live version " +
    "read cannot: `get_server_version` reports which build is answering NOW, while retained " +
    "refusals outlive deploys, so for a past row the two routinely disagree — read `served_by` for " +
    "WHICH BUILD REFUSED THAT ROW, never the live route. The row's two nulls mean DIFFERENT things " +
    "and must not be read as each other: a null `reported_client` means the client sent no " +
    "`User-Agent` (the row knows, and the client said nothing); a null `served_by` means the row " +
    "carries no build identity, so the platform cannot name which build answered it — the write " +
    "path can land on that null in more than one way (for example a row retained from before the " +
    "stamp existed, a build whose VERSION file is missing or unreadable, a column stored blank), " +
    "so the null says only that no build is named, never which way it got there. " +
    "The window those rows sit in carries its own POPULATION and CLIENT COMPOSITION beside them: " +
    "`retained_total` counts every rejection the retention window still holds (up to " +
    "`retention_rows` rows) and `retained_clients` splits that total by client, largest bucket " +
    "first with alphabetical ties. `retained_total` is the WINDOW'S population, never the length " +
    "of the `rejections` array beside it — that list is capped at `limit`, and the whole point of " +
    "serving both is that they differ: a client whose refusals all sit beyond the page is named in " +
    "`retained_clients` and in no `rejections` row, which is how an upgrade-fleet question ('is it " +
    "the NEW gem or the OLD gem being refused?') gets answered off this body instead of from the " +
    "page's newest ten. A null `reported_client` inside `retained_clients` carries the row-level " +
    "meaning — the client sent no `User-Agent` — and is not the `served_by` null. " +
    "A `latest_run` from days ago beside a live rejection stream is a " +
    "suite SpecGuard STOPPED ACCEPTING, not a suite nobody ran. " +
    "`credential_health` covers the break that one structurally CANNOT see — a rejected key " +
    "resolves no repository and writes no rejection row, so an authentication-broken pipeline is " +
    "invisible to every rejection figure — by naming any key that was ROTATED and has not " +
    "authenticated since: a secret some pipeline has not picked up. " +
    "Read a quiet answer as a FINDING rather than a gap: `refusing: false` is 'nothing was refused' " +
    "and `rotated_and_unused: false` is 'no key is stranded', and neither is 'SpecGuard does not " +
    "track that'. " +
    "Do NOT read `api_key.last_used_at` as evidence anything was ACCEPTED — it is stamped on the " +
    "way in, before the payload is looked at, so a repository having every run thrown away still " +
    "reports it seconds ago; `delivery_health` answers acceptance and `credential_health` answers " +
    "rotation. That instruction is about the DEFAULT call's body: with `repository` the plural " +
    "response has NO `api_key` key at all — absent, not null, because the block describes the " +
    "credential that made the request and an agent key is not a repository key — so there is " +
    "nothing to misread there, and an absent `api_key` on that path is the surface's shape, " +
    "never a dropped block. " +
    "Where a bound sits beside a list, the list is a PAGE and not the set: `limit` next to " +
    "`rows`, or on that list's `*_window` block, which is also where the ORDER the cut was made " +
    "in is named when the list has one. What announces the cut varies too — `truncated`, " +
    "`bounded`, `returned` short of `limit`, or a `recorded_count` larger than the rows you were " +
    "served — so read the bound beside the list in front of you and never take a full-looking " +
    "ranking for the whole set. Where NO bound sits beside a list, it is everything there was: " +
    "`credential_health.keys` and both `latest_run.shards` lists are complete by construction, " +
    "which is a FINDING and not a disclosure someone forgot. " +
    "THREE MORE KEYS RIDE THE RESPONSE with no parameter to pass, and together they decide " +
    "WHETHER TWO RUNS MAY BE DIFFERENCED AT ALL — which is what the history is for. " +
    "`suite_size_measured` is served on `latest_run` AND on every `history[]` row, from the same " +
    "predicate at both sites so one run cannot disagree with itself: `false` means that run " +
    "reported NO tests, so its `total_specs` is a REPORT AND NOT A MEASUREMENT and a difference " +
    "taken against it describes the report rather than the suite. Never difference across a row " +
    "where it is false. " +
    "`shard_count` and `timed_shard_count` ride every `history[]` row and are the two " +
    "DENOMINATORS: difference `total_specs` only across rows of EQUAL `shard_count`, because that " +
    "count is a SUM over the shards RECORDED, and difference `duration_seconds` only across rows " +
    "of EQUAL `timed_shard_count`, because that figure is a MAX over the shards that REPORTED. " +
    "Ignore the second and a run whose four shards all reported, differenced against a run whose " +
    "two slowest were cancelled — identical `shard_count`, identical `suite_size_measured`, only " +
    "`timed_shard_count` differing — reads as a 70% speedup produced entirely by telemetry loss. " +
    "A half-reported run is the ORDINARY state, not an exotic one: every sharded run passes " +
    "through it while its shards are still arriving, and a job cancelled after two of four shards " +
    "leaves a half-sized row in the history permanently. " +
    "Every `history[]` row ALSO carries `layer_counts` (followed by `layer_durations`) — the same five operands " +
    "(`unit`, `integration`, `request`, `system`, `undeclared`) as `latest_run.layer_counts`, " +
    "declared only and never inferred from the path, measured zeros, or `null` (NOT five zeros) " +
    "when that run stored no per-example rows — so the history is a per-run SERIES of the " +
    "declared-layer mix, which `layer_run_growth` (latest vs previous) and `layer_growth` (two " +
    "endpoints) cannot give. It is a SUM over the shards RECORDED, so difference it only across " +
    "rows of EQUAL `shard_count`; the operands carry no verdict. " +
    "Every `history[]` row ALSO carries `layer_durations` — the same five layers as " +
    "`latest_run.layer_durations`, each `{total_seconds, timed_count}`, where `total_seconds` is `null`, " +
    "NOT 0, for a layer with no timed example and the whole key is `null` when that run stored no " +
    "per-example rows — so the history is also a per-run SERIES of machine time by declared layer, " +
    "which `layer_runtime_growth` (latest vs previous) and `layer_runtime_window_growth` (two " +
    "endpoints) cannot give. It is a SUM of example durations — machine time and NOT wall clock — so " +
    "difference it only across rows of EQUAL `shard_count` AND EQUAL `timed_shard_count`; the " +
    "operands carry no verdict. " +
    "Every `history[]` row — and `latest_run` — ALSO carries `id` (SPGD-2014): the run's numeric " +
    "primary key, the handle `remove_repository_run` consumes and the same number `POST /ingest` " +
    "answers as `test_run_id`. A commit_sha deliberately is NOT this handle: one sha can name " +
    "several runs of one repository, which is why the console anchors pages on `?run=<id>` too. " +
    "Serving it also makes `history_window.tie_break_served` honest at TRUE — the history order is " +
    "`(ingested_at, id)` DESC, and both terms now ride every row, so the array order is " +
    "reproducible from the fields the client holds instead of being the only answer. " +
    "Use it to orient in an unfamiliar suite, to find what is slow before optimising, to find " +
    "what got slower or bigger since last time, to find which tests are flaky, to find " +
    "duplicated coverage before refactoring, to see annotation coverage, or to check that what " +
    "SpecGuard holds is still being delivered before trusting any of it. " +
    "Needs SPECGUARD_ENDPOINT and SPECGUARD_API_KEY — an sgk_… repository key, which IS the " +
    "repository the default call answers about. One key of ANY kind can sit under " +
    "SPECGUARD_API_KEY — it is classified by its prefix (sgk_ → repository, sgu_ → user, " +
    "sga_ → agent) and filed into its kind's slot — but a repository-less call still needs an " +
    "sgk_… repository key there (or a `repository`): held only an agent or user key, the " +
    "default call is refused with the real cause and the `repository` remedy, never told to " +
    "set a variable or mint a key. Pass `repository` and the credential changes " +
    "with the endpoint: the call goes to GET /api/v1/repositories/:id — the plural surface, " +
    "the same overview body with every parameter above honoured identically, MINUS the " +
    "`api_key` block, which is ABSENT there rather than nulled (it describes the credential " +
    "that made the request, and no member credential is a repository key) — and it " +
    "authenticates with EITHER member credential, whichever is set: SPECGUARD_AGENT_API_KEY " +
    "(an sga_… agent key — the call then reaches only the repositories granted onto that key " +
    "at mint time; a repository outside that set answers 404, deliberately indistinguishable " +
    "from a nonexistent one) and, when that is not set, SPECGUARD_USER_API_KEY (an sgu_… key — " +
    "a PERSON key, whose accessible set is the boundary the id is resolved inside, exactly the " +
    "set `list_repositories` reports under the same key). With both set the agent key wins, so " +
    "the answer stays inside the set that key can act on. The server owns every refusal on this " +
    "path — a repository outside the presented credential's grant answers 404 there, person " +
    "and agent alike; SpecGuard refuses each credential KIND in the other's place, and the " +
    "bridge refuses only the credential-less pairing, naming both member variables in one " +
    "message. Omitting `repository` (or passing a blank) is byte-for-byte today's singular " +
    "request, so an operator who sets neither member variable never sees this half of the tool " +
    "exist. " +
    "Figures are null where CI did not report them — a null is 'not measured', never zero. That " +
    "rule is about NULLS and does not run backwards: a non-null figure is not thereby a " +
    "measurement. A run that reported zero tests serves a real `total_specs: 0` beside " +
    "`suite_size_measured: false`, so it is that boolean — never the nullness, and never a " +
    "re-derivation of your own from `total_specs` — that says whether the row measured a suite.",

  inputSchema: {
    type: "object",
    properties: {
      repository: {
        type: "string",
        description:
          "Ask about THIS repository instead of the one the configured sgk_… key resolves to — " +
          "the ask that makes the other four repositories visible to an agent holding a " +
          "single-repository key. The value is the repository's NUMERIC ID, exactly as served " +
          "in `list_repositories` entries' `id`, or its `owner/name` (`full_name`) on a deployment " +
          "that resolves it: the plural endpoint looks the repository up inside the calling key's " +
          "own read boundary. OPTIONAL when only a member key is held and it reaches ONE " +
          "repository — the bridge reads `list_repositories` itself and uses that one; if the key " +
          "reaches several, the answer lists their names and you pass one here. " +
          "The credential changes with it: the call authenticates with EITHER member credential, " +
          "whichever is set — SPECGUARD_AGENT_API_KEY (an sga_… agent key; the set of " +
          "repositories granted onto it at mint time is the boundary the id is resolved " +
          "inside, and `list_repositories` under the same key lists exactly the set that is " +
          "reachable) and, when that is not set, SPECGUARD_USER_API_KEY (an sgu_… key — a " +
          "PERSON key, whose accessible set is the boundary instead). With both set the " +
          "agent key wins, so the answer stays inside the set that key can act on. SpecGuard " +
          "refuses each credential KIND in the other's place: a repository outside the " +
          "presented credential's grant answers 404, indistinguishable from one that does " +
          "not exist — person and agent alike. " +
          "Every parameter means the same thing on either path: same ladder, same `run_anchor` " +
          "contract, same overview body with ONE difference this path owns — `api_key` is " +
          "ABSENT from the plural response, not null (the block describes the credential that " +
          "made the request, and a member-key caller — agent or person — is not a repository " +
          "key), so its absence " +
          "is the plural surface's shape, never a dropped key. " +
          "Omit it — or pass a blank — and the call is byte-for-byte the singular one: " +
          "SPECGUARD_API_KEY on GET /api/v1/repository, exactly as before this argument " +
          "existed, so an operator who sets neither member key is unaffected. One key of ANY " +
          "kind can sit under SPECGUARD_API_KEY (classified by its prefix); a singular call " +
          "needs an sgk_… key there, and with only an agent or user key held and no `repository` " +
          "named, the bridge lists the repositories that key reaches and asks about the one it " +
          "reaches — or, when it reaches several (or none), says so and lists their names.",
      },
      branch: {
        type: "string",
        description:
          "Narrow the run history to one branch, giving a real growth series instead of the " +
          "default all-branches window (whose consecutive rows are routinely different branches " +
          "and must not be differenced). Narrows `history` ONLY: `latest_run` always names the " +
          "repository's newest run, which on a busy repo may be on another branch. Use a name " +
          "from `branches`; an unknown one returns an empty history rather than an error. " +
          "With it, `history[].layer_counts` is that one branch's per-run declared-layer mix series " +
          "and `history[].layer_durations` is that one branch's per-run machine-time series. " +
          "It also UNLOCKS three blocks that read the same window and are `null` without it: " +
          "`unstable_tests` (which tests failed intermittently across the window rather than " +
          "consistently), `slowest_tests` together with its `slowest_tests_window` (which durable " +
          "tests cost the most wall clock across the window) and `directory_growth` (how each area " +
          "moved between the two ENDPOINTS of that window). Add `layer` to narrow " +
          "`slowest_tests` (and, in the same window, `unstable_tests` and `directory_growth`) to " +
          "one declared layer. " +
          "The per-area comparisons against the PREVIOUS RUN — `directory_run_growth` " +
          "and `directory_runtime_growth`, the declared-layer mix pair `layer_run_growth` / " +
          "`layer_run_growth_window`, and the declared-layer time pair `layer_runtime_growth` / " +
          "`layer_runtime_growth_window` — need no branch and take none; they scope to the latest " +
          "run's own branch by construction — `compare_to` names another branch for that previous " +
          "run to be drawn from — so a plain call already carries them. " +
          "The declared-layer mix over that same window — `layer_growth` with its contract block " +
          "`layer_growth_window` (the two ENDPOINTS of the window, like `directory_growth`) — is " +
          "UNLOCKED by `branch` in the same way and is `null` without it; it is NOT one of the " +
          "branch-free pairs above. So are the two window-grain TIME pairs " +
          "`layer_runtime_window_growth` / `layer_runtime_window_growth_window` and " +
          "`directory_runtime_window_growth` / `directory_runtime_window_growth_window` (machine " +
          "time between the window's two ENDPOINTS): `null` without `branch`, and `layer` narrows " +
          "the second pair only. So are the two window-grain FILE drill-ins " +
          "`directory_file_growth` / `directory_file_growth_window` and " +
          "`directory_runtime_window_file_growth` / `directory_runtime_window_file_growth_window` " +
          "(which files of the ONE area named by `spec_directory` moved, in count and in time): " +
          "`null` without `branch` and also without `spec_directory`, and `layer` narrows both.",
      },
      spec_directory: {
        type: "string",
        description:
          "Open ONE area of the `latest_run.spec_directories` ranking, which says where the time " +
          "went by directory but not which files inside it spent it. Use a path exactly as served " +
          "in `latest_run.spec_directories.rows[].path`. Asking populates " +
          "`latest_run.spec_directory_files` — the spec files in that one directory with their " +
          "`total_seconds`/`recorded_count`/`timed_count` and a `layer_counts` split of the declared " +
          "layers (the same five operands as `latest_run.layer_counts`), plus the AREA's own " +
          "`layer_counts`, `file_count`, " +
          "`recorded_count`, `timed_count` and the `limit` the row list was cut at (the totals " +
          "describe the whole area, not the returned page, so do not re-derive them from `rows`). " +
          "The one ask opens THREE blocks at run grain, each in its own grain: `spec_directory_files` for which " +
          "files carry the area's wall clock, `directory_run_file_growth` for which of them changed " +
          "SIZE since the previous run, and `directory_runtime_file_growth` for which of them " +
          "changed TIME. The last two are the answer to the dead end the area-grain comparisons " +
          "leave — `spec/models 412 → 459 (+47)`, but WHICH FILES did that — and they need no " +
          "second parameter. When `branch` is also asked it opens TWO more, at window grain: " +
          "`directory_file_growth` (which files gained or lost examples across the `branch` window) " +
          "and `directory_runtime_window_file_growth` (which got slower or faster across it), each " +
          "with its `_window` contract block; both bodies are `null` without `branch`. " +
          "SENT TOGETHER WITH `unannotated_examples`, it also narrows THAT worklist to this area — " +
          "its rows and its `recorded_count` both — and that block echoes the path back so you can " +
          "see which population its count is of. That is a narrowing of a block the FLAG opened, " +
          "not a fourth block this parameter opens. It narrows on the SAME equality this parameter " +
          "already uses for its own blocks — the immediate parent directory, never a prefix, so " +
          "`spec/models` does not reach `spec/models/orders`. " +
          "Omit it and all three are `null`, meaning you did not ask — an area the run recorded " +
          "nothing for is `rows: []` instead, not an error. The two growth blocks are additionally " +
          "`null` when there is no previous run to compare this one against, which is the same " +
          "'not measured' the area-grain comparisons report.",
      },
      spec_file: {
        type: "string",
        description:
          "Open ONE file of the `latest_run.spec_files` ranking, which says which files cost the " +
          "most but not which examples inside them spent it. Use a path exactly as served in " +
          "`latest_run.spec_files.rows[].path`. Asking populates " +
          "`latest_run.spec_file_examples` — up to 50 of that file's individual examples cut by " +
          "DURATION, each with `name`, `file_path`, `line_number`, `spec_file_path`, " +
          "`duration_seconds`, `outcome`, `intent_layer` and `declared_intent` (EIGHT fields), " +
          "plus the FILE's own `recorded_count` and " +
          "`timed_count` and the `limit` the row list was cut at (the totals describe the whole " +
          "file, not the returned page, so do not re-derive them from `rows`). " +
          "SENT TOGETHER WITH `unannotated_examples`, it also narrows THAT worklist to this file — " +
          "its rows and its `recorded_count` both — and that block echoes the path back so you can " +
          "see which population its count is of. " +
          "Omit it and the key is `null`, meaning you did not ask — a file that matched nothing " +
          "is `rows: []` instead, not an error: a renamed or deleted spec file and a stale " +
          "bookmark are ordinary ways to arrive.",
      },
      repeated_description: {
        type: "string",
        description:
          "Open ONE group of the `latest_run.repeated_descriptions` ranking — the overcoverage " +
          "ranking, which names descriptions carried by many examples but not WHICH examples say " +
          "the same thing. Use a description exactly as served in " +
          "`latest_run.repeated_descriptions.rows[].name`. Asking populates " +
          "`latest_run.repeated_description_examples` — up to 25 of that group's members, each " +
          "with `name`, `file_path`, `line_number`, `spec_file_path`, `duration_seconds`, " +
          "`outcome`, `intent_layer` and `declared_intent` (EIGHT fields), plus the GROUP's own `recorded_count` and `timed_count` and the `limit` " +
          "the row list was cut at (the totals describe the whole group, not the returned page, " +
          "so do not re-derive them from `rows`). This is the ONLY way to reach a group's " +
          "members: `slowest_examples` is the run-wide top ten and rarely contains them, and " +
          "`spec_file` over each path in `files_seen` cuts each file by duration with no " +
          "guarantee the group's members survive. " +
          "Omit it and the key is `null`, meaning you did not ask — a description that matched " +
          "nothing is `rows: []` instead, not an error: a test renamed since and an edited " +
          "description are ordinary ways to arrive.",
      },
      unstable_test: {
        type: "string",
        description:
          "Open ONE row of the `unstable_tests` ranking — the cross-run flakiness ranking, which " +
          "counts how often a test failed across the window but not WHEN. Use a description " +
          "exactly as served in `unstable_tests.rows[].name`. Asking populates " +
          "`unstable_tests.unstable_test_runs` — that description's rows run by run in window " +
          "order, NEWEST RUN FIRST, up to 200, each with `test_run_id`, `commit_sha`, `branch`, " +
          "`ingested_at`, `outcome`, `duration_seconds`, `spec_file_path` and `line_number`, " +
          "plus the DESCRIPTION's own `recorded_count`, `reported_outcome_count`, " +
          "`unreported_outcome_count`, the window's `run_count` and the `limit` the row list was " +
          "cut at (the totals describe the whole window, not the returned page, so do not " +
          "re-derive them from `rows`). " +
          "This is the ONLY way to tell a regression from genuine flakiness: `run_count: 30`, " +
          "`failed_run_count: 4`, `outcome_words: [\"failed\", \"passed\"]` are IDENTICAL for " +
          "failures in runs 27–30 — a regression, so find the commit — and failures in runs 3, " +
          "11, 19 and 26 — flakiness, where there is no culprit commit. The sequence is not " +
          "derivable from anything else served: `history` has no per-test grain, and " +
          "`spec_file_examples`/`repeated_description_examples` carry `outcome` for the latest " +
          "run only. " +
          "MIND THE DIRECTION when you read those positions: element 0 is the MOST RECENT run in " +
          "the window, so the run a failure STARTED at is the LAST row of the leading failed " +
          "block, not the first. Read front-to-back as run 1 onwards and the regression above " +
          "looks like a flake that was fixed — the exact inversion, with no error to signal it. " +
          "The 200 cap drops the OLDEST rows for the same reason. Read the run off each row's " +
          "`commit_sha`/`test_run_id`, never off its index: a run that recorded nothing under " +
          "the description contributes no row and a description carried by two examples in one " +
          "run contributes two, so `rows` is not one entry per run. " +
          "These drill-in rows do NOT carry a layer: read `declared_layers` off the ranking row " +
          "(`unstable_tests.rows[]`), not here. " +
          "`branch` IS REQUIRED WITH IT, unlike every other argument here: `unstable_tests` is " +
          "served only for a branch-narrowed window, so this parameter sent alone leaves the " +
          "whole containing block `null` and there is nothing to drill into — not an empty " +
          "`rows: []`, no block at all. " +
          "Omit it and the key is `null`, meaning you did not ask — a description the window " +
          "recorded nothing for is `rows: []` instead, not an error: identity here is semantic, " +
          "so a renamed test starts a NEW history and a stale bookmark is an ordinary way to " +
          "arrive.",
      },
      commit_sha: {
        type: "string",
        description:
          "Anchor the whole answer on ONE run, naming it by commit sha. This is a DIFFERENT KIND " +
          "OF ASK from every other argument here: the drill-in arguments narrow what is served ABOUT a run " +
          "that was already chosen for you, and this one CHOOSES THAT RUN. `branch` asks about a " +
          "SERIES; this asks WHICH RUN. Use a sha exactly as served in " +
          "`latest_run.commit_sha`, `history[].commit_sha` or " +
          "`unstable_tests.unstable_test_runs.rows[].commit_sha`. " +
          "A SHA NAMES ONLY THE NEWEST RUN OF ITSELF: `test_runs` carries no uniqueness on " +
          "`commit_sha`, so a CI re-run of one commit is a SECOND row and this ask always " +
          "answers that newest row — the older row of a re-run pair is reachable only by id, " +
          "through `run_id` (SPGD-2018), fed from `latest_run.id` or `history[].id`. " +
          "Everything at run grain re-anchors together: `latest_run` and its five rollups, the " +
          "five RUN-GRAIN drill-ins (`spec_directory_files`, `spec_file_examples`, " +
          "`repeated_description_examples`, `unannotated_examples` and `slowest_examples` — the " +
          "block `layer` narrows), `shards`, both per-area growth windows and `previous_test_run`. " +
          "The window-grain narrowing `layer` also applies to `slowest_tests` (with `branch`) does " +
          "NOT move with it: that ranking is read over the branch window, anchored on its own " +
          "newest run. " +
          "`unstable_test_runs` is the one drill-in that does NOT move with " +
          "it: it is read over the branch window rather than off the anchored run, so sending " +
          "this with `unstable_test` still gives you that test across the whole window. " +
          "Use it when you need to be answered about a SPECIFIC run rather than whatever is " +
          "newest — after pushing a commit and waiting for CI, say, on a repository where anything " +
          "else may have pushed in between: `latest_run` otherwise names the repository's newest " +
          "run, which may be another branch's, with no error and no signal that you were answered " +
          "about someone else's commit. " +
          "`history` DOES NOT MOVE WITH IT. It stays the repository's recent runs, newest first, " +
          "narrowed only by `branch` — so the `history[0] == latest_run` identity that holds on a " +
          "default call is NOT expected to hold here: naming an older run makes `latest_run` a row " +
          "from the middle of `history`, or from behind its bound entirely. That is the contract, " +
          "not a bug. A client that needs the identity back omits this parameter. " +
          "AN UNKNOWN SHA DOES NOT ERROR — IT FALLS BACK AND SAYS SO, so read `run_anchor` rather " +
          "than trusting the shape of a successful response. A stale bookmark, a pruned run and a " +
          "commit whose CI never reported are ordinary ways to arrive, and all three are served " +
          "the repository's newest run with `source: \"requested\"`, `resolved: false` and the " +
          "raw ask echoed in `requested_commit_sha` — while `run_anchor.commit_sha`/`branch` name " +
          "the run ACTUALLY SERVED and will not equal what you asked for. THAT INEQUALITY IS THE " +
          "ONLY SIGNAL: check `run_anchor.resolved` before believing the run-grain blocks are " +
          "about your commit. `resolved` is false in exactly one case — you named a sha and are " +
          "not being served it — so it is `true` on a plain call, where there was no ask to fail. " +
          "Omit it and `run_anchor` reads `source: \"default\"`, `requested_commit_sha: null`. " +
          "A blank value — or `null` — is treated as NO ASK AT ALL rather than an error, but a " +
          "value of the WRONG TYPE (a number or an array, say) IS REFUSED BY NAME " +
          "(\"`commit_sha` must be a string.\") before any request is made — so send a " +
          "numeric-looking short sha such as `1234567` as a string, not as a number. No hex or " +
          "length checking is done: `commit_sha` is a plain string column written from whatever " +
          "CI reported, so short and long forms both work — pass the sha back exactly as it was " +
          "served.",
      },
      run_id: {
        type: "string",
        description:
          "Anchor the whole answer on ONE run, naming it by its id — the handle `commit_sha` " +
          "cannot give you on a repository that RE-RAN a commit. THE ID IS THE DURABLE HANDLE: " +
          "take it from `latest_run.id`, from `history[].id`, or from the `test_run_id` the " +
          "ingest answered — the same number `remove_repository_run` deletes. " +
          "`commit_sha` NAMES ONLY THE NEWEST RUN OF A SHA: `test_runs` carries no uniqueness " +
          "on `commit_sha`, so a CI re-run of one commit is a SECOND row, and every " +
          "sha-asked body describes that newest row. The older row of a re-run pair is " +
          "readable by id alone — pass THIS when you need the run `run_anchor` resolved to " +
          "but `latest_run.id` does not name it, and before deciding a run is junk enough " +
          "for `remove_repository_run`, read it first: inspect by id, then delete by id. " +
          "Everything at run grain re-anchors exactly as it does under `commit_sha`: " +
          "`latest_run` and its five rollups, the five RUN-GRAIN drill-ins " +
          "(`spec_directory_files`, `spec_file_examples`, `repeated_description_examples`, " +
          "`unannotated_examples` and `slowest_examples` — the block `layer` narrows), " +
          "`shards`, both per-area growth windows and `previous_test_run`. " +
          "`history` DOES NOT MOVE WITH IT — it stays the recent runs, newest first, so the " +
          "`history[0] == latest_run` identity that holds on a default call is NOT expected " +
          "to hold here either — and `unstable_test_runs` stays read over the branch window, " +
          "not off the anchored run, exactly as under `commit_sha`. " +
          "A MISSED ID DOES NOT ERROR — IT FALLS BACK AND SAYS SO. An unknown id, a deleted " +
          "run, an id from before a re-ingest and ANOTHER REPOSITORY'S id (the lookup is " +
          "scoped to the repository, so a foreign id behaves like an unknown one and leaks " +
          "nothing) are all served the repository's newest run with " +
          "`run_anchor.source: \"requested\"`, `resolved: false` and the raw ask echoed in " +
          "`run_anchor.requested_run_id` (a key appended last, null when not asked), beside " +
          "`requested_commit_sha`. Check `run_anchor.resolved` before believing the run-grain " +
          "blocks are about your run. " +
          "RUN BEATS SHA when both are sent: the id wins and the sha ask is not consulted — " +
          "read both echoes on `run_anchor` to see which ask was honoured. " +
          "Send the id as a STRING (\"42\", not 42): a wrong-typed value is refused by name " +
          "before any request is made, and a blank one is treated as no ask. Like " +
          "`commit_sha`, the value is forwarded unvalidated — digits, zero, a sign, a NUL and " +
          "an over-bigint value are the SERVER's no ask, answered byte-identical to the " +
          "un-asked body, never this bridge's opinion to pre-empt.",
      },
      runs_before: {
        type: "string",
        description:
          "Page `history` PAST its cap with a keyset cursor (SPGD-2020). `history` is a hard-capped " +
          "window — the newest 10 runs, or the newest 30 of ONE branch under `branch` — so a run " +
          "older than that is unnameable without this: you cannot pass its id to `run_id` to " +
          "inspect it or to `remove_repository_run` to delete it. TO CONTINUE, pass " +
          "`history_window.next_runs_before` back here: it is the id of the OLDEST row of the page " +
          "you just read (`null` when that page was not full, i.e. the series is exhausted), and " +
          "the answer is the runs STRICTLY OLDER than it on the same order, none repeated and " +
          "none skipped even when two runs share an ingest instant. Walking `next_runs_before` " +
          "until it is `null` lists every run exactly once; `history_window.total_count` is the " +
          "number of runs in the same scope (the repository, or the branch under `branch`) so you " +
          "can size the walk first. `history[].id` is the handle `run_id` and " +
          "`remove_repository_run` take. It composes with `branch`: `branch` + `runs_before` pages " +
          "ONE branch's series past its 30-run cap. " +
          "THE CURSOR MOVES `history` ONLY. `latest_run`, every run-grain block and the " +
          "window-grain blocks (`unstable_tests`, `directory_growth`, the `layer_*` window pair, " +
          "`slowest_tests`) keep reading the NEWEST runs, so a paged body is never a mix of " +
          "anchors — `history_window.window_blocks_anchor` says `newest_runs`. " +
          "A MISSED CURSOR DOES NOT ERROR — IT FALLS BACK AND SAYS SO: an unknown id, a deleted " +
          "run or ANOTHER REPOSITORY'S id (the lookup is repository-scoped, so a foreign id " +
          "leaks nothing) serves the unfiltered newest window with `history_window.before: null`, " +
          "the guarded ask echoed in `history_window.requested_runs_before` and " +
          "`history_window.runs_before_resolved` as `false` — check it before believing a page is the " +
          "one you asked for (it is `true` when no cursor was asked). " +
          "Send the id as a STRING (\"42\", not 42): a wrong-typed value is refused by name " +
          "before any request is made, and a blank one is treated as no ask. The value is " +
          "forwarded unvalidated — a digits-only id within the bigint range is the honest shape " +
          "and every other (`[]`, `abc`, `0`, a sign, a NUL, over-bigint) is the SERVER's no ask, " +
          "answered with `requested_runs_before: null`, never this bridge's opinion to pre-empt.",
      },
      compare_to: {
        type: "string",
        description:
          "Measure the six run-pair growth blocks against a branch you NAME, instead of the anchored " +
          "run's same-branch predecessor. THIS RE-POINTS THE BASELINE, NOT THE ANCHOR: `commit_sha` " +
          "picks the run this body DESCRIBES, and this one names the branch the run-pair figures " +
          "measure that run AGAINST — with `compare_to=main`, each of the blocks below compares " +
          "against the newest run on `main` AT OR BEFORE the anchored run. This is what a PR branch " +
          "whose CI has reported once needs: it has no same-branch predecessor, so every " +
          "\"since the previous run\" figure would otherwise read `no_previous_run` on a first run, " +
          "and this is the explicit \"vs main\" ask that fixes it — the newest run on the named " +
          "branch at or before the anchored run REPLACES the predecessor the ask would otherwise " +
          "have drawn. " +
          "It re-points ALL SIX at once, and `previous_test_run` with them — `layer_run_growth`, " +
          "`layer_runtime_growth`, `directory_run_growth`, `directory_runtime_growth`, " +
          "`directory_run_file_growth`, `directory_runtime_file_growth`, and the `*_window` contract " +
          "block beside each. " +
          "It COMPOSES with the run pickers: the anchored run stays exactly what `commit_sha` or " +
          "`run_id` picked (or the repository's newest), and the baseline is the named branch AS OF THAT RUN — a " +
          "newer run on the named branch is excluded, so a `main` run landed after your PR commit " +
          "does not contaminate the pair. " +
          "Under an HONOURED ask the six `*_window` blocks flip `basis` to `named_branch_baseline` " +
          "and gain two keys, appended last: `baseline_branch` names the branch the baseline run " +
          "was drawn from — the ask verbatim, since the lookup resolves only ON that branch or " +
          "finds nothing — and `requested_compare_to` echoes the raw ask, so you can see the " +
          "parameter you sent was seen, honoured or missed. READ THE PAIR, because `branch` inside " +
          "a window block still names the ANCHOR run's branch: under an honoured ask the two shas " +
          "name runs of DIFFERENT branches, and `basis` is the one token that separates a " +
          "cross-branch figure from a same-branch one — never mistake a cross-branch comparison " +
          "for a same-branch one by reading `branch` alone. " +
          "A MISSED ask — the named branch has no run at or before the anchored run — serves " +
          "`baseline_unavailable` as the `state` of those same window blocks, with `comparable: false`, " +
          "`baseline_commit_sha: null` and the raw ask still echoed. There is NO FALLBACK to the " +
          "same-branch predecessor, even when one exists and would have been comparable: silently " +
          "measuring against a different branch than the ask names is the one falsehood this " +
          "parameter must never produce — the miss is stated, and `requested_compare_to` is what " +
          "distinguishes it from the same-branch `no_previous_run` it resembles. " +
          "A SAME-BRANCH ask is identical to no ask — absorbed completely, byte-for-byte the " +
          "un-asked response — which is why the value is forwarded unvalidated, exactly like " +
          "`layer`: the server reads every malformed shape and every same-branch value as no ask " +
          "and never answers 400, so a check here would only add a second, divergent opinion about " +
          "what a branch name looks like. A blank value sends nothing, like every other argument " +
          "here. " +
          "NOT RE-POINTED: the `?branch=` window blocks — `directory_growth`, `layer_growth` and " +
          "the other window pairs — read the shared branch-window walk and compare the window's " +
          "two ENDPOINTS; this ask names a run-pair baseline and touches none of them.",
      },
      unannotated_examples: {
        type: "boolean",
        description:
          "Open a run's UNANNOTATED examples — the individual tests behind `latest_run`'s " +
          "`total_specs` MINUS `annotated_specs`. Every other population this endpoint reports " +
          "can be walked down to the examples it counts; annotation coverage was the exception, so " +
          "`annotated_ratio` told you how far you had to go and not one test to annotate. " +
          "UNANNOTATED IS NOT THE SAME AS UNREADABLE, and this block reports both. Every row here " +
          "lacks an `@intent`, which is exact — and most of them SpecGuard READS anyway, from the " +
          "test's own description. Each row carries `reading` (`\"derived\"` or `\"unreadable\"`) and " +
          "`derived_intent` (the `entity`/`action`/`behavior` it got, or `null`), and the block " +
          "carries `derived_count` and `unreadable_count` beside `recorded_count`. Only " +
          "`unreadable_count` is a count of tests SpecGuard can say nothing about; treat the rest " +
          "as annotation debt, not as blindness. THE UNREADABLE ROWS COME FIRST in the list, ahead " +
          "of the derived ones, so the cap cannot hide them. " +
          "A derived reading is WEAKER than an authored one and must never be presented as " +
          "equivalent: it carries no preconditions, its behavior is prose somebody wrote for a test " +
          "runner's output rather than a declared statement of what the test is for, and its layer " +
          "is inferred from the directory rather than declared — which is why `derived_intent` " +
          "carries no `layer` key at all. " +
          "THIS ONE IS A FLAG, NOT A NAME — the only argument here that takes `true` rather than a " +
          "value. The others open the rows behind a LINE of a ranking and so carry that line's key; " +
          "this opens a POPULATION, which is a subtraction on the run and has no line to name. " +
          "WHICH population is still yours to choose, with parameters you already have: sent ALONE " +
          "the flag opens the WHOLE RUN, and sent TOGETHER WITH `spec_file` or `spec_directory` it " +
          "narrows to that file, that area, or — when both ride along — the AND of the two. Four " +
          "shapes from one flag. Those two keep opening their own blocks as well; narrowing this " +
          "one is additional, not instead. " +
          "Asking populates `latest_run.unannotated_examples` — up to 100 of the unannotated " +
          "examples OF WHATEVER YOU ASKED FOR, each with `name`, `file_path`, `line_number` and " +
          "`spec_file_path`, `reading` and `derived_intent` (SIX fields: no `duration_seconds`, no " +
          "`outcome` and no `intent_layer`, unlike the per-example drill-ins above, which carry " +
          "EIGHT), plus that same population's own " +
          "`recorded_count`, `derived_count` and `unreadable_count`, the " +
          "`limit` the row list was cut at, and `spec_file`/`spec_directory` ECHOED BACK as the " +
          "server READ them — `null` for each one you did not send. " +
          "READ THE ECHO BEFORE YOU READ THE COUNT. `unannotated_examples.recorded_count` — the " +
          "WORKLIST's count, and only that one; the map below deliberately does not narrow — is " +
          "the one figure here you would reconcile against `total_specs - annotated_specs`, and " +
          "it counts the NARROWED population whenever either echo is non-null — so that " +
          "reconciliation is expected to hold only when both echoes are `null`. The echo is what " +
          "tells the two cases apart, which is why the server sends it. " +
          "Do not re-derive `recorded_count` from `rows` in either case. Un-narrowed, this " +
          "population is routinely the entire run — a repository that has just installed the gem " +
          "has every test in it — so the cap is the normal case rather than the exotic one; a " +
          "narrowed ask is cut at the same 100. " +
          "THE ONE ASK OPENS TWO BLOCKS — three under a directory-only narrowing, see the FILES " +
          "RUNG below — each in its own grain: `latest_run.unannotated_examples` " +
          "for WHICH TESTS to go and annotate, and `latest_run.unannotated_directories` for WHERE " +
          "THE DEBT IS — one run's annotation debt rolled up by code AREA, which is what you pick " +
          "the next `spec_directory` narrowing FROM. Both come from this ONE flag: there is no " +
          "second parameter to send and no new value. " +
          "The map's rows carry `path`, `unannotated_count`, the `recorded_count` that area was " +
          "counted against, and the same three-way split as the worklist — `authored_count`, " +
          "`derived_count` and `unreadable_count`, which sum to `recorded_count` while the last two " +
          "sum to `unannotated_count` (the operands, never a fraction), plus `directory_count` — EVERY area " +
          "the run touched, not every area with debt, and not `rows.size` — and its OWN `limit`, " +
          "which is 10 and NOT the worklist's 100. Two caps under one ask, and the difference is " +
          "the kind of list: 100 caps a WORKLIST to work through, 10 caps a RANKING to pick from. " +
          "The orders differ for the same reason — the worklist is file-navigable, the map is " +
          "ranked `unreadable_count` DESC, then `unannotated_count` DESC, with `path` as a tiebreak " +
          "only — the areas SpecGuard cannot read lead, because a ten-row ranking led by debt on an " +
          "unannotated suite is a ranking by area SIZE and the dark corners never surface. A fully-annotated area " +
          "is a real ROW with `unannotated_count: 0`, never an omission. Those rows sort last " +
          "COLLECTIVELY, so on a run with more areas than the cap they are cut and never seen, " +
          "but on a run inside the cap they ARE LISTED and listed is correct. So `rows.size` is " +
          "not a count of areas WITH debt — read each row's `unannotated_count`. " +
          "THE FILES RUNG, AND THE THIRD BLOCK THE ASK OPENS UNDER A DIRECTORY-ONLY NARROWING: " +
          "when `spec_directory` is sent and `spec_file` is NOT, the same flag also serves " +
          "`latest_run.unannotated_files` — the files of THAT AREA carrying the debt, the rung " +
          "between the map above and the worklist above it. Each row carries the map row's own six " +
          "operands (`path`, `unannotated_count`, `recorded_count`, `authored_count`, " +
          "`derived_count`, `unreadable_count`), ranked like the map — `unreadable_count` DESC, " +
          "then `unannotated_count` DESC, `path` ASC, the dark files leading — beside " +
          "`file_count`, which counts the files of the area CARRYING DEBT (the read's " +
          "post-HAVING window, not the area's every file — that figure is `spec_directory_files`'s), " +
          "so `file_count > rows.length` is the truncation test, and its own `limit` of 10, with " +
          "the ask echoed in `spec_directory`. A file ask keeps the key `null` — the narrowed " +
          "worklist is already exactly the rows this list would name — and so does no directory " +
          "ask; EVERY OTHER ANSWER IS A PRESENT BLOCK: an unknown area, a fully-annotated one and " +
          "a run that recorded no rows all read `rows: []` with `file_count: 0`, never the map's " +
          "`null`, which is reserved for \"no per-area grain to rank\" and has no equivalent on " +
          "an area-narrowed worklist. It ignores `layer` like the other two. " +
          "THE TWO BLOCKS DISAGREE IN TWO PLACES, ON PURPOSE — do not reconcile them by " +
          "arithmetic. " +
          "(1) SCOPE: `spec_file`/`spec_directory` narrow the WORKLIST and its `recorded_count`, " +
          "and the MAP stays WHOLE-RUN under both. So under a narrowing " +
          "`unannotated_examples.recorded_count` is NOT the sum of " +
          "`unannotated_directories.rows[].unannotated_count`, and NEITHER IS WRONG: one counts " +
          "the area or file you named, the other ranks the whole run. The map is whole-run by " +
          "design because it is what you choose a narrowing FROM — narrowed to the area you had " +
          "already picked it would answer nothing. The sum is short of the run's total whenever " +
          "`directory_count > rows.size` besides, narrowing or not. " +
          "(2) NULL VERSUS EMPTY: on a run that recorded no per-example rows at all, with the flag " +
          "sent, `unannotated_examples` is a PRESENT block with `rows: []` and `recorded_count: 0` " +
          "while `unannotated_directories` is `null`. That is a signal, not an inconsistency — " +
          "`recorded_count: 0` on the worklist means BOTH \"fully annotated\" and \"recorded " +
          "nothing\", and the map is how you tell them apart: a present map beside that zero means " +
          "the zero is the SUCCESS state, a `null` map means the run recorded nothing and the zero " +
          "is an ABSENCE of data. " +
          "ALL THREE BLOCKS ARE AT RUN GRAIN, so each MOVES WITH `commit_sha` like everything else " +
          "under `latest_run`, unlike `unstable_test` which does not. " +
          "A FULLY-ANNOTATED RUN IS NOT AN ERROR AND NOT A `null`: the worklist answers 200 with " +
          "`rows: []` and `recorded_count: 0`, because that is the state the metric exists to " +
          "reach — so a repository walked to completion shows the block EMPTY rather than gone. " +
          "A narrowing that matched nothing reads the SAME way and is never a 404: an unknown or " +
          "renamed path, a file that is already fully annotated, and a contradictory file-and-area " +
          "pair all answer `rows: []` with both narrowings echoed, which is an empty intersection " +
          "rather than a dropped parameter. " +
          "Omit the flag and BOTH keys are `null`, meaning you did not ask. `false` means the " +
          "same as omitting it and sends nothing at all: declining is not sending, which is how " +
          "every other argument here is declined too — none of them has an \"off\" value.",
      },
      layer: {
        type: "string",
        description:
          "Narrow to one DECLARED test layer. It narrows several blocks, at two different " +
          "grains, and each narrowed block echoes `layer` on its own block (the key is ABSENT " +
          "when a layer was not asked or is malformed). " +
          "RUN GRAIN — these move with `commit_sha`: `latest_run.slowest_examples` (echoed as " +
          "`slowest_examples.layer`), `spec_files`, `spec_directories` (both ranked by that " +
          "layer's time), `repeated_descriptions` and `repeated_description_examples` " +
          "(descriptions repeated WITHIN the layer), `spec_file_examples` and " +
          "`spec_directory_files` (the latter adds a `layer-empty` state), and the previous-run " +
          "area-growth blocks `directory_run_growth` (echoed as `directory_run_growth.layer` and " +
          "`directory_run_growth_window.layer`) and `directory_runtime_growth` (echoed as " +
          "`directory_runtime_growth.layer` and `directory_runtime_growth_window.layer`) plus, when " +
          "`spec_directory` is also asked, the file-growth drill-ins `directory_run_file_growth` " +
          "(`directory_run_file_growth.layer` / `directory_run_file_growth_window.layer`) and " +
          "`directory_runtime_file_growth` (`directory_runtime_file_growth.layer` / " +
          "`directory_runtime_file_growth_window.layer`). " +
          "The four growth blocks need no `branch` (they compare the latest run with the previous " +
          "run on its own branch — `compare_to` re-points that previous run at a named branch) and move " +
          "with `commit_sha`; every area count and every time sum " +
          "in them is THAT layer's, not the area's whole population. A layer empty in both runs " +
          "stays comparable with no rows; a layer empty in only one run reads as a new or removed " +
          "area. A layer with no rows answers `rows: []` with the block still present. " +
          "WINDOW GRAIN — these work ONLY when `branch` is also asked (without it each is `null`) " +
          "and each does NOT move with `commit_sha`: the cross-run `slowest_tests` ranking (echoed as " +
          "`slowest_tests_window.layer`) and `unstable_tests` (echoed as " +
          "`unstable_tests_window.layer`; the candidate step is the tests that FAILED in a " +
          "layer example, while each row's history stays whole) and `directory_growth` (the " +
          "per-area movement between the two ENDPOINTS of the window, narrowed to the layer's " +
          "examples; echoed as `directory_growth.layer` and `directory_growth_window.layer`) and " +
          "`directory_runtime_window_growth` (the per-area TIME movement between the same two " +
          "ENDPOINTS, narrowed to the layer's examples; echoed as " +
          "`directory_runtime_window_growth.layer` and `directory_runtime_window_growth_window.layer`) " +
          "and, when `spec_directory` is also asked, the window file drill-ins `directory_file_growth` " +
          "(`directory_file_growth.layer` / `directory_file_growth_window.layer`) and " +
          "`directory_runtime_window_file_growth` (`directory_runtime_window_file_growth.layer` / " +
          "`directory_runtime_window_file_growth_window.layer`). " +
          "`layer_runtime_window_growth` is NOT narrowed — it already splits time BY declared layer, " +
          "so it ignores `layer`. " +
          "On `slowest_tests` the CANDIDATE step is narrowed (a test is a candidate only if it " +
          "has at least one anchor-run example in the layer), while each row's totals stay the " +
          "whole durable test's — so a row's `declared_layers` may list several layers, not just " +
          "the one you asked for. `resolved_count`, `candidate_count`, `timed_count` and " +
          "`untimed_count` become the layer's anchor-run figures, while `recorded_count` and " +
          "`unresolved_count` stay WHOLE-RUN. A layer the anchor run never declared answers " +
          "`state: \"ranked\"` with `rows: []`: that is NOT \"nothing is slow\", it is " +
          "\"nothing in that layer\". " +
          "NOT narrowed: the annotation blocks — `unannotated_examples`, `unannotated_directories` " +
          "and `unannotated_files` — ignore `layer`. " +
          "Use it after `latest_run.layer_durations` shows one layer holding most of the machine " +
          "time (say `request`) and you need to know WHICH tests — in this run, or (with " +
          "`branch`) across the window. Values: `unit`, `integration`, `request`, `system` or " +
          "`undeclared` (a test that declared no layer). Any other value is read by the server " +
          "as NO ASK — never a 400 or 404 — so it is forwarded unvalidated and a typo silently " +
          "returns the un-narrowed ranking: check that the per-block echoes come back — " +
          "`slowest_examples.layer` (and the same `layer` key on each other run-grain block you " +
          "read, such as the growth echoes above) and, " +
          "when `branch` was asked, `slowest_tests_window.layer`, `unstable_tests_window.layer`, " +
          "`directory_growth.layer`, `directory_growth_window.layer`, " +
          "`directory_runtime_window_growth.layer` and `directory_runtime_window_growth_window.layer`. " +
          "Each echo is present ONLY when a layer was asked and well-formed (the key is ABSENT " +
          "otherwise, and the window-grain echoes are also ABSENT whenever `branch` was not " +
          "asked). With a layer asked, on `slowest_examples` `recorded_count`, `timed_count` and " +
          "`reported_outcome_count` are that LAYER's own counts (`recorded_count` equals " +
          "`layer_counts[layer]`, `timed_count` equals `layer_durations[layer].timed_count`), " +
          "not the run's. A layer with no examples answers `rows: []` and `recorded_count: 0`, " +
          "while `slowest_examples: null` still means the run recorded nothing at all. Layers " +
          "are DECLARED only (an `@intent` annotation said so), never inferred from the file " +
          "path. A blank value sends nothing.",
      },
    },
    additionalProperties: false,
  },

  async run(args, context): Promise<ToolResult> {
    // Argument shape is checked before any config is resolved — the order every
    // tool here keeps, so a wrong-typed argument is the agent's own fixable
    // mistake even on a server with no credentials at all.
    const repository = optionalString(args["repository"], "repository");
    const branch = optionalString(args["branch"], "branch");
    const specDirectory = optionalString(args["spec_directory"], "spec_directory");
    const specFile = optionalString(args["spec_file"], "spec_file");
    const repeatedDescription = optionalString(
      args["repeated_description"],
      "repeated_description",
    );
    const unstableTest = optionalString(args["unstable_test"], "unstable_test");
    const commitSha = optionalString(args["commit_sha"], "commit_sha");
    // Forwarded UNVALIDATED, deliberately, exactly like `compare_to` and
    // `layer`: digits-only IS the honest shape server-side and every other
    // shape (`?run[]=…`, `0`, `abc`, NUL, over-bigint) is absorbed as no ask —
    // never a 400/404 — so a client-side opinion here could only be a second,
    // divergent answer to "what does a run id look like". SPGD-2018 names this
    // the row-level run ask; see this file's header.
    const runId = optionalString(args["run_id"], "run_id");
    // Forwarded UNVALIDATED, deliberately, for the same reason as `run_id`:
    // digits-only is the server's honest shape and every other shape is its
    // no ask (never a 400/404). SPGD-2020 names this the keyset cursor of the
    // `history` array; it moves `history` ONLY — see this file's header.
    const runsBefore = optionalString(args["runs_before"], "runs_before");
    // Forwarded UNVALIDATED, deliberately, exactly like `layer`: a same-branch
    // ask, a blank one and every malformed shape (`?compare_to[]=…`, hash
    // shapes, NUL) are absorbed by the server as no ask — never a 400/404 — so
    // any client-side opinion here would only be a second, divergent answer to
    // "what does a branch name look like". SPGD-2009 names this the baseline of
    // every run-pair growth block; see this file's header.
    const compareTo = optionalString(args["compare_to"], "compare_to");
    // Forwarded UNVALIDATED, deliberately: the server reads any value outside
    // the five declared layers as no ask (never a 400/404), so an enum check
    // here would only add a second, divergent opinion about what is valid.
    const layer = optionalString(args["layer"], "layer");
    // A BOOLEAN, and deliberately not stringified below. The server reads only
    // whether the key is PRESENT — `?unannotated_examples=false` opens the block
    // exactly as `=true` does — and `getJson` omits only `undefined`, so sending
    // `String(false)` would open a hundred-row block for the one caller who
    // asked explicitly for it not to be. See this file's header.
    const unannotatedExamples = optionalBoolean(
      args["unannotated_examples"],
      "unannotated_examples",
    );
    // WHICH ENDPOINT AND WHICH CREDENTIAL is decided once, from the one ask:
    // `repository` present means the plural surface under either member
    // credential (the SPGD-1106 widening; the route has served both since
    // SPGD-952), absent means the singular surface under the `sgk_` slot —
    // byte-for-byte the request this tool made before the argument existed.
    // The two travel as one branch point through `repositoryTarget`
    // (`../support/specguard-api.js`) rather than spread across the call
    // below, so the pair (path, credential) cannot be mixed: either mixed
    // pairing is a 401 at the deployment by design, and both mistakes are
    // refused there, legibly, instead.
    const { api, path } = await resolveRepositoryTarget(
      context.config,
      repository,
      context.fetch,
    );

    const overview = await getJsonObject(
      api,
      path,
      {
        branch,
        spec_directory: specDirectory,
        spec_file: specFile,
        repeated_description: repeatedDescription,
        unstable_test: unstableTest,
        commit_sha: commitSha,
        run: runId,
        runs_before: runsBefore,
        compare_to: compareTo,
        layer,
        unannotated_examples: unannotatedExamples === true ? "true" : undefined,
      },
      context.fetch,
    );

    return {
      text: renderText(overview),
      structured: overview,
    };
  },
};

export default getRepositoryOverview;

/**
 * The text rendering is the SAME object serialised — deliberately not a prose
 * summary of it.
 *
 * A summary would have to choose which of the response's figures to keep, and
 * every one of them is there because the controller argued it was not derivable
 * from the others. Worse, wording them would re-introduce exactly what that
 * endpoint refuses to serve: it emits structured counts rather than the
 * dashboard's English captions, on the grounds that a machine-readable client
 * cannot act on a sentence. Turning them back into sentences here would undo
 * that on the last hop.
 */
function renderText(overview: Record<string, unknown>): string {
  return JSON.stringify(overview, null, 2);
}
