import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { ApiError, ArgumentError, SpecGuardMcpError } from "../../src/errors.js";
import getRepositoryOverview from "../../src/tools/repository-overview.js";
import { rejects, stubFetch, toolContext } from "../support/stubs.js";

const ENV = { SPECGUARD_ENDPOINT: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_test" };

/** Only the AGENT key — the environment the `repository` ask reads. */
const AGENT_ENV = {
  SPECGUARD_ENDPOINT: "https://sg.example.com",
  SPECGUARD_AGENT_API_KEY: "sga_test",
};

/** Only the USER key — the environment an sgu_-only deployment has. */
const USER_ENV = {
  SPECGUARD_ENDPOINT: "https://sg.example.com",
  SPECGUARD_USER_API_KEY: "sgu_test",
};

/** A response in the shape `Api::V1::RepositoriesController#show` renders. */
const BODY = JSON.stringify({
  repository: { id: 1, full_name: "acme/app", name: "app", registered_at: "2026-01-01T00:00:00Z" },
  api_key: { name: "ci", last_used_at: null },
  latest_run: {
    commit_sha: "abc123",
    branch: "main",
    total_specs: 20_000,
    annotated_specs: 1200,
    annotated_ratio: 0.06,
    duration_seconds: null,
    shards: null,
    suite_size_measured: true,
    // Served on every response. `null` is the server saying "you did not ask" —
    // it is populated only when `?spec_directory=` names an area.
    spec_directory_files: null,
    // The same contract, one rung down each: populated only when `?spec_file=`
    // names a file, and only when `?repeated_description=` names a group.
    spec_file_examples: null,
    repeated_description_examples: null,
    // And the flag-style one: populated only when `?unannotated_examples=` is
    // sent at all. `null` here is "you did not ask" — NOT "there are none",
    // which is served as a block with `rows: []`.
    unannotated_examples: null,
  },
  history_window: { branch_scope: "all_branches", branch: null, limit: 10, returned: 1 },
  history: [],
  branches_window: { returned: 1 },
  branches: [{ name: "main", run_count: 4, run_count_capped: false }],
});

/**
 * The same response as the SINGULAR controller renders it — but for the PLURAL
 * path, `GET /api/v1/repositories/:id`, and the one key where the two bodies
 * deliberately differ: `api_key` is ABSENT here, not null.
 * `UserRepositoriesController#show` calls `.body` with no `api_key_block`, and
 * its comment says why: the block describes the credential that MADE the
 * request, this request was made with an agent key that is not a repository
 * key, and a block of nulls would be a sentence about a credential that does
 * not exist. Every plural-path test is built on THIS fixture, never on `BODY`
 * — a plural test asserted against a body carrying `api_key` would be positive
 * evidence for a shape the endpoint never serves.
 */
const PLURAL_BODY = JSON.stringify({
  repository: { id: 42, full_name: "acme/other", name: "other", registered_at: "2026-03-02T00:00:00Z" },
  latest_run: JSON.parse(BODY).latest_run,
  history_window: JSON.parse(BODY).history_window,
  history: JSON.parse(BODY).history,
  branches_window: JSON.parse(BODY).branches_window,
  branches: JSON.parse(BODY).branches,
});

/**
 * The same response as `BODY`, as the server renders it once the drill-down was
 * asked for — the ONE key that changes.
 *
 * The area totals are deliberately larger than the rows they sit beside:
 * `file_count` is 31 against 2 returned rows, because the server serves the
 * AREA's figures next to a row list it truncated at `limit`. A client that
 * re-derived either from `rows` would be reporting the page's figure under the
 * area's name, so this fixture is built so that mistake would be visible.
 */
const DRILLED_BODY = JSON.stringify({
  ...JSON.parse(BODY),
  latest_run: {
    ...JSON.parse(BODY).latest_run,
    spec_directory_files: {
      path: "spec/models",
      rows: [
        { path: "spec/models/user_spec.rb", total_seconds: 12.5, recorded_count: 40, timed_count: 40 },
        // `total_seconds` is null, never 0.0: every example in this file went
        // untimed, and a zero would assert a file that cost nothing.
        { path: "spec/models/order_spec.rb", total_seconds: null, recorded_count: 8, timed_count: 0 },
      ],
      file_count: 31,
      recorded_count: 900,
      timed_count: 640,
      limit: 25,
    },
  },
});

/**
 * `?spec_file=` answered — rung 3, and the ONE key that changes.
 *
 * Built on the same trap as `DRILLED_BODY`: `recorded_count` is 210 against 2
 * returned rows, because those counts are the FILE's population, evaluated
 * before the server cut the list at `limit`. `timed_count` is deliberately
 * lower than `recorded_count` — the file has examples CI never timed — so a
 * client that read either off `rows` would be reporting the page's figure under
 * the file's name.
 */
const FILE_DRILLED_BODY = JSON.stringify({
  ...JSON.parse(BODY),
  latest_run: {
    ...JSON.parse(BODY).latest_run,
    spec_file_examples: {
      path: "spec/models/user_spec.rb",
      rows: [
        {
          name: "validates the email format",
          file_path: "app/models/user.rb",
          line_number: 42,
          spec_file_path: "spec/models/user_spec.rb",
          duration_seconds: 3.25,
          outcome: "passed",
        },
        // `duration_seconds` is null, never 0.0: this example went untimed, and
        // a zero would assert an example that cost nothing.
        {
          name: "normalises the name",
          file_path: "app/models/user.rb",
          line_number: 58,
          spec_file_path: "spec/models/user_spec.rb",
          duration_seconds: null,
          outcome: "pending",
        },
      ],
      recorded_count: 210,
      timed_count: 190,
      limit: 50,
    },
  },
});

/**
 * `?repeated_description=` answered — rung 4, and the ONE key that changes.
 *
 * The group's members sit in DIFFERENT spec files, which is the whole point of
 * the ranking and the reason this rung is not reachable by walking the one
 * above: no single `spec_file` ask returns this list.
 */
const GROUP_DRILLED_BODY = JSON.stringify({
  ...JSON.parse(BODY),
  latest_run: {
    ...JSON.parse(BODY).latest_run,
    repeated_description_examples: {
      name: "is valid",
      rows: [
        {
          name: "is valid",
          file_path: "app/models/user.rb",
          line_number: 12,
          spec_file_path: "spec/models/user_spec.rb",
          duration_seconds: 0.4,
          outcome: "passed",
        },
        {
          name: "is valid",
          file_path: "app/models/order.rb",
          line_number: 9,
          spec_file_path: "spec/models/order_spec.rb",
          duration_seconds: null,
          outcome: "passed",
        },
      ],
      recorded_count: 88,
      timed_count: 71,
      limit: 25,
    },
  },
});

/**
 * `?unannotated_examples=` answered — the flag-style drill-in, and the ONE key
 * that changes.
 *
 * Built on the same trap as its siblings and then some: `recorded_count` is
 * 18_800 against 2 returned rows. That is not an exaggerated fixture — it is
 * `total_specs` (20_000) minus `annotated_specs` (1200) off `BODY`, so the
 * numbers agree with the run they describe. This population is routinely the
 * whole run, which makes the `limit` cut the NORMAL case here rather than the
 * exotic one, and a client folding `rows` would report 2 unannotated tests on a
 * suite with eighteen thousand.
 *
 * FOUR FIELDS PER ROW, not the six the other per-example blocks carry: no
 * `duration_seconds` and no `outcome`. The difference is asserted rather than
 * structural, so a field added server-side to match the siblings goes red here.
 *
 * `spec_file` / `spec_directory` ARE PART OF THE BLOCK EVEN HERE, where neither
 * was sent. The server emits both unconditionally — `null` spelling "you did not
 * narrow" — so a fixture without them models a wire the server does not speak,
 * and the pass-through assertion below would be comparing this file against
 * itself while the real body carried two more keys. Their being `null` is what
 * makes `recorded_count` reconcilable against `total_specs - annotated_specs`.
 */
const UNANNOTATED_DRILLED_BODY = JSON.stringify({
  ...JSON.parse(BODY),
  latest_run: {
    ...JSON.parse(BODY).latest_run,
    unannotated_examples: {
      spec_file: null,
      spec_directory: null,
      rows: [
        {
          name: "validates the email format",
          file_path: "app/models/user.rb",
          line_number: 42,
          spec_file_path: "spec/models/user_spec.rb",
        },
        {
          name: "is valid",
          file_path: "app/models/order.rb",
          line_number: 9,
          spec_file_path: "spec/models/order_spec.rb",
        },
      ],
      recorded_count: 18_800,
      limit: 100,
    },
  },
});

/**
 * The SAME flag, NARROWED — `?unannotated_examples=` with `?spec_directory=`
 * riding along, which is the shape `specguard` `55e3a09` added and the reason
 * the two echo keys exist at all.
 *
 * The numbers are the point. `recorded_count` is 240, not `UNANNOTATED_DRILLED_BODY`'s
 * 18_800: the `COUNT(*) OVER ()` window rides the WHERE, so a narrowed read
 * counts the narrowed population. That is precisely the figure a client would
 * otherwise reconcile against `total_specs - annotated_specs` (18_800) and find
 * wrong by two orders of magnitude — so the echoed `spec_directory` is not
 * decoration, it is the only thing in the body that says which population the
 * count is of. A client reading the count without the echo silently concludes
 * the suite is 98% annotated.
 *
 * `spec_file` stays `null` because only the area was sent: the two are echoed
 * independently, and both would be populated had both ridden along.
 */
const UNANNOTATED_NARROWED_BODY = JSON.stringify({
  ...JSON.parse(BODY),
  latest_run: {
    ...JSON.parse(BODY).latest_run,
    unannotated_examples: {
      spec_file: null,
      spec_directory: "spec/models",
      rows: [
        {
          name: "validates the email format",
          file_path: "app/models/user.rb",
          line_number: 42,
          spec_file_path: "spec/models/user_spec.rb",
        },
      ],
      recorded_count: 240,
      limit: 100,
    },
  },
});

/**
 * The SUCCESS state — every test in the run annotated — which is the state this
 * whole metric exists to reach and is NOT spelled like an absence.
 *
 * `rows: []` with `recorded_count: 0`, HTTP 200, with the key an OBJECT. The
 * server refuses to collapse this into the no-ask `null` for a stated reason: a
 * client walking a repository to completion would otherwise watch the block
 * vanish at the moment it succeeded, and could not tell that from its own
 * parameter having been dropped on the way. This fixture is what makes that
 * distinction testable on this side of the wire.
 */
const FULLY_ANNOTATED_BODY = JSON.stringify({
  ...JSON.parse(BODY),
  latest_run: {
    ...JSON.parse(BODY).latest_run,
    annotated_specs: 20_000,
    annotated_ratio: 1.0,
    unannotated_examples: { spec_file: null, spec_directory: null, rows: [], recorded_count: 0, limit: 100 },
  },
});

describe("get_repository_overview — the request it makes", () => {
  it("GETs /api/v1/repository with the key as a Bearer token", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: http.fetch }));

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sgk_test");
  });

  it("names a repository and goes to the PLURAL endpoint, under the agent key", async () => {
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: "42" },
      toolContext({ env: AGENT_ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repositories/42");
    // The credential MOVES with the endpoint, because the deployment refuses
    // each prefix kind in the other's place before it reads a table: a plural
    // path under the `sgk_` key is a guaranteed 401, and so is the singular
    // path under the agent key.
    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sga_test");
  });

  it("answers the `repository` ask with the USER key when that is the only key set", async () => {
    // SPGD-1106: the plural route is served under the sgu_ person key too —
    // `UserRepositoriesController#show` declares `accepts_user_credential` and
    // renders the same shared body, with no `api_key` block for ANY credential
    // — so an sgu_-only deployment is no longer refused at the bridge tip
    // before any request. Nothing on the wire changes beyond the Bearer: same
    // GET, same path, same ladder.
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: "42" },
      toolContext({ env: USER_ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repositories/42");
    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sgu_test");
  });

  it("prefers the agent key when BOTH member credentials are set", async () => {
    // Scope consistency, not preference — the same precedence every
    // either-credential tool keeps since SPGD-953/1070/1097: the agent set is
    // what `list_repositories` reports and what the other agent-keyed tools
    // answer inside, so an answer from the person's wider set could name
    // something the agent's own discovery never showed. Asserted ONCE per
    // tool — the precedence is the helper's (`config.ts`), not this tool's
    // behavior to re-prove.
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: "42" },
      toolContext({
        env: { ...USER_ENV, SPECGUARD_AGENT_API_KEY: "sga_test" },
        fetch: http.fetch,
      }),
    );

    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sga_test");
  });

  it("keeps the drill-down params riding along identically on the plural path", async () => {
    // The ticket's contract: same ladder, same body, only the subject moves.
    // Every parameter below is forwarded exactly as the singular path forwards
    // it — pinning one of each KIND (a name, a flag) rather than the whole
    // ladder, which the singular-path tests above already pin.
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: "42", branch: "main", unannotated_examples: true },
      toolContext({ env: AGENT_ENV, fetch: http.fetch }),
    );

    const url = new URL(http.requests[0]?.url ?? "");
    assert.equal(`${url.origin}${url.pathname}`, "https://sg.example.com/api/v1/repositories/42");
    assert.equal(url.searchParams.get("branch"), "main");
    assert.equal(url.searchParams.get("unannotated_examples"), "true");
  });

  it("encodes the id for the URL but does not restrict its shape — the platform owns that", async () => {
    // No hex/length/numeric checking here, exactly as `commit_sha` states for
    // shas: the server is the authority on what names a repository, and a
    // client-side copy of the rule would refuse an id form the deployment
    // accepts. What IS pinned is that the id lands in the path segment
    // intact — `encodeURIComponent` on a plain numeric id changes nothing, so
    // the ordinary call stays the ordinary URL.
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: " 42 " },
      toolContext({ env: AGENT_ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repositories/42");
  });

  it("treats a blank repository as NO ASK: the singular path, under the sgk_ slot", async () => {
    // The blank-is-no-ask rule every argument here follows — and the fallback
    // is today's whole request, not a plural call with an empty id that could
    // only 404.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { repository: "   " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sgk_test");
  });

  it("refuses the `repository` ask by name when NEITHER member key is set, before any request", async () => {
    // SPGD-1106 moved this pin's message: the plural path no longer demands
    // the agent key specifically — either member credential answers it — so
    // the refusal is the helper's plural rule, naming BOTH variables in one
    // sentence (the one-message rule at double width: refusing with a single
    // name would send the operator to fix a variable, re-call, and be told
    // about the other). The `sgk_` slot being set is correct and is not the
    // problem.
    const http = stubFetch({ body: BODY });

    const error = await rejects(
      getRepositoryOverview.run({ repository: "42" }, toolContext({ env: ENV, fetch: http.fetch })),
      /SPECGUARD_USER_API_KEY or SPECGUARD_AGENT_API_KEY is not set/,
    );

    assert.match(error.message, /sgu_… key/);
    assert.match(error.message, /sga_… key/);
    assert.doesNotMatch(error.message, /SPECGUARD_API_KEY is not set/);
    assert.equal(http.requests.length, 0, "no request should be made without the credential");
  });

  it("refuses the default call with the member-key sentence when ONLY the agent key is set", async () => {
    // The mirror image, updated for prefix classification: omitting
    // `repository` still means the singular, `sgk_`-keyed endpoint, so the
    // ask cannot go out — but an agent key held while the `sgk_` slot is
    // empty is a HELD key, not a missing one. The refusal therefore names the
    // key actually held and the `repository` remedy, and neither the `sgk_`
    // variable nor a key to mint — this agent-key-only operator (however the
    // key arrived: under its own variable, or filed under
    // `SPECGUARD_API_KEY` by prefix classification) has a working setup for
    // every plural-path tool and needs `repository`, not a new key.
    const http = stubFetch({ body: BODY });

    const error = await rejects(
      getRepositoryOverview.run({}, toolContext({ env: AGENT_ENV, fetch: http.fetch })),
      /sga_… agent key/,
    );

    assert.match(error.message, /Pass `repository` \(a numeric id from `list_repositories`\)/);
    assert.doesNotMatch(error.message, /SPECGUARD_API_KEY/);
    assert.doesNotMatch(error.message, /sgk_/);
    assert.equal(http.requests.length, 0, "no request should be made without the credential");
  });

  it("answers the `repository` ask when only SPECGUARD_API_KEY holds an sga_ key — prefix classification files it", async () => {
    // The ticket's acceptance shape: one key of ANY kind under
    // `SPECGUARD_API_KEY`. `loadConfig` files an `sga_` value into the agent
    // slot regardless of the variable it was set in, so this environment —
    // no `SPECGUARD_AGENT_API_KEY` anywhere — is an agent-key environment,
    // and the `repository` ask rides the plural path under it exactly as if
    // the key had been filed canonically.
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: "42" },
      toolContext({ env: { SPECGUARD_ENDPOINT: "https://sg.example.com", SPECGUARD_API_KEY: "sga_test" }, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repositories/42");
    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sga_test");
  });

  it("returns the member-key sentence, and nothing about minting a key, when SPECGUARD_API_KEY holds an sga_ key and no repository is named", async () => {
    // The ticket's acceptance shape, verbatim: one key of any kind under
    // `SPECGUARD_API_KEY` is classified by its prefix, so this environment
    // HOLDS an agent key — the refusal names it and the `repository` remedy,
    // makes no HTTP request, and mentions neither `SPECGUARD_API_KEY` nor any
    // request to mint an `sgk_` key, because neither is the fix.
    const http = stubFetch({ body: BODY });

    const error = await rejects(
      getRepositoryOverview.run(
        {},
        toolContext({ env: { SPECGUARD_ENDPOINT: "https://sg.example.com", SPECGUARD_API_KEY: "sga_test" }, fetch: http.fetch }),
      ),
      /sga_… agent key/,
    );

    assert.match(error.message, /Pass `repository` \(a numeric id from `list_repositories`\)/);
    assert.doesNotMatch(error.message, /SPECGUARD_API_KEY/);
    assert.doesNotMatch(error.message, /sgk_/);
    assert.equal(http.requests.length, 0, "no request should be made without the credential");
  });

  it("passes ?branch= through when a branch is asked for", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run({ branch: "main" }, toolContext({ env: ENV, fetch: http.fetch }));

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository?branch=main");
  });

  it("omits ?branch= entirely for a blank one, rather than sending an empty filter", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run({ branch: "  " }, toolContext({ env: ENV, fetch: http.fetch }));

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("passes ?spec_directory= through when an area is asked for", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { spec_directory: "spec/models" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?spec_directory=spec%2Fmodels",
    );
  });

  it("omits ?spec_directory= entirely for a blank one, rather than opening a guaranteed-empty area", async () => {
    // `?spec_directory=` (blank) is "no ask" server-side, so sending it would be
    // a request for the drill-down that can only answer with nothing.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { spec_directory: "  " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("passes ?spec_file= through when a file is asked for", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { spec_file: "spec/models/user_spec.rb" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?spec_file=spec%2Fmodels%2Fuser_spec.rb",
    );
  });

  it("omits ?spec_file= entirely for a blank one, rather than opening a guaranteed-empty file", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run({ spec_file: "  " }, toolContext({ env: ENV, fetch: http.fetch }));

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("passes ?repeated_description= through when a group is asked for", async () => {
    // A description is free text rather than a path, so spaces and punctuation
    // are ordinary in it — the encoding is the load-bearing half of this one.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { repeated_description: "is valid & saves" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?repeated_description=is+valid+%26+saves",
    );
  });

  it("omits ?repeated_description= entirely for a blank one, rather than opening a guaranteed-empty group", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { repeated_description: "  " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("passes ?unstable_test= through when a flaky test is asked for", async () => {
    // Sent WITH `branch`, because that is the only way the parameter is of any
    // use: `unstable_tests` is served only for a branch-narrowed window, so the
    // block this drills into is `null` without one and there is nothing to
    // open. A description is free text rather than a path, so the encoding is
    // load-bearing here for the same reason it is on `repeated_description`.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { branch: "main", unstable_test: "is valid & saves" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?branch=main&unstable_test=is+valid+%26+saves",
    );
  });

  it("omits ?unstable_test= entirely for a blank one, rather than opening a guaranteed-empty history", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { unstable_test: "  " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("passes ?commit_sha= through when one run is named", async () => {
    // Sent alongside a drill-in, because the two compose rather than compete:
    // this one chooses WHICH RUN is described and `spec_file` opens one file OF
    // that run, so both keys have to survive onto the URL together. A sha is
    // not validated for shape server-side — `commit_sha` is a plain string
    // column written from whatever CI reported — so the short form is the
    // honest fixture here.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { commit_sha: "a1b2c3d", spec_file: "spec/models/user_spec.rb" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?spec_file=spec%2Fmodels%2Fuser_spec.rb&commit_sha=a1b2c3d",
    );
  });

  it("omits ?commit_sha= entirely for a blank one, rather than claiming an ask that must fall back", async () => {
    // Not merely tidy. The server reads the parameter as `.presence`, so a
    // blank one is "no ask" there too — but sending it would be asserting that
    // the two agree. They do, and a blank never leaves here: `test_runs`
    // validates the presence of `commit_sha`, so an empty ask is guaranteed to
    // match nothing, and forwarding it would risk a `run_anchor` reporting a
    // request that was never meaningfully made.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { commit_sha: "  " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("passes ?run= through when one run is named by id", async () => {
    // SPGD-2018 on the wire: the row-level run ask, forwarded as `?run=` — the
    // console's own parameter name, not the tool argument's. An id is
    // unvalidated here for the same reason a sha is: digits-only is the
    // server's honest shape and every other shape (`0`, `abc`, NUL,
    // over-bigint) is the server's no ask, absorbed byte-identically to the
    // un-asked body — never a 400 — so a client-side opinion could only
    // pre-empt the one answer that decides.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { run_id: "4173" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository?run=4173");
  });

  it("omits ?run= entirely for a blank one, rather than sending a run ask that is no ask", async () => {
    // The blank-is-no-ask rule every argument on this tool keeps: `?run=` blank
    // is "no ask" server-side too, but forwarding the empty key would be
    // asserting the ask travelled when it did not.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { run_id: "   " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("composes ?run= with ?commit_sha=, with the run ask riding after the sha", async () => {
    // The composition the re-run pair actually needs — and the one where the
    // two asks MEAN two different runs: the sha names the pair's NEWEST row
    // while the id names the older one, so both keys have to survive onto the
    // URL together and the server decides (run wins). The order is pinned the
    // way the sibling composition tests are, because object insertion order in
    // `run()` decides the wire order and a reordering here is byte-visible to
    // a pinned client.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { commit_sha: "a1b2c3d", run_id: "4173" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?commit_sha=a1b2c3d&run=4173",
    );
  });

  it("documents the run_id contract's stated tokens, so a client can read the anchor it got", () => {
    // The description is the only place an MCP agent learns where the id comes
    // from and what a missed ask looks like on the wire. Each pinned phrase is
    // a fact a client acts on: the id's sources (`latest_run.id`,
    // `history[].id`, `test_run_id`), the one thing a sha cannot name (the
    // NEWEST-run rule), the fallback disclosure (`run_anchor.resolved` +
    // `requested_run_id`), the precedence over `commit_sha`, and the
    // delete-route pairing that makes inspect-before-delete possible.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["run_id"] as { description?: string })?.description ?? "";

    for (const token of [
      "latest_run.id",
      "history[].id",
      "test_run_id",
      "run_anchor.resolved",
      "run_anchor.requested_run_id",
    ]) {
      assert.ok(
        description.includes(`\`${token}\``),
        `the run_id description must name the token \`${token}\` — the id's sources and ` +
          "the fallback's disclosure are the contract an agent cannot guess",
      );
    }

    assert.match(description, /NAMES ONLY THE NEWEST RUN OF A SHA/);
    assert.match(description, /RUN BEATS SHA/);
    assert.match(description, /`remove_repository_run`/);
    assert.match(description, /FALLS BACK AND SAYS SO/);
  });

  it("passes ?runs_before= through when a history cursor is named", async () => {
    // SPGD-2020 on the wire: the keyset cursor of the `history` array, forwarded
    // under the console's own parameter name. Unvalidated, like `run`: digits-only
    // is the server's honest shape and every other shape is its no ask.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { runs_before: "4173" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository?runs_before=4173");
  });

  it("omits ?runs_before= for a blank one, and refuses a non-string by name", async () => {
    const blank = stubFetch({ body: BODY });
    await getRepositoryOverview.run(
      { runs_before: "   " },
      toolContext({ env: ENV, fetch: blank.fetch }),
    );
    assert.equal(blank.requests[0]?.url, "https://sg.example.com/api/v1/repository");

    const numeric = stubFetch({ body: BODY });
    await assert.rejects(
      getRepositoryOverview.run(
        { runs_before: 4173 },
        toolContext({ env: ENV, fetch: numeric.fetch }),
      ),
      /runs_before/,
    );
    assert.equal(numeric.requests.length, 0);
  });

  it("composes ?runs_before= with ?branch= so one branch's series pages past its cap", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { branch: "main", runs_before: "4173" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?branch=main&runs_before=4173",
    );
  });

  it("documents the runs_before contract: the continuation key, the miss disclosure and what it does not move", () => {
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["runs_before"] as { description?: string })?.description ?? "";

    for (const token of [
      "history_window.next_runs_before",
      "history_window.total_count",
      "history[].id",
      "history_window.runs_before_resolved",
      "history_window.requested_runs_before",
      "history_window.window_blocks_anchor",
      "run_id",
      "remove_repository_run",
    ]) {
      assert.ok(
        description.includes(`\`${token}\``),
        `the runs_before description must name the token \`${token}\``,
      );
    }
    assert.match(description, /THE CURSOR MOVES `history` ONLY/);
    assert.match(description, /FALLS BACK AND SAYS SO/);
  });

  it("passes ?layer= through unvalidated and omits it when blank", async () => {
    const http = stubFetch({ body: BODY });
    await getRepositoryOverview.run({ layer: "request" }, toolContext({ env: ENV, fetch: http.fetch }));
    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository?layer=request");

    // No client-side enum: an unknown value is the server's no-ask, not ours to refuse.
    const odd = stubFetch({ body: BODY });
    await getRepositoryOverview.run({ layer: "bogus" }, toolContext({ env: ENV, fetch: odd.fetch }));
    assert.equal(odd.requests[0]?.url, "https://sg.example.com/api/v1/repository?layer=bogus");

    const blank = stubFetch({ body: BODY });
    await getRepositoryOverview.run({ layer: "  " }, toolContext({ env: ENV, fetch: blank.fetch }));
    assert.equal(blank.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("composes ?layer= with ?commit_sha=", async () => {
    const http = stubFetch({ body: BODY });
    await getRepositoryOverview.run(
      { layer: "request", commit_sha: "a1b2c3d" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );
    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?commit_sha=a1b2c3d&layer=request",
    );
  });

  it("passes ?compare_to= through when a branch is named", async () => {
    // SPGD-2009 on the wire: the ask that re-points the six run-pair growth
    // blocks at a named branch's newest run at or before the anchored run.
    // Forwarded unvalidated like `layer`, because the server reads a
    // same-branch value, a blank and every malformed shape as NO ASK (never a
    // 400) — a client-side opinion here could only disagree with the one that
    // decides.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { compare_to: "main" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository?compare_to=main");
  });

  it("omits ?compare_to= entirely for a blank one, rather than sending an ask the server would absorb", async () => {
    // Not merely tidy. The server reads the parameter as `.presence`, so a
    // blank is "no ask" there too — but sending it would be asserting the ask
    // travelled when it did not, and an agent reading its own request log
    // could not tell a deliberate blank from a dropped ask. Nothing blank
    // leaves here, the rule every argument on this tool keeps.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { compare_to: "   " },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("composes ?compare_to= with ?commit_sha=", async () => {
    // The composition the PR-branch reading actually needs: `commit_sha` picks
    // the run this body describes and `compare_to` names the branch the
    // run-pair figures measure it against — the baseline is the named branch
    // AS OF that run, so a newer run on `main` landed after the anchored
    // commit is excluded. The order is pinned the way the sibling composition
    // tests are, because object insertion order in `run()` decides the wire
    // order and a reordering here is byte-visible to a pinned client.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { compare_to: "main", commit_sha: "a1b2c3d" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?commit_sha=a1b2c3d&compare_to=main",
    );
  });

  it("rides the PLURAL route unchanged under `repository`", async () => {
    // The plural surface serves the same `RepositoryOverview` body with every
    // parameter honoured identically, and the baseline re-pointing is a body
    // property rather than a route property — `previous_test_run` is the same
    // memo on either controller. Pinning it once here keeps the plural path
    // from silently losing the ask the next time the credential branch moves.
    const http = stubFetch({ body: PLURAL_BODY });

    await getRepositoryOverview.run(
      { repository: "42", compare_to: "main" },
      toolContext({ env: AGENT_ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repositories/42?compare_to=main");
    assert.equal(http.requests[0]?.headers["authorization"], "Bearer sga_test");
  });

  it("documents the compare_to contract's four wire tokens, so a client can read the baseline it got", () => {
    // The server names every state of the ask on the wire, and the description
    // is the only place an MCP agent learns those names: `basis` flips to
    // `named_branch_baseline` under an honoured ask, `baseline_branch` names
    // the branch the baseline run was drawn from, `requested_compare_to`
    // echoes the raw ask, and a missed ask serves `state:
    // "baseline_unavailable"`. An agent that cannot spell
    // `baseline_unavailable` cannot tell a cross-branch miss from the
    // same-branch `no_previous_run` it resembles — the exact confusion the
    // token exists to prevent.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["compare_to"] as { description?: string })?.description ?? "";

    for (const token of [
      "named_branch_baseline",
      "baseline_branch",
      "requested_compare_to",
      "baseline_unavailable",
    ]) {
      assert.ok(
        description.includes(`\`${token}\``),
        `the compare_to description must name the wire token \`${token}\` — the server answers ` +
          "in these names, and an agent that cannot spell them cannot read which baseline it got",
      );
    }

    // The miss is a STATE, not a null: the two figures a client branches on
    // are `comparable` and `baseline_commit_sha`, and the no-fallback rule is
    // the one behaviour that keeps a cross-branch ask honest.
    assert.match(description, /`comparable: false`/);
    assert.match(description, /`baseline_commit_sha: null`/);
    assert.match(description, /NO FALLBACK/);
    // Composition, absorption and the fence — what composing costs, what a
    // same-branch ask buys, and which blocks the ask does NOT touch. The
    // composition names both run pickers, since `run_id` (SPGD-2018) picks the
    // anchored run too and the baseline is drawn AS OF whichever row won.
    assert.match(description, /COMPOSES with the run pickers/);
    assert.match(description, /what `commit_sha` or\s+`run_id` picked/);
    assert.match(description, /SAME-BRANCH ask is identical to no ask/);
    assert.match(description, /NOT RE-POINTED/);
    assert.match(description, /`directory_growth`/);
    assert.match(description, /`layer_growth`/);
  });
  it("documents the compare_to baseline rule in the description and the README", () => {
    // The operative sentence, pinned in both places a consumer reads it. The
    // description teaches the AGENT the ask; the README is the PUBLISHED
    // documentation (`package.json` ships it beside `dist`) and teaches the
    // consumer the same contract one surface over — and a parameter added to
    // one without the other is the drift `test/readme.test.ts`'s header
    // documents at length (`b87f8fa` dropped a whole parameter's README). One
    // shared sentence, whitespace-normalised, so re-flowing either text keeps
    // both honest rather than hiding behind a line break.
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const sentence =
      /measure the six run-pair growth blocks against a branch you NAME, instead of the anchored run's same-branch predecessor/i;
    const parameter = (getRepositoryOverview.inputSchema.properties ?? {})["compare_to"] as {
      description?: string;
    };
    for (const [label, text] of [
      ["compare_to description", parameter?.description ?? ""],
      ["README", readme],
    ] as const) {
      assert.match(
        text.replace(/\s+/g, " "),
        sentence,
        `${label} must state the compare_to baseline rule — the ask a first-run PR branch needs`,
      );
    }

    // The four wire tokens in the README too: the parameter row is where a
    // consumer learns what the server answers with, and `baseline_unavailable`
    // is the one state a client cannot act on without being able to spell it.
    for (const token of [
      "named_branch_baseline",
      "baseline_branch",
      "requested_compare_to",
      "baseline_unavailable",
    ]) {
      assert.ok(readme.includes(token), `the README must name the wire token \`${token}\` for compare_to`);
    }
  });


  it("documents `layer` as narrowing slowest_examples AND (with branch) slowest_tests, with the five values", () => {
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["layer"] as { description?: string })?.description ?? "";
    assert.match(description, /`latest_run\.slowest_examples`/);
    assert.doesNotMatch(description, /NOTHING else/, "layer no longer narrows only one block");
    // Both blocks and both echoes, so the verification rule is not the old one-echo rule.
    assert.match(description, /`slowest_tests`/);
    assert.match(description, /`slowest_examples\.layer`/);
    assert.ok(description.includes("`slowest_tests_window.layer`"), "must name the window echo `slowest_tests_window.layer`");
    // The branch prerequisite and the grain difference vs commit_sha.
    assert.match(description, /ONLY when `branch` is also asked/);
    assert.match(description, /WINDOW GRAIN[\s\S]*does\s+NOT move with `commit_sha`/);
    assert.match(description, /state: "ranked"`\s+with `rows: \[\]`/);
    // The closed list of narrowed blocks, run grain and window grain.
    for (const block of [
      "spec_files",
      "spec_directories",
      "repeated_descriptions",
      "repeated_description_examples",
      "spec_file_examples",
      "spec_directory_files",
      "unstable_tests_window.layer",
      // SPGD-1791: the area-growth family `?layer=` also narrows (server SPGD-1780 / SPGD-1782).
      "directory_run_growth",
      "directory_run_growth_window.layer",
      "directory_runtime_growth",
      "directory_runtime_growth_window.layer",
      "directory_run_file_growth",
      "directory_run_file_growth_window.layer",
      "directory_runtime_file_growth",
      "directory_runtime_file_growth_window.layer",
      "directory_growth",
      "directory_growth.layer",
      "directory_growth_window.layer",
      // SPGD-1796: the window-grain TIME pair that `?layer=` narrows (server SPGD-1788).
      "directory_runtime_window_growth",
      "directory_runtime_window_growth.layer",
      "directory_runtime_window_growth_window.layer",
      // SPGD-1807: the window FILE drill-ins `?layer=` narrows (server SPGD-1794 / SPGD-1803).
      "directory_file_growth",
      "directory_file_growth.layer",
      "directory_file_growth_window.layer",
      "directory_runtime_window_file_growth",
      "directory_runtime_window_file_growth.layer",
      "directory_runtime_window_file_growth_window.layer",
    ]) {
      assert.ok(description.includes(`\`${block}\``), `layer description must name \`${block}\``);
    }
    // Grain placement of the growth family: the four previous-run blocks move with `commit_sha` and
    // need no `branch`; `directory_growth` is window grain and needs `branch`.
    assert.match(
      description,
      /RUN GRAIN[^]*`directory_run_growth`[^]*need no `branch`[^]*WINDOW GRAIN/,
      "run-grain growth blocks must be named before WINDOW GRAIN and stated to need no `branch`",
    );
    assert.match(
      description,
      /WINDOW GRAIN[^]*`directory_growth`[^]*`directory_growth_window\.layer`/,
      "directory_growth must be placed at WINDOW GRAIN",
    );
    assert.match(description, /window-grain echoes are also ABSENT whenever `branch` was not\s+asked/, "window echoes must be stated absent without `branch`");
    // `branch` no longer implies slowest_tests is the only layer-narrowable window block.
    const branchDescription = (properties["branch"] as { description?: string })?.description ?? "";
    assert.doesNotMatch(branchDescription, /Add `layer` to narrow `slowest_tests` to\s+one declared layer\./);
    assert.match(branchDescription, /Add `layer` to narrow\s+`slowest_tests` \(and[^)]*`unstable_tests`[^)]*`directory_growth`/);
    // unannotated_* stay NOT narrowed, stated in a NOT-narrowed clause.
    assert.match(description, /NOT narrowed:[^.]*`unannotated_examples`/);
    // The old false claims are gone.
    assert.doesNotMatch(description, /does NOT\s+narrow\s+`spec_file_examples`/);
    assert.doesNotMatch(description, /narrows\s+TWO\s+blocks/);
    for (const v of ["unit", "integration", "request", "system", "undeclared"]) {
      assert.ok(description.includes(`\`${v}\``), `layer description must list ${v}`);
    }
    assert.match(description, /NO ASK/);
  });

  it("passes ?unannotated_examples=true through when the block is asked for", async () => {
    // Sent alongside `commit_sha` because the two compose the way an agent will
    // actually use them: this block hangs off `latest_run`, so it is at RUN
    // GRAIN and re-anchors with the sha. "Which tests are unannotated in the run
    // I just pushed" is one call, and both keys have to survive onto the URL.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { unannotated_examples: true, commit_sha: "a1b2c3d" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?commit_sha=a1b2c3d&unannotated_examples=true",
    );
  });

  it("sends NOTHING for `unannotated_examples: false`, rather than a value the server would read as an ask", async () => {
    // THE ONE TEST ON THIS TOOL THAT IS NOT A COPY OF ITS SIBLINGS, and the
    // reason the argument is a boolean coerced by `optionalBoolean` rather than
    // a string.
    //
    // The server reads only whether the parameter was NAMED —
    // `RequestedUnannotatedExamplesParam` says so outright: "THE VALUE IS NOT
    // READ, AND THAT INCLUDES `false`", so `?unannotated_examples=false` opens
    // the block exactly as `=true` does. And `getJson` omits a query entry only
    // when it is `undefined`. Stringify the boolean naively and `false` lands on
    // the URL as the four characters "false", which the server reads as an
    // affirmative ask and answers with up to a hundred rows — for the ONE caller
    // who asked explicitly for it not to be opened. Nothing errors; the response
    // is simply bigger than the client said it wanted.
    //
    // So the assertion is the WHOLE URL, not the absence of a substring: a bare
    // `doesNotMatch(/unannotated_examples/)` would also pass on a run() that
    // dropped the parameter entirely, which is the opposite defect.
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      { unannotated_examples: false },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });

  it("does not double the slash when the endpoint carries a trailing one", async () => {
    const http = stubFetch({ body: BODY });

    await getRepositoryOverview.run(
      {},
      toolContext({ env: { ...ENV, SPECGUARD_ENDPOINT: "https://sg.example.com/" }, fetch: http.fetch }),
    );

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");
  });
});

