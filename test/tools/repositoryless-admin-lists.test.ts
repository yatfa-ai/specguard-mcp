import assert from "node:assert/strict";
import { describe, it } from "node:test";
import listRepositoryAgentKeys from "../../src/tools/list-repository-agent-keys.js";
import listRepositoryAgentKeysPresentedRevoked from "../../src/tools/list-repository-agent-keys-presented-revoked.js";
import listRepositoryApiKeys from "../../src/tools/list-repository-api-keys.js";
import listRepositoryMembers from "../../src/tools/list-repository-members.js";
import type { ToolDefinition } from "../../src/tools/types.js";
import { rejects, stubRoutedFetch, toolContext } from "../support/stubs.js";

/**
 * SPGD-2215: the four read-only administration lists take `repository_id` as an
 * OPTIONAL argument. Omitted, the one repository the key reaches is used; several
 * is refused with every `full_name` and `repository_id` as the next step; none
 * says so. Named, the call is the single request it always was.
 */

const ENDPOINT = "https://sg.example.com";
const AGENT_ENV = { SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_test" };
const USER_ENV = { SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_test" };
const BOTH_ENV = { ...USER_ENV, SPECGUARD_AGENT_API_KEY: "sga_test" };

const ONE = JSON.stringify({ repositories: [{ id: 42, full_name: "acme/app" }] });
const SEVERAL = JSON.stringify({
  repositories: [
    { id: 42, full_name: "acme/app" },
    { id: 43, full_name: "acme/billing" },
  ],
});
const EMPTY = JSON.stringify({ repositories: [] });
const NO_ID = JSON.stringify({ repositories: [{ full_name: "acme/app" }] });

const TOOLS: ReadonlyArray<{ name: string; tool: ToolDefinition; suffix: string }> = [
  { name: "list_repository_members", tool: listRepositoryMembers, suffix: "members" },
  { name: "list_repository_api_keys", tool: listRepositoryApiKeys, suffix: "api_keys" },
  { name: "list_repository_agent_keys", tool: listRepositoryAgentKeys, suffix: "agent_keys" },
  {
    name: "list_repository_agent_keys_presented_revoked",
    tool: listRepositoryAgentKeysPresentedRevoked,
    suffix: "agent_keys/presented_revoked",
  },
];

for (const { name, tool, suffix } of TOOLS) {
  describe(`${name} — repository_id omitted`, () => {
    const ANSWER = JSON.stringify({ rows: [{ id: 1 }] });

    it("does not require repository_id in its schema", () => {
      assert.equal(tool.inputSchema.required?.includes("repository_id") ?? false, false);
      assert.ok("repository_id" in (tool.inputSchema.properties ?? {}));
    });

    it("says to omit repository_id when the key reaches exactly one repository", () => {
      const property = (tool.inputSchema.properties as Record<string, { description?: string }>)[
        "repository_id"
      ];
      assert.match(tool.description, /Omit it when the key reaches exactly one repository/);
      assert.match(property?.description ?? "", /Omit it when the key reaches exactly one repository/);
    });

    for (const [label, env, token] of [
      ["agent", AGENT_ENV, "Bearer sga_test"],
      ["user", USER_ENV, "Bearer sgu_test"],
      ["agent preferred over user", BOTH_ENV, "Bearer sga_test"],
    ] as const) {
      it(`lists the repositories, then asks about the one the ${label} key reaches`, async () => {
        const http = stubRoutedFetch({
          "/api/v1/repositories": { body: ONE },
          [`/api/v1/repositories/42/${suffix}`]: { body: ANSWER },
        });

        const result = await tool.run({}, toolContext({ env, fetch: http.fetch }));

        assert.deepEqual(
          http.requests.map((request) => new URL(request.url).pathname),
          ["/api/v1/repositories", `/api/v1/repositories/42/${suffix}`],
        );
        assert.equal(http.requests[0]?.headers["authorization"], token);
        assert.equal(http.requests[1]?.headers["authorization"], token);
        assert.deepEqual(result.structured, JSON.parse(ANSWER));
      });
    }

    it("treats a blank repository_id as omitted", async () => {
      const http = stubRoutedFetch({
        "/api/v1/repositories": { body: ONE },
        [`/api/v1/repositories/42/${suffix}`]: { body: ANSWER },
      });

      await tool.run({ repository_id: "  " }, toolContext({ env: USER_ENV, fetch: http.fetch }));

      assert.equal(http.requests.length, 2);
    });

    it("lists every full_name and names repository_id when the key reaches several", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { body: SEVERAL } });

      const error = await rejects(
        tool.run({}, toolContext({ env: AGENT_ENV, fetch: http.fetch })),
        /acme\/app/,
      );

      assert.match(error.message, /acme\/billing/);
      assert.match(error.message, /Pass `repository_id`/);
      assert.doesNotMatch(error.message, /Pass `repository`[^_]/);
      assert.doesNotMatch(error.message, /SPECGUARD_[A-Z_]*KEY/);
      assert.doesNotMatch(error.message, /sgk_/);
      assert.equal(http.requests.length, 1, "no request reaches the member endpoint");
    });

    it("says the key reaches no repository when the list is empty", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { body: EMPTY } });

      const error = await rejects(
        tool.run({}, toolContext({ env: USER_ENV, fetch: http.fetch })),
        /reaches no repository/,
      );

      assert.doesNotMatch(error.message, /SPECGUARD_[A-Z_]*KEY/);
      assert.equal(http.requests.length, 1);
    });

    it("names repository_id when the one repository comes back without an id", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { body: NO_ID } });

      await rejects(
        tool.run({}, toolContext({ env: USER_ENV, fetch: http.fetch })),
        /Pass `repository_id` explicitly/,
      );

      assert.equal(http.requests.length, 1);
    });

    it("hands the list's own refusal to describeFailure instead of swallowing it", async () => {
      const http = stubRoutedFetch({ "/api/v1/repositories": { status: 401, body: "{}" } });

      await rejects(tool.run({}, toolContext({ env: AGENT_ENV, fetch: http.fetch })), /401/);

      assert.equal(http.requests.length, 1);
    });

    it("sends exactly one request, with NO list lookup, when repository_id is supplied", async () => {
      const http = stubRoutedFetch({ [`/api/v1/repositories/7/${suffix}`]: { body: ANSWER } });

      await tool.run({ repository_id: "7" }, toolContext({ env: AGENT_ENV, fetch: http.fetch }));

      assert.deepEqual(
        http.requests.map((request) => new URL(request.url).pathname),
        [`/api/v1/repositories/7/${suffix}`],
      );
    });

    it("keeps the nothing-held message, with no request", async () => {
      const http = stubRoutedFetch({});

      await rejects(
        tool.run({}, toolContext({ env: { SPECGUARD_ENDPOINT: ENDPOINT }, fetch: http.fetch })),
        /SPECGUARD_AGENT_API_KEY|SPECGUARD_USER_API_KEY/,
      );

      assert.equal(http.requests.length, 0);
    });
  });
}
