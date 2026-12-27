import assert from "node:assert/strict";
import { describe, it } from "node:test";
import findTestsNearBehavior from "../../src/tools/find-tests-near-behavior.js";
import getRepositoryOverview from "../../src/tools/repository-overview.js";
import nearDuplicateClusters from "../../src/tools/near-duplicate-clusters.js";
import type { ToolDefinition } from "../../src/tools/types.js";
import { rejects, stubRoutedFetch, toolContext } from "../support/stubs.js";

/**
 * A repository-less ask under ONLY a member key (`sga_…` / `sgu_…`) does the
 * lookup itself: the list the key reaches, then the one repository it names.
 * Several repositories, or none, are refused with the real cause and the
 * `repository` remedy — never with a variable to set or a key to mint.
 */

const ENDPOINT = "https://sg.example.com";
const AGENT_ENV = { SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_test" };
const USER_ENV = { SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_test" };
const BOTH_ENV = { ...USER_ENV, SPECGUARD_AGENT_API_KEY: "sga_test" };
const SGK_ENV = { SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_API_KEY: "sgk_test" };

const ONE = JSON.stringify({ repositories: [{ id: 42, full_name: "acme/app" }] });
const SEVERAL = JSON.stringify({
  repositories: [
    { id: 42, full_name: "acme/app" },
    { id: 43, full_name: "acme/billing" },
  ],
});
const EMPTY = JSON.stringify({ repositories: [] });
const PLURAL = JSON.stringify({ repository: { id: 42, full_name: "acme/app" }, latest_run: null });

const TOOLS: ReadonlyArray<{ name: string; tool: ToolDefinition; args: Record<string, unknown> }> = [
  { name: "get_repository_overview", tool: getRepositoryOverview, args: {} },
  { name: "near_duplicate_clusters", tool: nearDuplicateClusters, args: {} },
  { name: "find_tests_near_behavior", tool: findTestsNearBehavior, args: { behavior: "rejects x" } },
];

for (const { name, tool, args } of TOOLS) {
  describe(`${name} — repository-less ask under a member key`, () => {
    for (const [label, env, token] of [
      ["agent", AGENT_ENV, "Bearer sga_test"],
      ["user", USER_ENV, "Bearer sgu_test"],
      ["agent preferred over user", BOTH_ENV, "Bearer sga_test"],
    ] as const) {
      it(`lists the repositories, then reads the one the ${label} key reaches`, async () => {
        const http = stubRoutedFetch({
          "/api/v1/repositories": { body: ONE },
          "/api/v1/repositories/42": { body: PLURAL },
        });

        const result = await tool.run(args, toolContext({ env, fetch: http.fetch }));

        assert.equal(http.requests.length, 2);
        assert.equal(new URL(http.requests[0]?.url ?? "").pathname, "/api/v1/repositories");
        assert.equal(new URL(http.requests[1]?.url ?? "").pathname, "/api/v1/repositories/42");
        // The list carries the same credential the plural request does.
        assert.equal(http.requests[0]?.headers["authorization"], token);
        assert.equal(http.requests[1]?.headers["authorization"], token);
        assert.deepEqual(result.structured, JSON.parse(PLURAL));
      });
    }

    it("lists every full_name and the next step when the key reaches several, naming no variable", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { body: SEVERAL } });

      const error = await rejects(
        tool.run(args, toolContext({ env: AGENT_ENV, fetch: http.fetch })),
        /acme\/app/,
      );

      assert.match(error.message, /acme\/billing/);
      assert.match(error.message, /Pass `repository`/);
      assert.match(error.message, /owner\/name/);
      assert.doesNotMatch(error.message, /SPECGUARD_API_KEY/);
      assert.doesNotMatch(error.message, /sgk_/);
      assert.equal(http.requests.length, 1, "only the list is requested");
    });

    it("says the key reaches no repository when the list is empty", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { body: EMPTY } });

      const error = await rejects(
        tool.run(args, toolContext({ env: USER_ENV, fetch: http.fetch })),
        /reaches no repository/,
      );

      assert.doesNotMatch(error.message, /SPECGUARD_API_KEY/);
      assert.equal(http.requests.length, 1);
    });

    it("hands the list's own refusal to describeFailure instead of swallowing it", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { status: 401, body: "{}" } });

      const error = await rejects(
        tool.run(args, toolContext({ env: AGENT_ENV, fetch: http.fetch })),
        /401/,
      );

      assert.equal(http.requests.length, 1);
      assert.ok(error.message.length > 0);
    });

    it("leaves a named repository on the plural path with NO list request", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories/7": { body: PLURAL } });

      await tool.run({ ...args, repository: "7" }, toolContext({ env: AGENT_ENV, fetch: http.fetch }));

      assert.deepEqual(
        http.requests.map((request) => new URL(request.url).pathname),
        ["/api/v1/repositories/7"],
      );
    });

    it("leaves the sgk_ slot on the singular path with NO list request", async () => {
      const http = stubRoutedFetch({ "/api/v1/repository": { body: PLURAL } });

      await tool.run(args, toolContext({ env: SGK_ENV, fetch: http.fetch }));

      assert.deepEqual(
        http.requests.map((request) => new URL(request.url).pathname),
        ["/api/v1/repository"],
      );
    });

    it("keeps the nothing-held message, with no request", async () => {
      const http = stubRoutedFetch({});

      await rejects(
        tool.run(args, toolContext({ env: { SPECGUARD_ENDPOINT: ENDPOINT }, fetch: http.fetch })),
        /SPECGUARD_API_KEY is not set/,
      );

      assert.equal(http.requests.length, 0);
    });
  });
}