describe("get_repository_overview — the response it returns", () => {
  it("passes the body through untouched, nulls and all", async () => {
    // Every null in that body means "not measured" and is load-bearing: the
    // controller refuses to serialize a zero that would read as a measurement.
    // Reshaping here would discard exactly that distinction.
    const result = await getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ body: BODY }).fetch }));

    assert.deepEqual(result.structured, JSON.parse(BODY));

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    assert.equal(latest["duration_seconds"], null);
    assert.equal(latest["shards"], null);
  });

  it("renders the same object as text, so the two halves cannot disagree", async () => {
    const result = await getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ body: BODY }).fetch }));

    assert.deepEqual(JSON.parse(result.text), result.structured);
  });

  it("passes the PLURAL body through with `api_key` ABSENT, never present-and-null", async () => {
    // The one shape difference between the two surfaces, and the reason the
    // plural fixture is its own object rather than `BODY`: the block describes
    // the credential that made the request, and the agent-key caller is not a
    // repository key — so `UserRepositoriesController#show` passes no
    // `api_key_block` and the key is OMITTED from the object. A null there
    // would be a sentence about a credential that does not exist. This pins
    // the pass-through honesty in the direction the description now states:
    // everything else in the body arrives intact, and `api_key` is not
    // merely `null` — the key itself is gone.
    const result = await getRepositoryOverview.run(
      { repository: "42" },
      toolContext({ env: AGENT_ENV, fetch: stubFetch({ body: PLURAL_BODY }).fetch }),
    );

    assert.deepEqual(result.structured, JSON.parse(PLURAL_BODY));
    assert.ok(
      !("api_key" in (result.structured as object)),
      "the plural body must have NO api_key key — absent, not null",
    );
    // ...and the blocks that DO travel are still there: both health blocks
    // come from `RepositoryOverview` itself, not from the omitted argument.
    assert.ok("repository" in (result.structured as object));
    assert.ok("latest_run" in (result.structured as object));
  });

  it("states the plural body's api_key omission instead of claiming one identical body", async () => {
    // "Same overview body, only the subject moves" was the exact claim the
    // plural path does not honour: `api_key` is absent there, and an agent
    // following the description's own `api_key.last_used_at` instruction on
    // that path would find nothing and have no way to tell "absent because
    // this is the plural surface" from "the bridge dropped it". Asserted
    // rather than trusted to review — a description is the one part of a tool
    // nothing else exercises (the same instrument `add-repository.test.ts`
    // runs, and the same defect class this audit returned).
    const description = getRepositoryOverview.description;
    const repositoryProperty = (
      (getRepositoryOverview.inputSchema.properties ?? {})["repository"] as {
        description?: string;
      }
    )?.description;

    // The old unqualified claims are GONE, from both the tool description and
    // the `repository` property.
    assert.doesNotMatch(
      description,
      /same overview body, every parameter above honoured identically/,
      "the tool description must not claim one identical body — the plural one omits `api_key`",
    );
    assert.doesNotMatch(
      repositoryProperty ?? "",
      /same overview body, same ladder/,
      "the repository property must not claim one identical body either",
    );
    // The truth is STATED, with the absent-not-null distinction the server
    // spent a paragraph of its own comment making.
    assert.match(description, /MINUS the `api_key` block/);
    assert.match(description, /ABSENT there rather than nulled/);
    assert.match(repositoryProperty ?? "", /`api_key` is ABSENT/);
    assert.match(repositoryProperty ?? "", /not null/);
  });

  it("hands back the drill-down populated when an area was asked for", async () => {
    const result = await getRepositoryOverview.run(
      { spec_directory: "spec/models" },
      toolContext({ env: ENV, fetch: stubFetch({ body: DRILLED_BODY }).fetch }),
    );

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    const drilled = latest["spec_directory_files"] as Record<string, unknown>;

    assert.deepEqual(drilled, JSON.parse(DRILLED_BODY).latest_run.spec_directory_files);

    // The area's own totals, NOT the returned page's — served beside a row list
    // the server truncated at `limit`, and passed through as they arrived.
    assert.equal(drilled["file_count"], 31);
    assert.equal((drilled["rows"] as unknown[]).length, 2);

    // And the null survives the hop for the same reason every other null here does.
    assert.equal((drilled["rows"] as Record<string, unknown>[])[1]?.["total_seconds"], null);
  });

  it("hands back the file's examples populated when a file was asked for", async () => {
    const result = await getRepositoryOverview.run(
      { spec_file: "spec/models/user_spec.rb" },
      toolContext({ env: ENV, fetch: stubFetch({ body: FILE_DRILLED_BODY }).fetch }),
    );

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    const drilled = latest["spec_file_examples"] as Record<string, unknown>;

    assert.deepEqual(drilled, JSON.parse(FILE_DRILLED_BODY).latest_run.spec_file_examples);

    // The FILE's own totals, NOT the returned page's — served beside a row list
    // the server cut at `limit` by duration, and passed through as they arrived.
    assert.equal(drilled["recorded_count"], 210);
    assert.equal(drilled["timed_count"], 190);
    assert.equal((drilled["rows"] as unknown[]).length, 2);

    // And the null survives the hop for the same reason every other null here does.
    assert.equal((drilled["rows"] as Record<string, unknown>[])[1]?.["duration_seconds"], null);

    // Drilling one rung must not invent the others.
    assert.equal(latest["spec_directory_files"], null);
    assert.equal(latest["repeated_description_examples"], null);
  });

  it("hands back the group's examples populated when a repeated description was asked for", async () => {
    const result = await getRepositoryOverview.run(
      { repeated_description: "is valid" },
      toolContext({ env: ENV, fetch: stubFetch({ body: GROUP_DRILLED_BODY }).fetch }),
    );

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    const drilled = latest["repeated_description_examples"] as Record<string, unknown>;

    assert.deepEqual(
      drilled,
      JSON.parse(GROUP_DRILLED_BODY).latest_run.repeated_description_examples,
    );

    // The GROUP's own totals, NOT the returned page's.
    assert.equal(drilled["recorded_count"], 88);
    assert.equal(drilled["timed_count"], 71);
    assert.equal((drilled["rows"] as unknown[]).length, 2);

    // The members sit in different spec files — the property that makes this
    // rung unreachable from `spec_file`, preserved through the hop.
    const rows = drilled["rows"] as Record<string, unknown>[];
    assert.notEqual(rows[0]?.["spec_file_path"], rows[1]?.["spec_file_path"]);
    assert.equal(rows[1]?.["duration_seconds"], null);

    assert.equal(latest["spec_directory_files"], null);
    assert.equal(latest["spec_file_examples"], null);
  });

  it("hands back the run's unannotated examples populated when the flag was sent", async () => {
    const result = await getRepositoryOverview.run(
      { unannotated_examples: true },
      toolContext({ env: ENV, fetch: stubFetch({ body: UNANNOTATED_DRILLED_BODY }).fetch }),
    );

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    const drilled = latest["unannotated_examples"] as Record<string, unknown>;

    assert.deepEqual(drilled, JSON.parse(UNANNOTATED_DRILLED_BODY).latest_run.unannotated_examples);

    // The RUN's own population, NOT the returned page's — and here the two are
    // three orders of magnitude apart, because this list is capped as the normal
    // case rather than the exotic one.
    assert.equal(drilled["recorded_count"], 18_800);
    assert.equal((drilled["rows"] as unknown[]).length, 2);
    assert.equal(drilled["limit"], 100);

    // FOUR fields, not the per-example drill-ins' six. Asserted as a set so that
    // a `duration_seconds` or `outcome` added upstream is visible here rather
    // than passing silently under a `deepEqual` against a fixture updated to
    // match it.
    const rows = drilled["rows"] as Record<string, unknown>[];
    assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), [
      "file_path",
      "line_number",
      "name",
      "spec_file_path",
    ]);

    // Drilling this rung must not invent the others.
    assert.equal(latest["spec_directory_files"], null);
    assert.equal(latest["spec_file_examples"], null);
    assert.equal(latest["repeated_description_examples"], null);
  });

  it("keeps a fully-annotated run's EMPTY block an object, which is not the same answer as null", async () => {
    // The distinction the whole parameter turns on, and the one a pass-through
    // is uniquely well placed to protect: `null` means "you did not ask" and
    // `rows: []` means "you asked, and there are none" — the state the metric
    // exists to reach, served 200 and never as a 404.
    //
    // Any convenience the bridge might grow — defaulting an empty block to
    // `null`, dropping a key whose rows are empty — would collapse a repository
    // that finished the work into one that never asked, and an agent walking
    // annotation coverage to completion would read its own success as a dropped
    // parameter. So the assertion is `notEqual(null)` FIRST, then the shape.
    const result = await getRepositoryOverview.run(
      { unannotated_examples: true },
      toolContext({ env: ENV, fetch: stubFetch({ body: FULLY_ANNOTATED_BODY }).fetch }),
    );

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    const drilled = latest["unannotated_examples"] as Record<string, unknown>;

    assert.notEqual(drilled, null, "an empty population is a block with no rows, never a null");
    assert.deepEqual(drilled, {
      spec_file: null,
      spec_directory: null,
      rows: [],
      recorded_count: 0,
      limit: 100,
    });
    assert.equal(latest["annotated_ratio"], 1.0);
  });

  it("echoes both narrowings back, with a `recorded_count` scoped to the slice rather than the run", async () => {
    // The half `55e3a09` added on the server AFTER this bridge began forwarding
    // the flag: `?spec_file=`/`?spec_directory=` sent WITH it narrow the
    // population, rows and `recorded_count` together, and the block echoes what
    // the server narrowed on.
    //
    // Both halves have to survive the hop, and the count is the one that costs
    // an agent its answer if it does not. `recorded_count` is the figure a
    // client reconciles against `total_specs - annotated_specs` — 18_800 on this
    // run — and here it is 240, because the ask was one directory. Read without
    // the echo, that is "the suite is 98% annotated" rather than "this area is".
    // So the echo is asserted as the thing that DISAMBIGUATES the count, not as
    // a field that happens to be present.
    const http = stubFetch({ body: UNANNOTATED_NARROWED_BODY });

    const result = await getRepositoryOverview.run(
      { unannotated_examples: true, spec_directory: "spec/models" },
      toolContext({ env: ENV, fetch: http.fetch }),
    );

    // ONE request carrying both keys — the narrowing is a predicate on the same
    // read, never a second call.
    assert.equal(
      http.requests[0]?.url,
      "https://sg.example.com/api/v1/repository?spec_directory=spec%2Fmodels&unannotated_examples=true",
    );
    assert.equal(http.requests.length, 1);

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    const drilled = latest["unannotated_examples"] as Record<string, unknown>;

    assert.equal(drilled["spec_directory"], "spec/models");
    // Echoed INDEPENDENTLY: only the area was sent, so the file half stays the
    // "you did not narrow on this" null rather than being filled in to match.
    assert.equal(drilled["spec_file"], null);

    // Scoped to the slice, NOT the run — and demonstrably so, since the run's
    // own unannotated population is on the same body.
    assert.equal(drilled["recorded_count"], 240);
    assert.equal(latest["total_specs"], 20_000);
    assert.equal(latest["annotated_specs"], 1200);

    assert.equal((drilled["rows"] as unknown[]).length, 1);
  });

  it("asks for no area, and gets back null, when none was named", async () => {
    // The regression lock on the whole change, and it only means something if it
    // holds BOTH halves in the one place: the request must not carry a
    // `?spec_directory=` the agent never asked for, and the `null` answering it
    // must survive the hop unchanged.
    //
    // Asserting only the response would not reach the first half. `stubFetch`
    // answers with its canned body whatever the URL, so a `run()` mutated to
    // always send the parameter would leave a response-only assertion green —
    // the guard would be selecting on the response while claiming the request.
    const http = stubFetch({ body: BODY });

    const result = await getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: http.fetch }));

    assert.equal(http.requests[0]?.url, "https://sg.example.com/api/v1/repository");

    const latest = result.structured?.["latest_run"] as Record<string, unknown>;
    assert.equal(latest["spec_directory_files"], null);
    // Same lock, for the two rungs bridged after it — the URL assertion above is
    // the half that reaches them, since a `run()` that always sent either
    // parameter would still be handed this canned body.
    assert.equal(latest["spec_file_examples"], null);
    assert.equal(latest["repeated_description_examples"], null);
    // And the flag-style rung, whose `null` is the same "you did not ask" — the
    // spelling every MCP call got before this parameter was forwarded, back when
    // there was no way to ask at all.
    assert.equal(latest["unannotated_examples"], null);
  });
});

describe("get_repository_overview — failures an agent can act on", () => {
  it("names the missing variables instead of attempting a call", async () => {
    const http = stubFetch({ body: BODY });

    await rejects(getRepositoryOverview.run({}, toolContext({ env: {}, fetch: http.fetch })), /SPECGUARD_ENDPOINT/);

    assert.equal(http.requests.length, 0, "no request should be made without config");
  });

  it("explains a 401 as a key problem, since SpecGuard answers it flat by design", async () => {
    const error = await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ status: 401, body: '{"error":"unauthorized"}' }).fetch })),
      /rejected the API key/,
    );

    assert.match(error.message, /per-repository/);
  });

  it("surfaces the platform's wrong-kind sentence verbatim when the 401 names its cause", async () => {
    // SPGD-2154 answers a wrong-kind key with `reason: "wrong_kind"` and a
    // sentence naming the kind presented and the kinds this endpoint accepts —
    // the diagnosis the canned fallback above only guesses at. The bridge
    // hands the sentence through verbatim, so the agent reads the deployment's
    // own words and never a key lecture naming a variable whose value was
    // fine. The body still tests the SGK slot (this tool's credential), and
    // the sentence describes the token as an sgu_ personal key presented to a
    // repository endpoint — the exact scenario the reason exists for.
    const WRONG_KIND =
      "That token is a personal key (sgu_), and this endpoint answers to a repository key (sgk_). " +
      "Send one of those kinds — if the key works on an endpoint that accepts its kind, " +
      "it is not the problem here.";
    const body = JSON.stringify({ error: "unauthorized", reason: "wrong_kind", message: WRONG_KIND });

    const error = await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ status: 401, body }).fetch })),
      /answers to a repository key/,
    );

    assert.equal(error.message, WRONG_KIND);
    assert.equal((error as ApiError).status, 401);
    assert.doesNotMatch(error.message, /must be an/);
    assert.doesNotMatch(error.message, /SPECGUARD_API_KEY/);
  });

  it("explains a 404 as an endpoint problem", async () => {
    await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ status: 404 }).fetch })),
      /root URL/,
    );
  });

  it("reports an unexpected status with the body", async () => {
    await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ status: 503, body: "upstream down" }).fetch })),
      /503.*upstream down/s,
    );
  });

  it("says so when the endpoint answers 200 with something that is not JSON", async () => {
    await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: stubFetch({ body: "<html>login</html>" }).fetch })),
      /not JSON/,
    );
  });

  it("names the endpoint when the deployment cannot be reached at all", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch;

    await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: failing })),
      /Could not reach https:\/\/sg\.example\.com/,
    );
  });

  it("rejects a repository of the wrong type, naming it", async () => {
    // The coercion runs before any config is resolved, so this refuses on a
    // server with NO credentials at all — the agent's own fixable mistake,
    // never a deployment refusal.
    const http = stubFetch({ body: BODY });

    await rejects(
      getRepositoryOverview.run({ repository: 42 }, toolContext({ env: {}, fetch: http.fetch })),
      /`repository` must be a string/,
    );

    assert.equal(http.requests.length, 0);
  });

  it("rejects a branch of the wrong type", async () => {
    await rejects(getRepositoryOverview.run({ branch: 7 }, toolContext({ env: ENV })), /must be a string/);
  });

  it("rejects a spec_directory of the wrong type, naming it", async () => {
    // The server treats a non-String as no ask at all and renders the page it
    // rendered before the parameter existed — a silent wrong answer. Refusing
    // here tells the caller which argument it got wrong instead.
    await rejects(
      getRepositoryOverview.run({ spec_directory: ["spec/models"] }, toolContext({ env: ENV })),
      /`spec_directory` must be a string/,
    );
  });

  it("rejects a spec_file of the wrong type, naming it", async () => {
    // Same silent-wrong-answer trap as the sibling above, and the same remedy:
    // the message must name the field, because with six asks on this tool
    // "must be a string" alone does not say which one to fix.
    await rejects(
      getRepositoryOverview.run(
        { spec_file: ["spec/models/user_spec.rb"] },
        toolContext({ env: ENV }),
      ),
      /`spec_file` must be a string/,
    );
  });

  it("rejects a repeated_description of the wrong type, naming it", async () => {
    await rejects(
      getRepositoryOverview.run({ repeated_description: 7 }, toolContext({ env: ENV })),
      /`repeated_description` must be a string/,
    );
  });

  it("rejects an unstable_test of the wrong type, naming it", async () => {
    // The array shape specifically, because it is the one the server's own
    // guard singles out: `?unstable_test[]=x` would reach a `where(name: …)` as
    // an IN list and answer with SEVERAL tests' runs interleaved under a `name`
    // restating one — and two tests' outcomes shuffled together look exactly
    // like the alternation this block exists to show. Refused here, before a
    // request is made.
    await rejects(
      getRepositoryOverview.run({ unstable_test: ["is valid"] }, toolContext({ env: ENV })),
      /`unstable_test` must be a string/,
    );
  });

  it("rejects a commit_sha of the wrong type, naming it", async () => {
    // The array shape specifically, because it is the one the server's own
    // guard singles out: `?commit_sha[]=x` would reach a `where(commit_sha: …)`
    // on a plain string column as an IN list, which does not raise — it would
    // quietly anchor on whichever of several unrelated commits sorted newest
    // and serve every rollup, every drill-in and both growth windows against
    // it, under a `run_anchor` naming one sha the client asked for. That is the
    // silent wrong answer at its worst, and it is refused here before a request
    // is made.
    await rejects(
      getRepositoryOverview.run({ commit_sha: ["abc"] }, toolContext({ env: ENV })),
      /`commit_sha` must be a string/,
    );
  });

  it("sorts `commit_sha` values into refused and NO ASK correctly, and quotes the real message", async () => {
    // The clause this guards shipped BACKWARDS once: it advertised a
    // "non-string" value as "treated as NO ASK AT ALL rather than an error" —
    // the exact semantics the test above refuses, and the silent wrong answer
    // its comment describes. It stayed green for the reason every rotted claim
    // does: no test read the prose. Its first correction then over-corrected to
    // "a value that is NOT A STRING IS REFUSED", which is false in the other
    // direction, because `null` is not a string and is NOT refused. Both
    // failures are the same mistake — quantifying over a set whose members
    // disagree — so this pins the PARTITION rather than either universal.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["commit_sha"] as { description?: string })?.description ?? "";

    // 1. THE PARTITION IS REAL, AND `null` IS ON THE NO-ASK SIDE.
    // `optionalString` returns early for `null` (`args.ts`), so it reaches
    // `getJson` as an omitted param, not an error. `null` is also the likeliest
    // non-string an agent produces here, because the sha is OPTIONAL and the
    // neighbouring sentence discusses the omitted case as
    // `requested_commit_sha: null` — so an agent holding a nullable sha reads
    // this clause specifically. It must not be promised a refusal it won't get.
    for (const noAsk of [null, undefined, "   "]) {
      const { fetch, requests } = stubFetch({ body: BODY });
      await getRepositoryOverview.run(
        { commit_sha: noAsk },
        toolContext({ env: ENV, fetch }),
      );
      assert.equal(requests.length, 1, `\`${String(noAsk)}\` must not be refused`);
      assert.doesNotMatch(
        requests[0]!.url,
        /commit_sha/,
        `\`${String(noAsk)}\` must reach the endpoint as NO ASK — an omitted param, not an empty ` +
          "one, which the server would read as a sha it cannot resolve",
      );
    }

    assert.match(
      description,
      /`null`/,
      "the description must place `null` on the NO ASK side by name; it is a non-string that is " +
        "not refused, so any claim quantified over non-strings is false for the commonest case",
    );

    // 2. THE QUOTED MESSAGE IS THE EMITTED MESSAGE. The description promises an
    // agent it will see a specific literal, and that literal is built in a
    // DIFFERENT module (`optionalString`, `src/tools/args.ts`). Nothing joined
    // the two, which is precisely the condition that let the original clause
    // rot. Derive it from a real throw instead of restating it here, so a
    // rewording in `args.ts` — reporting the type received, say, a plausible
    // improvement — fails HERE rather than silently falsifying prompt material.
    const emitted = (
      await rejects(
        getRepositoryOverview.run({ commit_sha: 1234567 }, toolContext({ env: ENV })),
        /commit_sha/,
      )
    ).message;

    assert.ok(
      description.includes(emitted),
      `the description must quote the message an agent actually receives ("${emitted}"), ` +
        "verbatim and including its terminal period — it is offered as a quotation, so a " +
        "paraphrase teaches the agent to look for text that never arrives",
    );
  });

  it("discloses the run sequence's DIRECTION, which is the one ordering that changes the answer", () => {
    // The sequence is served newest run first: the window is
    // `Repository#recent_test_runs` (`created_at: :desc`) and
    // `SpecObservation.outcome_sequence_in` preserves that order rather than
    // re-sorting it. An agent reading `rows` front-to-back as run 1 onwards
    // sees a regression as failures at the START of the window that have
    // passed since — a fixed flake, the exact inversion — and if it then names
    // a culprit commit it names the newest failing run's SHA instead of the one
    // the failure began at. Nothing errors, which is why the prose has to say
    // it: this is the only drill-in on the tool whose list direction is the
    // payload rather than a presentation detail.
    //
    // What this guard is and is not: the direction is the SERVER's fact, so
    // this cannot verify the ordering itself — only that the description an
    // agent receives still discloses it. That is the honest limit here, and it
    // is worth pinning because the failure mode is a silent re-wording, the
    // same drift `test/readme.test.ts` exists to catch one surface over.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["unstable_test"] as { description?: string })?.description ?? "";

    assert.match(
      description,
      /NEWEST RUN FIRST/,
      "the parameter description must name which end of the sequence is the newest run",
    );
    assert.match(
      description,
      /LAST row of the leading failed block/,
      "naming the direction is not enough — the description must state the consequence an " +
        "agent acts on, that a failure's first run is the END of the leading failed block",
    );
  });

  it("discloses the three things about `commit_sha` an agent cannot guess from the ladder", () => {
    // Same shape and same honest limit as the guard above: these are the
    // SERVER's facts, so nothing here verifies the endpoint's behaviour — only
    // that the description an agent receives still discloses it. Each of the
    // three is a silent wrong answer if it drifts out, and none is derivable
    // from the five siblings, all of which narrow what is served about a run
    // that was already chosen.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["commit_sha"] as { description?: string })?.description ?? "";

    // 1. It CHOOSES THE RUN. Read as a sixth narrowing parameter it looks
    // redundant beside `branch`, and an agent that wants one run would reach
    // for the branch name — which re-anchors nothing and answers about the
    // newest run regardless. The controller draws the line in these terms.
    assert.match(
      description,
      /SERIES.*WHICH RUN|WHICH RUN.*SERIES/s,
      "the description must draw the line the controller draws — `branch` asks about a SERIES, " +
        "this asks WHICH RUN — because nothing in the other five suggests a parameter that moves " +
        "the anchor rather than narrowing what hangs off it",
    );

    // 2. `history` DOES NOT MOVE. Every other run-grain block does, so an agent
    // that reasonably generalises will read `history[0]` as the run it asked
    // for and difference the wrong pair of rows.
    assert.match(
      description,
      /`history` DOES NOT MOVE WITH IT/,
      "the description must state that `history` is not re-anchored, so the " +
        "`history[0] == latest_run` identity is not expected to hold under an explicit ask",
    );

    // 3. An unknown sha FALLS BACK rather than erroring, and the response is
    // shaped exactly like a success. This is the one that costs an agent its
    // answer silently: no 404, no empty block, just another run's numbers.
    assert.match(
      description,
      /run_anchor\.resolved/,
      "naming the fallback is not enough — the description must name the field an agent reads " +
        "to detect it, because a fallback response is otherwise indistinguishable from a hit",
    );
  });

  it("names every run-grain drill-in in `commit_sha`'s re-anchoring list, derived from the schema", () => {
    // The instrument whose absence shipped a self-contradicting schema once.
    // `commit_sha`'s description closes its enumeration — it lists what
    // re-anchors and then names `unstable_test_runs` as "the one drill-in that
    // does NOT move with it". A drill-in added to the tool and left out of that
    // list is therefore not merely undocumented: the closed list plus the
    // stated exception tells an agent it does NOT re-anchor, which is the
    // opposite of true, while the new parameter's own description says it does.
    // Two descriptions on the same `inputSchema` disagreeing about re-anchoring
    // is the product's core artifact being wrong, and the composition an agent
    // actually sends — a drill-in together with `commit_sha` — is exactly the
    // one they disagree about.
    //
    // Nothing else here can see that. `test/readme.test.ts` derives its
    // assertions from `TOOLS` and so catches a MISSING row; a stale ENUMERATION
    // inside a description is prose, green under every existing guard. So this
    // guard derives the obligation from the schema rather than transcribing the
    // list a second time: every property that is not in the exception set below
    // must have its response key named in `commit_sha`'s description. Adding a
    // sixth drill-in without touching that prose fails here. Adding one that
    // genuinely does not re-anchor still passes — but only by an explicit,
    // reviewable edit to `NOT_RUN_GRAIN_DRILL_INS`, which is the point.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["commit_sha"] as { description?: string })?.description ?? "";

    // The properties that are NOT run-grain drill-ins, each for a reason
    // stated in its own description: `branch` narrows `history` (a series, not
    // a run), `commit_sha` IS the anchor rather than something anchored,
    // `run_id` IS the anchor too — its SPGD-2018 ask CHOOSES the row the same
    // memo `commit_sha` feeds, which its own description states ("Anchor the
    // whole answer on ONE run"), and `unstable_test` reads the branch window
    // (`history_runs`) rather than the anchored run, and `repository` names
    // WHICH REPOSITORY the answer is about at all — it moves every block
    // together and re-anchors nothing, because anchoring is a question about
    // which RUN within the subject, and this chooses the subject.
    // `runs_before` pages the `history` array only (SPGD-2020) and re-anchors
    // nothing: its own description states "THE CURSOR MOVES `history` ONLY".
    // `compare_to` re-points the BASELINE the six run-pair blocks measure
    // against, and the anchored run does not move — the anchor stays what
    // `commit_sha` picked (or the repository's newest), which its own
    // description states ("THIS RE-POINTS THE BASELINE, NOT THE ANCHOR").
    const NOT_RUN_GRAIN_DRILL_INS = new Set([
      "branch",
      "commit_sha",
      "run_id",
      "runs_before",
      "unstable_test",
      "repository",
      "compare_to",
    ]);

    // The response key each drill-in parameter opens. Keys, not parameter
    // names, because the description enumerates what MOVES — response blocks —
    // and for three of the four the two spellings differ.
    const RESPONSE_KEY: Record<string, string> = {
      spec_directory: "spec_directory_files",
      spec_file: "spec_file_examples",
      repeated_description: "repeated_description_examples",
      unannotated_examples: "unannotated_examples",
      // `layer` narrows `latest_run.slowest_examples`, a run-grain block read off
      // the anchored run, so it MOVES with `commit_sha` and is a roster entry
      // rather than an exception (the guard is not weakened).
      layer: "slowest_examples",
    };

    const drillIns = Object.keys(properties).filter((name) => !NOT_RUN_GRAIN_DRILL_INS.has(name));

    // Guard the guard: a new parameter with no entry in the map above would
    // otherwise be skipped silently, which is the same blind spot one level up.
    assert.deepEqual(
      drillIns.filter((name) => !(name in RESPONSE_KEY)),
      [],
      "every run-grain drill-in parameter needs its response key in RESPONSE_KEY, or an " +
        "explicit entry in NOT_RUN_GRAIN_DRILL_INS saying why it does not re-anchor",
    );

    for (const name of drillIns) {
      assert.ok(
        description.includes(`\`${RESPONSE_KEY[name]}\``),
        `\`commit_sha\`'s description must name \`${RESPONSE_KEY[name]}\` in its re-anchoring ` +
          "list — the list is closed and followed by a stated exception, so a block left out of " +
          "it reads to an agent as a block that does NOT move with the anchor",
      );
    }

    // And the count in the prose, which is the half a per-name loop cannot see:
    // the list can name all four while the sentence introducing it still says
    // "three", and an agent reading a count that disagrees with the list it
    // introduces has no way to tell which half is stale.
    assert.match(
      description,
      new RegExp(`${["", "one", "two", "three", "four", "five", "six"][drillIns.length]} RUN-GRAIN drill-ins`, "i"),
      `the description must introduce its list with the number of run-grain drill-ins the tool ` +
        `actually documents (${drillIns.length}), not a count left over from before the last one ` +
        "was added",
    );
  });

  it("states that the window-grain `layer` narrowing of `slowest_tests` does not move with `commit_sha`", () => {
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["commit_sha"] as { description?: string })?.description ?? "";
    assert.match(description, /`layer` also applies to `slowest_tests` \(with `branch`\)\s+does NOT move with it/);
    const branch = (properties["branch"] as { description?: string })?.description ?? "";
    assert.match(branch, /Add `layer` to narrow `slowest_tests`/);
  });

  it("points `commit_sha` at response paths that actually exist", () => {
    // The three guards above pin the FACTS. This one pins the PATH, because a
    // description can state every fact correctly and still hand the agent a
    // key that resolves to nothing — and that failure is invisible to a
    // fact-shaped assertion, which is how it survived the first round here.
    //
    // The specific trap: `unstable_test_runs` is an OBJECT (`name`, `rows`,
    // and the window's counters), not an array. Its shas live one level down,
    // on `rows[]`. Writing `unstable_test_runs[].commit_sha` indexes the
    // object and finds nothing, and it is precisely the path an agent has to
    // follow to use this parameter for the flakiness work it was built for.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const description = (properties["commit_sha"] as { description?: string })?.description ?? "";

    assert.match(
      description,
      /`unstable_tests\.unstable_test_runs\.rows\[\]\.commit_sha`/,
      "the description must name the sha's real home — `unstable_test_runs` is an object whose " +
        "shas hang off `rows[]`, so the `[]` belongs after `rows` and nowhere else",
    );
    assert.doesNotMatch(
      description,
      /unstable_test_runs\[\]/,
      "`unstable_test_runs[]` subscripts an object: this repo reserves `[]` for arrays " +
        "(`unstable_tests.rows[].name` is written that way for exactly that reason), so the bare " +
        "form is a path that resolves to nothing",
    );
  });

  it("rejects an unannotated_examples that is not a boolean, naming it", async () => {
    // The STRING shape specifically, because it is the one an agent will
    // actually produce: every other argument on this tool is a string, and
    // `"false"` is the spelling a client copying the pattern reaches for. It is
    // also the worst one to let through. The server reads only whether the
    // parameter was named, so a forwarded `"false"` would open the block for a
    // caller who spelled out the opposite — and unlike a bad `commit_sha`, there
    // is no `run_anchor` anywhere in the response to disclose what happened.
    // Refused before a request is made, so the ambiguity never reaches the wire.
    await rejects(
      getRepositoryOverview.run({ unannotated_examples: "false" }, toolContext({ env: ENV })),
      /`unannotated_examples` must be a boolean/,
    );
  });

  it("discloses what an agent cannot guess about `unannotated_examples` from the six siblings", () => {
    // Same shape and same honest limit as the two guards above: these are the
    // SERVER's facts, so nothing here verifies the endpoint's behaviour — only
    // that the description an agent receives still discloses it.
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const parameter = properties["unannotated_examples"] as {
      type?: string;
      description?: string;
    };
    const description = parameter?.description ?? "";

    // 0. A BOOLEAN in the advertised schema, not merely in the coercion. This is
    // the half a client reads before calling, and the six siblings are all
    // strings — so an agent generalising from them sends `"true"`, which the
    // coercion refuses. Advertising the type is what stops that call being made.
    assert.equal(
      parameter?.type,
      "boolean",
      "the schema must advertise a boolean: `false` MUST be expressible as a value that sends " +
        "nothing, and a string parameter has no such value — the server reads any present key as " +
        "an ask",
    );

    // 1. WHERE THE ANSWER LANDS. Two of the six siblings answer somewhere other
    // than where their ranking sits, so the landing key is not inferable, and an
    // agent that guesses `unannotated_examples` at the top level reads the
    // absence of a key as an empty answer.
    assert.match(
      description,
      /`latest_run\.unannotated_examples`/,
      "the description must name the key the answer lands under",
    );

    // 2. IT MOVES WITH `commit_sha`. Whether a drill-in re-anchors is decided
    // per block on this endpoint — `unstable_test_runs` is read over the branch
    // window and does NOT move — so an agent that has read that exception has
    // positive reason to doubt this one, and "which tests were unannotated in
    // the run I just pushed" is the question it will ask.
    assert.match(
      description,
      /MOVES WITH `commit_sha`/,
      "the description must state that this block re-anchors with `commit_sha`, because its " +
        "sibling `unstable_test_runs` explicitly does not",
    );

    // 3. THE SUCCESS STATE IS NOT AN ABSENCE. This is the one that costs an
    // agent its answer silently: a fully-annotated run answers 200 with
    // `rows: []`, and an agent expecting a 404 or a `null` to mean "done" reads
    // the finished state as its own parameter having been dropped.
    assert.match(
      description,
      /`rows: \[\]`/,
      "the description must state that a fully-annotated run answers with an empty row list, " +
        "not an error and not the no-ask `null` — that is the state the metric exists to reach",
    );

    // 4. `false` SENDS NOTHING. Stated because the alternative is a silent
    // EXTRA answer rather than a missing one: nothing errors, the response is
    // simply bigger than the client asked for, on every request it makes.
    assert.match(
      description,
      /`false` means the same as omitting it/,
      "the description must say that a false flag sends nothing at all, since the server would " +
        "read a forwarded `false` as an affirmative ask",
    );
  });

  // ⭐ THE CORRECTION SPGD-711 MADE, guarded on the bridge because the bridge is
  // where the wrong sentence was WRITTEN. The server serves figures; this tool's
  // description is what tells an agent what they MEAN, and it used to tell it
  // that `total_specs - annotated_specs` was the count of tests SpecGuard cannot
  // see. That is annotation debt. On a suite that has never been annotated it is
  // the whole suite, and almost every test in it has a `Class#method behavior`
  // description SpecGuard reads perfectly well.
  //
  // Every assertion here is about a claim an agent would otherwise make on the
  // product's behalf, in a report a human reads. None of them verifies server
  // behaviour — same honest limit as the guards above.
  it("tells an agent that unannotated is not the same as unreadable", () => {
    const properties = getRepositoryOverview.inputSchema.properties ?? {};
    const parameter = properties["unannotated_examples"] as { description?: string };
    const description = parameter?.description ?? "";

    // 1. THE DISTINCTION ITSELF, stated where the worklist is described rather
    // than left to be inferred from two new count keys.
    assert.match(
      description,
      /UNANNOTATED IS NOT THE SAME AS UNREADABLE/,
      "the flag's description must separate 'no @intent' from 'SpecGuard cannot read this', " +
        "because the rows it opens are the first population and were captioned as the second",
    );

    // 2. WHICH FIGURE CARRIES THE CLAIM. An agent handed three counts needs to
    // be told which one a "SpecGuard cannot see these" sentence may be built on,
    // or it will keep building that sentence on `recorded_count`.
    assert.match(
      description,
      /Only\s+"?\s*`unreadable_count` is a count of tests SpecGuard can say nothing about/,
      "the description must name `unreadable_count` as the only figure that means blindness",
    );

    // 3. THE PER-ROW LABEL. Without it an agent has two counts and no way to say
    // which of the hundred rows in front of it are which.
    assert.match(
      description,
      /`reading`/,
      "the description must name the per-row `reading` key, since the block mixes two states",
    );

    // 4. DERIVED IS WEAKER, AND WHY. The one claim that must never be softened:
    // a bridge that reported a derived reading as an annotation would make the
    // product's own adoption metric unreadable from the outside.
    assert.match(
      description,
      /no preconditions/,
      "the description must say what an authored @intent still buys over a derived reading",
    );

    // 5. THE CAP CANNOT HIDE THE DARK ROWS. The list is capped at 100 and the
    // unreadable population is the small one — an agent that did not know the
    // order would have to assume the corner it is looking for is past the cut.
    assert.match(
      description,
      /UNREADABLE ROWS COME FIRST/,
      "the description must state that unreadable rows lead the capped worklist",
    );
  });

  it("advertises the declared-layer mix on the tool description, declared-only and never inferred", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`latest_run\.layer_counts`/, "must name the key");
    for (const operand of ["unit", "integration", "request", "system", "undeclared"]) {
      assert.match(description, new RegExp("`" + operand + "`"), `must name the ${operand} operand`);
    }
    assert.match(description, /sum to `intent_readings\.recorded`/, "must state the sum");
    assert.match(description, /`null`, NOT five zeros/, "must state null-not-zeros");
    assert.match(description, /NEVER inferred from the directory path/, "must state declared-only");
    assert.match(description, /`undeclared` is NOT `unreadable`/, "must keep undeclared distinct from unreadable");
    assert.match(description, /`intent_layer`/, "must name the per-example key");
    assert.match(description, /`declared_intent`/, "must name the per-example key");
  });

  it("names layer_counts on each spec_files row and each repeated_descriptions row, in the description and the README", () => {
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const sentence =
      /`layer_counts` rides each row of `spec_directories`, each row of `spec_files` and each row of `repeated_descriptions` \(the same five operands, (?:\*\*)?declared only(?:\*\*)? and never inferred from the path, measured zeros, summing to that row's `recorded_count`\)/i;
    for (const [label, text] of [
      ["tool description", getRepositoryOverview.description],
      ["README", readme],
    ] as const) {
      assert.match(text.replace(/\s+/g, " "), sentence, `${label} must tie layer_counts to spec_files and repeated_descriptions rows`);
    }
  });

  it("ties layer_counts to every history[] row as a per-run series, null-not-zeros, differenced only across equal shard_count, in the description and the README", () => {
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const pins: Array<[RegExp, string]> = [
      [/Every `history\[\]` row (?:ALSO|also) carries `layer_counts` \(followed by `layer_durations`\)/, "tie layer_counts to history[] rows and name layer_durations as following it"],
      [/or `null` \((?:NOT|\*\*not\*\*) five zeros\) when that run stored no per-example rows/, "state null-not-zeros for history rows"],
      [/difference it only across rows of (?:EQUAL|\*equal\*) `shard_count`/, "state it is differenced only across rows of equal shard_count"],
    ];
    for (const [label, text] of [
      ["tool description", getRepositoryOverview.description],
      ["README", readme],
    ] as const) {
      for (const [re, what] of pins) {
        assert.match(text.replace(/\s+/g, " "), re, `${label} must ${what}`);
      }
    }
  });

  it("ties layer_durations to every history[] row as a per-run machine-time series (followed by the SPGD-2014 id, no longer the last key), null-not-zero, not wall clock, differenced only across equal shard_count AND timed_shard_count, in the description and the README", () => {
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const pins: Array<[RegExp, string]> = [
      // SPGD-2014 appended `id` after `layer_durations` on every history[] row,
      // so the "as its LAST key" claim this pin used to demand became a lie.
      // The pin now demands the tie WITHOUT the position claim, and asserts
      // below that neither surface still calls it the last key.
      [/Every `history\[\]` row (?:ALSO|also) carries `layer_durations`(?!\s+as its (?:\*\*)?(?:LAST|last))/, "tie layer_durations to history[] rows without a last-key claim"],
      [/each `\{total_seconds, timed_count\}`/, "name the per-layer shape"],
      [/`total_seconds` is `null`,? \(?(?:NOT|\*\*not\*\*) 0\)?,? for a layer with no timed example/, "state null-not-zero for history rows"],
      [/(?:machine time and NOT wall clock|machine\s+time and \*\*not\*\* wall clock)/, "state machine time, not wall clock"],
      [/(?:EQUAL|\*equal\*) `shard_count` (?:AND|\*\*and\*\*) (?:EQUAL|\*equal\*) `timed_shard_count`/, "state it is differenced only across equal shard_count AND equal timed_shard_count"],
      [/`layer_runtime_growth`[^.]*`layer_runtime_window_growth`[^.]*cannot give/, "tie it to the two-point growth blocks it complements"],
    ];
    for (const [label, text] of [
      ["tool description", getRepositoryOverview.description],
      ["README", readme],
    ] as const) {
      const flat = text.replace(/\s+/g, " ");
      for (const [re, what] of pins) {
        assert.match(flat, re, `${label} must ${what}`);
      }
      assert.doesNotMatch(flat, /`layer_counts` as its (?:\*\*)?(?:LAST|last)(?:\*\*)? key/, `${label} must not call layer_counts the last history[] key`);
      assert.doesNotMatch(flat, /`layer_durations` as its (?:\*\*)?(?:LAST|last)(?:\*\*)? key/, `${label} must not call layer_durations the last history[] key — SPGD-2014 appends id after it`);
    }
  });

  it("advertises the run id on latest_run and every history[] row as the delete handle", () => {
    const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
    const pins: Array<[RegExp, string]> = [
      // SPGD-2014: the run's primary key is now served, and it is the handle
      // `remove_repository_run` consumes. The sha-is-not-the-handle rule and
      // the console's `?run=<id>` precedent are part of the claim, and so is
      // the tie-break flip it makes honest.
      [/Every `history\[\]` row — and `latest_run` — (?:ALSO|also) carries `id`/, "tie id to latest_run AND history rows"],
      [/the handle `remove_repository_run` consumes/, "name remove_repository_run as the consumer"],
      [/`POST \/ingest` answers as `test_run_id`/, "tie it to the ingest response's handle"],
      [/A commit_sha deliberately is (?:NOT|\*\*not\*\*) this handle/, "state the sha-is-not-the-handle rule"],
      [/`history_window\.tie_break_served` honest at (?:TRUE|`true`)/, "state the tie_break_served flip"],
    ];
    for (const [label, text] of [
      ["tool description", getRepositoryOverview.description],
      ["README", readme],
    ] as const) {
      const flat = text.replace(/\s+/g, " ");
      for (const [re, what] of pins) {
        assert.match(flat, re, `${label} must ${what}`);
      }
    }
  });

  it("advertises latest_run.layer_durations as per-layer machine time, null-not-zero and not wall clock", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`latest_run\.layer_durations`/, "must name the key");
    assert.match(
      description,
      /`latest_run\.layer_durations`[^.]*sibling of `layer_counts`/,
      "must place it as a sibling of layer_counts",
    );
    assert.match(description, /`\{total_seconds, timed_count\}`/, "must name the per-layer shape");
    assert.match(
      description,
      /`total_seconds` is `null`, NOT 0, for a layer with no timed example/,
      "must state null-not-zero",
    );
    assert.match(description, /`timed_count`[^.]*denominator/, "must name timed_count as the denominator");
    assert.match(description, /machine time and NOT wall clock/, "must state machine time, not wall clock");
    assert.match(description, /exceed `duration_seconds`/, "must warn it can exceed duration_seconds");
    assert.match(description, /whole key is `null` when the run stored no per-example rows/, "must state the null key");
  });

  it("advertises layer_run_growth as a top-level sibling of directory_run_growth, null-not-zeros, with a state and a measured-zero change", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`layer_run_growth`/, "must name the key");
    assert.match(description, /`layer_run_growth_window`/, "must name the contract block");
    assert.match(
      description,
      /TOP-LEVEL siblings of `directory_run_growth`, NOT inside `latest_run`/,
      "must place the pair beside directory_run_growth, not inside latest_run",
    );
    assert.match(description, /ON THE LATEST RUN'S OWN BRANCH/, "must state the previous run is on the same branch");
    assert.match(
      description,
      /`null` in EVERY non-comparable state — NEVER a block of zeros/,
      "must state null-not-zeros",
    );
    assert.match(description, /`layer_run_growth_window\.state` names why/, "must name the state field");
    for (const state of ["no_latest_run", "no_previous_run", "assembled_differently", "comparable"]) {
      assert.match(description, new RegExp("`" + state + "`"), `must name state ${state}`);
    }
    assert.match(description, /`layer_run_growth_window\.comparable` is true exactly when `layer_run_growth` is non-null/, "must define comparable");
    assert.match(description, /`change: 0` — a measured\s+zero/, "must state change: 0 is a measured zero");
    assert.match(description, /`undeclared` is NOT `unreadable`; the operands carry no pyramid verdict/, "must keep undeclared distinct");

    const branch = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    assert.match(branch.branch!.description, /`layer_run_growth` \/ `layer_run_growth_window`/, "branch param must list the pair as branch-free");
  });

  it("advertises layer_growth as a branch-gated window pair beside directory_growth: two endpoints, null-not-zeros, eight states, measured-zero change, UNLOCKED by branch", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`layer_growth`/, "must name the key");
    assert.match(description, /`layer_growth_window`/, "must name the contract block");
    assert.match(
      description,
      /both TOP-LEVEL siblings of `directory_growth`, NOT inside `latest_run`/,
      "must place the pair beside directory_growth, not inside latest_run",
    );
    assert.match(
      description,
      /BRANCH-GATED[\s\S]*`layer_growth` is `null` and `layer_growth_window` reads `grouped: false` with `state: null`/,
      "must state the pair is branch-gated and null without branch",
    );
    assert.match(description, /no\s+all-branches fallback/, "must state there is no all-branches fallback");
    assert.match(description, /`layer_growth_window\.basis` is `"two_endpoints"`/, "must state the two-endpoints basis");
    assert.match(description, /NOT a series: an example added\s+in run 12 and removed in run 25 reads `change: 0`/, "must state it is not a series");
    assert.match(description, /same `baseline_commit_sha` and `runs_back`/, "must state the shared baseline walk");
    assert.match(
      description,
      /`layer_growth` is `null` in EVERY\s+non-comparable state — NEVER a block of zeros/,
      "must state null-not-zeros",
    );
    assert.match(description, /`layer_growth_window\.state` names why, one of eight/, "must name the state field and count");
    const states = [
      "anchor_unmeasured",
      "no_earlier_run",
      "no_measured_baseline",
      "no_comparable_composition",
      "neither_recorded",
      "baseline_unrecorded",
      "anchor_unrecorded",
      "comparable",
    ];
    const stateSentence = description.match(/`layer_growth_window\.state` names why, one of eight:([^.]*)\./);
    assert.ok(stateSentence, "must list the states in one sentence");
    const listed = [...stateSentence![1]!.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    assert.deepEqual(listed, states, "must list exactly the eight LayerWindowGrowth::STATES");
    assert.match(
      description,
      /`layer_growth_window\.comparable` is true exactly when\s+`layer_growth` is non-null/,
      "must define comparable",
    );
    assert.match(description, /`change: 0` — a measured zero, not an absence/, "must state change: 0 is a measured zero");
    assert.match(description, /sum to `anchor_recorded_count` minus `baseline_recorded_count`/, "must state the changes reconcile");
    assert.match(description, /`undeclared` is NOT `unreadable`; the operands carry no pyramid\s+verdict, so reading the drift is yours/, "must keep undeclared distinct");

    const props = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    const branchText = props["branch"]!.description;
    assert.match(
      branchText,
      /`layer_growth` with its contract block\s+`layer_growth_window`[\s\S]*UNLOCKED by `branch`[\s\S]*`null` without it/,
      "branch param must list the pair as UNLOCKED",
    );
    // The pair must NOT be in the branch-free list (the `need no branch` sentence).
    const branchFree = branchText.match(/the PREVIOUS RUN[\s\S]*?already carries them\./);
    assert.ok(branchFree, "branch param must keep the branch-free sentence");
    assert.doesNotMatch(branchFree![0], /layer_growth/, "layer_growth must not be listed among the branch-free pairs");
  });

  it("advertises layer_runtime_growth as a top-level sibling of directory_run_growth, null-not-zeros, with untimed states and a null-not-zero change", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`layer_runtime_growth`/, "must name the key");
    assert.match(description, /`layer_runtime_growth_window`/, "must name the contract block");
    assert.match(
      description,
      /both TOP-LEVEL siblings of `directory_run_growth`, NOT inside `latest_run`, exactly as the count pair is/,
      "must place the runtime pair beside directory_run_growth, not inside latest_run",
    );
    assert.match(
      description,
      /`layer_runtime_growth` is `null` in EVERY non-comparable state — NEVER a block of zeros/,
      "must state null-not-zeros",
    );
    assert.match(description, /`layer_runtime_growth_window\.state` names why/, "must name the state field");
    for (const state of ["neither_timed", "previous_untimed", "latest_untimed"]) {
      assert.match(description, new RegExp("`" + state + "`"), `must name state ${state}`);
    }
    assert.match(
      description,
      /`layer_runtime_growth_window\.comparable` is true exactly when `layer_runtime_growth` is non-null/,
      "must define comparable",
    );
    assert.match(
      description,
      /`change` is anchor minus baseline in seconds and is `null` — NOT 0 — when either side's layer was untimed/,
      "must state change is null, not 0, when a side is untimed",
    );
    assert.match(description, /SUM of machine time, NOT wall clock/, "must state machine time, not wall clock");
    assert.match(
      description,
      /changing its declared `@intent` layer reads as one layer gaining time and another losing it/,
      "must warn about layer re-declaration",
    );

    const branch = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    assert.match(
      branch.branch!.description,
      /`layer_runtime_growth` \/ `layer_runtime_growth_window`/,
      "branch param must list the runtime pair as branch-free",
    );
  });

  it("advertises the window-grain TIME pairs layer_/directory_runtime_window_growth: branch-gated, two_endpoints, null-not-zeros, eleven states", () => {
    const description = getRepositoryOverview.description;

    for (const key of [
      "layer_runtime_window_growth",
      "layer_runtime_window_growth_window",
      "directory_runtime_window_growth",
      "directory_runtime_window_growth_window",
    ]) {
      assert.ok(description.includes(`\`${key}\``), `must name \`${key}\``);
    }
    assert.match(description, /TOP-LEVEL siblings of `directory_growth` and `layer_growth`, NOT inside `latest_run`/);
    assert.match(
      description,
      /BRANCH-GATED[\s\S]*without `branch` both growth keys are `null` and both window\s+blocks read `grouped: false` with `state: null`/,
      "must state branch-gating",
    );
    assert.match(description, /basis` is `"two_endpoints"`[\s\S]*NOT a\s+series/, "must state two_endpoints, not a series");
    assert.match(description, /same walk as `directory_growth`[\s\S]*`baseline_commit_sha` and `runs_back`/, "must state the shared baseline walk");
    assert.match(
      description,
      /Each growth key is `null` in EVERY\s+non-comparable state — NEVER a block of zeros/,
      "must state null-not-zeros",
    );
    assert.match(description, /one of eleven/, "must state the count of states");
    for (const state of [
      "anchor_unmeasured",
      "no_earlier_run",
      "no_measured_baseline",
      "no_comparable_composition",
      "neither_recorded",
      "baseline_unrecorded",
      "anchor_unrecorded",
      "neither_timed",
      "baseline_untimed",
      "anchor_untimed",
      "comparable",
    ]) {
      assert.ok(description.includes(`\`${state}\``), `must name state \`${state}\``);
    }
    assert.match(
      description,
      /`change` is anchor minus baseline in seconds\s+and is `null` — NOT 0 — when either end was untimed/,
      "must state change is null, not 0, when an end is untimed",
    );
    assert.match(description, /SUM of machine time, NOT wall clock/, "must state machine time, not wall clock");
    assert.match(description, /no verdict is given on a slow layer or area/, "must state no verdict");
    assert.match(
      description,
      /window grain of `layer_runtime_growth` and `directory_runtime_growth`/,
      "must distinguish from the previous-run pairs",
    );
    assert.match(description, /that pair\s+is narrowed by `layer`; `layer_runtime_window_growth` is NOT/, "must state which pair `layer` narrows");

    const props = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    const branchText = props["branch"]!.description;
    assert.match(
      branchText,
      /UNLOCKED by `branch`[\s\S]*`layer_runtime_window_growth` \/ `layer_runtime_window_growth_window`[\s\S]*`directory_runtime_window_growth` \/ `directory_runtime_window_growth_window`[\s\S]*`null` without `branch`/,
      "branch param must list both TIME pairs as UNLOCKED",
    );
    const branchFree = branchText.match(/the PREVIOUS RUN[\s\S]*?already carries them\./);
    assert.ok(branchFree, "branch param must keep the branch-free sentence");
    assert.doesNotMatch(branchFree![0], /runtime_window_growth/, "window TIME pairs must not be among the branch-free pairs");

    const layerText = props["layer"]!.description;
    assert.match(
      layerText,
      /WINDOW GRAIN[\s\S]*`directory_runtime_window_growth`[\s\S]*`layer_runtime_window_growth` is NOT narrowed/,
      "layer param must place directory_runtime_window_growth at WINDOW GRAIN and say layer_runtime_window_growth is not narrowed",
    );
  });

  it("advertises the window FILE drill-ins directory_file_growth / directory_runtime_window_file_growth: gated on branch AND spec_directory, two_endpoints, null-not-zeros", () => {
    const description = getRepositoryOverview.description;

    for (const key of [
      "directory_file_growth",
      "directory_file_growth_window",
      "directory_runtime_window_file_growth",
      "directory_runtime_window_file_growth_window",
    ]) {
      assert.ok(description.includes(`\`${key}\``), `must name \`${key}\``);
    }
    assert.match(description, /FILE grain of `directory_growth`\s+and `directory_runtime_window_growth`/, "must place them as the file grain");
    assert.match(
      description,
      /`null` unless `branch` AND\s+`spec_directory` are both asked/,
      "must state the branch + spec_directory gate",
    );
    assert.match(description, /`basis` is\s+`"two_endpoints"`[\s\S]*NOT a series/, "must state two_endpoints, not a series");
    assert.match(description, /a MOVED file reads as one removed file beside one new file/, "must state the moved-file reading");
    assert.match(description, /PARENT area block's verdict/, "must state state is the parent's verdict");
    assert.match(description, /the eight states of `directory_growth_window`/, "must state the eight count states");
    assert.match(description, /the eleven of\s+`directory_runtime_window_growth_window`/, "must state the eleven time states");
    assert.match(description, /`new_file`|new_file, removed_file/, "must name the per-row new/removed flags");
    assert.match(description, /`change` is `null` — NOT 0 — for a new,\s+removed or untimed end/, "time change is null, not 0");
    assert.match(description, /`baseline_timed_count` and `anchor_timed_count`/, "must name the timed denominators");
    assert.match(description, /counted BEFORE the `limit`/, "file_count is counted before the limit");
    assert.match(description, /plus `layer` ONLY when `layer`\s+was asked/, "layer echoed only when asked");

    const props = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    const branchText = props["branch"]!.description;
    assert.match(
      branchText,
      /`directory_file_growth` \/ `directory_file_growth_window`[\s\S]*`directory_runtime_window_file_growth` \/ `directory_runtime_window_file_growth_window`[\s\S]*`null` without `branch` and also without `spec_directory`/,
      "branch param must list both file drill-ins as UNLOCKED and gated on spec_directory",
    );
    const branchFree = branchText.match(/the PREVIOUS RUN[\s\S]*?already carries them\./);
    assert.ok(branchFree, "branch param must keep the branch-free sentence");
    assert.doesNotMatch(branchFree![0], /file_growth/, "window file drill-ins must not be among the branch-free pairs");

    const specDirText = props["spec_directory"]!.description;
    assert.doesNotMatch(specDirText, /opens THREE blocks, each/, "spec_directory must not claim only THREE blocks without the window qualifier");
    assert.match(specDirText, /THREE blocks at run grain/, "spec_directory must qualify the three as run grain");
    assert.match(
      specDirText,
      /`branch` is also asked it opens TWO more, at window grain: `directory_file_growth`[\s\S]*`directory_runtime_window_file_growth`/,
      "spec_directory must name the two window-grain blocks gated on branch",
    );

    const layerText = props["layer"]!.description;
    assert.match(
      layerText,
      /WINDOW GRAIN[\s\S]*`directory_file_growth`[\s\S]*`directory_runtime_window_file_growth`[\s\S]*`layer_runtime_window_growth` is NOT narrowed/,
      "layer param must place both file drill-ins at WINDOW GRAIN",
    );
  });

  it("advertises declared_layers on both unstable_tests lists, with [] semantics and declared-only provenance", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`declared_layers`/, "must name the key");
    assert.match(description, /`unstable_tests\.rows\[\]`/, "must name the ranking list");
    assert.match(description, /`unstable_tests\.shared_description_rows\[\]`/, "must name the shared-description list");
    assert.match(description, /sorted DISTINCT set of `@intent layer:` values/, "must define the set");
    assert.match(description, /`\[\]` means no run in the window declared one[^.]*NOT `unreadable`[^.]*NOT a measured `unit`/, "must state [] semantics");
    assert.match(description, /partially annotated test lists only what was declared/, "must state partial annotation");
    assert.match(description, /more than one entry means the test changed layer mid-window/, "must state multi-entry meaning");
    assert.match(description, /DECLARED-ONLY[^.]*never inferred from the spec path or `files_seen`/, "must state declared-only");

    const props = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    assert.match(
      props["unstable_test"]!.description,
      /drill-in rows do NOT carry a layer[^.]*read `declared_layers` off the ranking row/,
      "unstable_test param must say the drill-in has no layer",
    );
  });

  it("advertises slowest_tests / slowest_tests_window, its four states, anchor_run and declared_layers, and that branch gates it", () => {
    const description = getRepositoryOverview.description;

    assert.match(description, /`slowest_tests_window`/, "must name the window block");
    assert.match(description, /`slowest_tests`/, "must name the ranking block");
    assert.match(description, /DIFFERENT GRAIN from `latest_run\.slowest_examples`/, "must contrast with slowest_examples");
    assert.match(description, /one row per DURABLE test/, "must state the durable-test grain");
    for (const state of ["no_runs", "unrecorded", "unresolved", "ranked"]) {
      assert.ok(description.includes(`\`${state}\``), `must name state ${state}`);
    }
    assert.match(description, /Only `ranked` with `rows: \[\]` means nothing in the suite is slow/, "must state the empty-rows rule");
    assert.match(description, /`anchor_run`/, "must name anchor_run");
    assert.match(description, /absent\s+from the newest run is NOT listed/, "must state the anchor partition");
    assert.match(description, /`truncated` \/ `unexamined_count` \/ `limit`/, "must name the cap disclosure");
    assert.match(description, /`null` — NOT `0`/, "must state null vs 0 on the count keys");
    assert.match(description, /`slowest_tests\.rows\[\]` row carries[\s\S]*`declared_layers`[\s\S]*DECLARED-ONLY/, "must name declared_layers on the rows");
    assert.match(description, /BOTH are `null` without `branch`/, "must state branch gates the pair");

    const props = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;
    assert.match(
      props["branch"]!.description,
      /UNLOCKS three blocks[\s\S]*`slowest_tests` together with its `slowest_tests_window`/,
      "branch param must list slowest_tests among the unlocked blocks",
    );
  });

  it("lists eight fields on the per-example drill-ins and contrasts the unannotated worklist's six", () => {
    const props = (getRepositoryOverview.inputSchema.properties ?? {}) as Record<string, { description: string }>;

    for (const name of ["spec_file", "repeated_description"]) {
      assert.match(props[name]!.description, /`intent_layer` and `declared_intent` \(EIGHT fields\)/, name);
    }
    assert.match(props["spec_directory"]!.description, /`layer_counts`/);
    assert.match(
      props["unannotated_examples"]!.description,
      /SIX fields.*which carry\s+EIGHT/s,
      "the unannotated_examples contrast must say the drill-ins carry eight",
    );
  });

  // The same correction at the TOOL description's grain, which is what an agent
  // reads before it decides whether to call at all — and the one place
  // `intent_readings` can be advertised, since it rides every response and has
  // no parameter of its own to hang a description on.
  it("advertises the three readings on the tool description, with no flag to pass", () => {
    const description = getRepositoryOverview.description;

    assert.match(
      description,
      /`latest_run\.intent_readings`/,
      "the tool description must name the key, because it has no parameter to be documented under",
    );
    assert.match(
      description,
      /Never read `total_specs - annotated_specs` as that population/,
      "the tool description must refuse the subtraction as a count of what SpecGuard cannot see — " +
        "that is the reading this correction exists to end",
    );
    // And the old sentence is gone rather than merely outnumbered by new ones.
    assert.doesNotMatch(
      description,
      /tests SpecGuard CANNOT see/,
      "the tool description must no longer call the unannotated population the tests SpecGuard " +
        "cannot see",
    );
  });

  it("blames the ARGUMENT for a bad type, not the deployment", async () => {
    // Note the context: no endpoint, no key, no `ENV` at all. The seven
    // coercions run before `requireApiConfig`, so this refusal happens on a
    // server where no deployment could have been contacted — which
    // is exactly why the class it throws matters.
    const error = await rejects(
      getRepositoryOverview.run({ branch: 7 }, toolContext()),
      /`branch` must be a string/,
    );

    assert.ok(error instanceof ArgumentError, `expected an ArgumentError, got ${error.name}`);

    // The leg that makes this bite. Without it the example passes against the
    // code this ticket exists to change, and pins the defect instead of the fix:
    // `ApiError` is read elsewhere in this codebase as "the deployment
    // misbehaved" (the `instanceof ApiError` rethrow in `fetchWithTimeout`'s
    // catch in `src/support/specguard-api.ts` branches on it), so any consumer
    // that grows a retry or a "SpecGuard may be down" message off that class
    // would apply it to the agent's own malformed argument, which no retry
    // can fix.
    assert.ok(
      !(error instanceof ApiError),
      "a wrong-typed argument is not the deployment refusing — nothing was contacted",
    );

    // Still an expected failure rather than a defect, so it crosses `runTool`'s
    // boundary as the agent's own fixable mistake.
    assert.ok(error instanceof SpecGuardMcpError);
    assert.doesNotMatch(error.message, /bug in the bridge/);
  });
});

/**
 * Every one of these messages ends by telling the operator to go and check the
 * endpoint variable — so each has to name the variable they actually set.
 *
 * The endpoint check in `requireApiConfig` learned this first; the HTTP client
 * one layer out did not, and said `SPECGUARD_ENDPOINT` unconditionally. Someone
 * who followed the SPGD-310 brief and set `SPECGUARD_URL` was sent to fix a
 * variable that does not exist in their config. These pin the whole set rather
 * than the one message that prompted the fix, because the next HTTP tool
 * inherits `ApiConfig` and should inherit the naming with it.
 */
describe("get_repository_overview — diagnostics name the variable the operator set", () => {
  const VIA_ALIAS = { SPECGUARD_URL: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_test" };

  const unreachable = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof globalThis.fetch;

  const cases: ReadonlyArray<{ what: string; context: () => Parameters<typeof getRepositoryOverview.run>[1]; expect: RegExp }> = [
    {
      what: "unreachable deployment",
      context: () => toolContext({ env: VIA_ALIAS, fetch: unreachable }),
      expect: /Check SPECGUARD_URL and that the deployment is reachable/,
    },
    {
      what: "404",
      context: () => toolContext({ env: VIA_ALIAS, fetch: stubFetch({ status: 404 }).fetch }),
      expect: /Check that SPECGUARD_URL is the deployment's root URL/,
    },
    {
      what: "200 with a non-JSON body",
      context: () => toolContext({ env: VIA_ALIAS, fetch: stubFetch({ body: "<html>login</html>" }).fetch }),
      expect: /Check that SPECGUARD_URL points at a SpecGuard deployment/,
    },
  ];

  for (const { what, context, expect } of cases) {
    it(`names SPECGUARD_URL, not SPECGUARD_ENDPOINT, for ${what}`, async () => {
      const error = await rejects(getRepositoryOverview.run({}, context()), expect);

      assert.doesNotMatch(error.message, /SPECGUARD_ENDPOINT/);
    });
  }

  it("still says SPECGUARD_ENDPOINT when that is the variable in use", async () => {
    await rejects(
      getRepositoryOverview.run({}, toolContext({ env: ENV, fetch: unreachable })),
      /Check SPECGUARD_ENDPOINT and that the deployment is reachable/,
    );
  });
});
