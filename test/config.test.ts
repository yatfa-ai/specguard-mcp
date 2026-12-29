import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_LINT_COMMAND,
  DEFAULT_REQUEST_TIMEOUT_MS,
  loadConfig,
  requireAgentApiConfig,
  requireApiConfig,
  requireEndpointApiConfig,
  requireUserApiConfig,
  requireUserOrAgentApiConfig,
  tokenise,
} from "../src/config.js";
import { ConfigError } from "../src/errors.js";

describe("loadConfig", () => {
  it("never throws on an empty environment, so the server always starts", () => {
    const config = loadConfig({});

    assert.equal(config.endpoint, undefined);
    assert.equal(config.apiKey, undefined);
    assert.equal(config.userApiKey, undefined);
    assert.equal(config.agentApiKey, undefined);
    assert.deepEqual(config.lintCommand, DEFAULT_LINT_COMMAND);
    assert.equal(config.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
  });

  /**
   * The property, over the whole variable set rather than over the two that
   * happened to be interesting when it was written.
   *
   * A templated MCP client `env` block with every key present and only some
   * filled in is the ordinary way to produce this, and "never throws" is what
   * keeps the lint tool — which needs none of these — reachable for an operator
   * whose deployment config is half-written. Every variable this file reads is
   * enumerated, so a variable added later is covered by extending one array.
   */
  it("never throws when EVERY variable is present but blank, and reads none of them", () => {
    const variables = [
      "SPECGUARD_ENDPOINT",
      "SPECGUARD_URL",
      "SPECGUARD_API_KEY",
      "SPECGUARD_USER_API_KEY",
      "SPECGUARD_AGENT_API_KEY",
      "SPECGUARD_LINT_COMMAND",
      "SPECGUARD_TIMEOUT_MS",
    ];

    for (const blank of ["", "   ", "\t"]) {
      const env: NodeJS.ProcessEnv = {};
      for (const name of variables) env[name] = blank;

      const config = loadConfig(env);

      assert.equal(config.endpoint, undefined);
      assert.equal(config.endpointVariable, undefined);
      assert.equal(config.apiKey, undefined);
      assert.equal(config.userApiKey, undefined);
      assert.equal(config.agentApiKey, undefined);
      assert.deepEqual(config.lintCommand, DEFAULT_LINT_COMMAND);
      assert.equal(config.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    }
  });

  /**
   * The third slot, and the same two properties the second slot's test pins:
   * it is read from its OWN variable with the shared blank-is-unset rule, and
   * it is a slot rather than a rename — setting it must never look like setting
   * either sibling, because the deployment refuses each prefix kind in the
   * other's place before it reads a table.
   */
  it("reads the agent key from its own variable, and applies the same blank-is-unset rule", () => {
    assert.equal(loadConfig({ SPECGUARD_AGENT_API_KEY: "sga_abc" }).agentApiKey, "sga_abc");
    assert.equal(loadConfig({ SPECGUARD_AGENT_API_KEY: "   " }).agentApiKey, undefined);

    const agentOnly = loadConfig({ SPECGUARD_AGENT_API_KEY: "sga_abc" });
    assert.equal(agentOnly.apiKey, undefined);
    assert.equal(agentOnly.userApiKey, undefined);

    const repositoryOnly = loadConfig({ SPECGUARD_API_KEY: "sgk_abc" });
    assert.equal(repositoryOnly.agentApiKey, undefined);
    const userOnly = loadConfig({ SPECGUARD_USER_API_KEY: "sgu_abc" });
    assert.equal(userOnly.agentApiKey, undefined);

    // And all three at once is the ordinary state of an operator who uses every
    // kind of tool — not a conflict: each kind of tool reads its own slot and
    // never a neighbour's.
    const allThree = loadConfig({
      SPECGUARD_API_KEY: "sgk_abc",
      SPECGUARD_USER_API_KEY: "sgu_abc",
      SPECGUARD_AGENT_API_KEY: "sga_abc",
    });
    assert.equal(allThree.apiKey, "sgk_abc");
    assert.equal(allThree.userApiKey, "sgu_abc");
    assert.equal(allThree.agentApiKey, "sga_abc");
  });

  /**
   * Two slots, read independently — because SpecGuard's two credentials refuse
   * each other's endpoints before any table is read, so an operator using both
   * kinds of tool needs both values present at once.
   */
  it("reads the user key from its own variable, and applies the same blank-is-unset rule", () => {
    assert.equal(loadConfig({ SPECGUARD_USER_API_KEY: "sgu_abc" }).userApiKey, "sgu_abc");
    assert.equal(loadConfig({ SPECGUARD_USER_API_KEY: "   " }).userApiKey, undefined);

    // Neither variable is read for the other: setting one must never look like
    // setting both, which is the whole reason there are two.
    const repositoryOnly = loadConfig({ SPECGUARD_API_KEY: "sgk_abc" });
    assert.equal(repositoryOnly.apiKey, "sgk_abc");
    assert.equal(repositoryOnly.userApiKey, undefined);

    const userOnly = loadConfig({ SPECGUARD_USER_API_KEY: "sgu_abc" });
    assert.equal(userOnly.apiKey, undefined);
    assert.equal(userOnly.userApiKey, "sgu_abc");
  });

  /**
   * Prefix classification, at the filing grain: each value is filed into its
   * KIND's slot whatever variable it was set under, because the deployment
   * reads the token's prefix before any table — so a valid key works under
   * whichever of the three names its operator filed it in, instead of the
   * tool needing it reporting the variable as unset.
   */
  it("files an sga_ value under SPECGUARD_API_KEY into the agent slot", () => {
    const config = loadConfig({ SPECGUARD_API_KEY: "sga_x" });

    assert.equal(config.agentApiKey, "sga_x");
    assert.equal(config.apiKey, undefined);
    assert.equal(config.userApiKey, undefined);
  });

  it("files an sgu_ value under SPECGUARD_API_KEY into the user slot", () => {
    const config = loadConfig({ SPECGUARD_API_KEY: "sgu_x" });

    assert.equal(config.userApiKey, "sgu_x");
    assert.equal(config.apiKey, undefined);
  });

  it("files an sgk_ value under SPECGUARD_USER_API_KEY into the repository slot", () => {
    const config = loadConfig({ SPECGUARD_USER_API_KEY: "sgk_x" });

    assert.equal(config.apiKey, "sgk_x");
    assert.equal(config.userApiKey, undefined);
    assert.equal(config.agentApiKey, undefined);
  });

  /**
   * The canonical-wins half of the filing rule: the misplaced key never
   * displaces the one in its own variable, and — because it lost the only
   * slot its kind has — it is filed nowhere at all.
   */
  it("keeps the canonical key when a misplaced key of the same kind sits in another variable", () => {
    const config = loadConfig({
      SPECGUARD_API_KEY: "sga_misplaced",
      SPECGUARD_AGENT_API_KEY: "sga_own",
    });

    assert.equal(config.agentApiKey, "sga_own");
    assert.equal(config.apiKey, undefined);
    assert.equal(config.userApiKey, undefined);
  });

  it("keeps every canonical slot intact when a stray key sits in a wrong variable beside them", () => {
    // An existing, correctly-filed setup plus one stray: the two canonical
    // keys keep their slots byte-identically, and the stray fills no slot
    // because the kind's slot is already taken by the canonical key — a
    // working setup never changes shape because someone parked a spare value
    // in a wrong variable.
    const config = loadConfig({
      SPECGUARD_API_KEY: "sgk_abc",
      SPECGUARD_AGENT_API_KEY: "sga_abc",
      SPECGUARD_USER_API_KEY: "sgk_stray",
    });

    assert.equal(config.apiKey, "sgk_abc");
    assert.equal(config.userApiKey, undefined);
    assert.equal(config.agentApiKey, "sga_abc");
  });

  /**
   * The unclassified value: no prefix names it, so the filing has no kind to
   * route it by and leaves it in the slot of the variable it was set in —
   * the deployment stays the authority on whether the token is acceptable,
   * and a diagnostic about a 401 keeps pointing at the variable it was read
   * from.
   */
  it("leaves a value no prefix names in its own variable's slot", () => {
    const stray = loadConfig({ SPECGUARD_API_KEY: "banana" });
    assert.equal(stray.apiKey, "banana");
    assert.equal(stray.userApiKey, undefined);
    assert.equal(stray.agentApiKey, undefined);

    const strayAgent = loadConfig({ SPECGUARD_AGENT_API_KEY: "banana" });
    assert.equal(strayAgent.agentApiKey, "banana");
    assert.equal(strayAgent.apiKey, undefined);

    const strayUser = loadConfig({ SPECGUARD_USER_API_KEY: "banana" });
    assert.equal(strayUser.userApiKey, "banana");
  });

  /**
   * Both passes at once: the unprefixed value stays in its own slot (pass
   * one), and the misplaced prefixed key fills its kind's empty slot beside
   * it (pass two) — so an operator with a real repository key and a
   * half-remembered variable name loses nothing.
   */
  it("files a misplaced key into an empty kind slot even when another variable holds an unclassifiable value", () => {
    const config = loadConfig({
      SPECGUARD_API_KEY: "banana",
      SPECGUARD_USER_API_KEY: "sgk_x",
    });

    assert.equal(config.apiKey, "banana");
    assert.equal(config.userApiKey, undefined);
  });

  /**
   * Determinism of the fill-empty-slot fallback: two misplaced keys of the
   * same kind break the tie in canonical variable order, so the same
   * environment always files the same way.
   */
  it("breaks a same-kind tie between two misplaced keys in canonical variable order", () => {
    const config = loadConfig({
      SPECGUARD_USER_API_KEY: "sgk_from_user",
      SPECGUARD_AGENT_API_KEY: "sgk_from_agent",
    });

    assert.equal(config.apiKey, "sgk_from_user");
    assert.equal(config.userApiKey, undefined);
    assert.equal(config.agentApiKey, undefined);
  });

  it("reads SPECGUARD_ENDPOINT, the name the shipped gem already uses", () => {
    assert.equal(loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com" }).endpoint, "https://sg.example.com");
  });

  it("accepts SPECGUARD_URL, the spelling the SPGD-310 brief uses", () => {
    assert.equal(loadConfig({ SPECGUARD_URL: "https://sg.example.com" }).endpoint, "https://sg.example.com");
  });

  it("prefers SPECGUARD_ENDPOINT when both are set and disagree", () => {
    const config = loadConfig({
      SPECGUARD_ENDPOINT: "https://gem.example.com",
      SPECGUARD_URL: "https://brief.example.com",
    });

    assert.equal(config.endpoint, "https://gem.example.com");
  });

  it("strips a trailing slash so joined paths never double up", () => {
    assert.equal(loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com///" }).endpoint, "https://sg.example.com");
  });

  it("treats a blank value as unset, so a turned-off key never becomes a 401", () => {
    const config = loadConfig({ SPECGUARD_API_KEY: "   ", SPECGUARD_ENDPOINT: "" });

    assert.equal(config.apiKey, undefined);
    assert.equal(config.endpoint, undefined);
  });

  /**
   * The intersection of the two rules above, and the one input on which they
   * used to disagree.
   *
   * "Blank is unset" decided WHICH variable was in play, but the value was read
   * with `??`, which only falls through on null/undefined — so a blank
   * `SPECGUARD_ENDPOINT` returned the empty string and the alias was never
   * consulted. The operator had set a perfectly good endpoint and was told the
   * endpoint was unset: the exact silent no-op the alias exists to prevent, hit
   * by the person who followed the brief's `SPECGUARD_URL` spelling. A templated
   * client `env` block with every key present and only some filled in is the
   * ordinary way to produce it.
   */
  it("falls through to SPECGUARD_URL when SPECGUARD_ENDPOINT is present but blank", () => {
    for (const blank of ["", "   "]) {
      const config = loadConfig({ SPECGUARD_ENDPOINT: blank, SPECGUARD_URL: "https://brief.example.com" });

      assert.equal(config.endpoint, "https://brief.example.com", `blank ${JSON.stringify(blank)} suppressed the alias`);
      assert.equal(config.endpointVariable, "SPECGUARD_URL");
    }
  });

  it("reports the variable it actually read the endpoint from", () => {
    assert.equal(loadConfig({ SPECGUARD_ENDPOINT: "https://a.example.com" }).endpointVariable, "SPECGUARD_ENDPOINT");
    assert.equal(loadConfig({ SPECGUARD_URL: "https://a.example.com" }).endpointVariable, "SPECGUARD_URL");
    assert.equal(loadConfig({}).endpointVariable, undefined);
  });

  /**
   * The value and its name are read from ONE decision, so they cannot drift
   * apart again — whichever variable `endpointVariable` names is the variable
   * `endpoint` was taken from, for every combination of set/blank/unset.
   */
  it("never names one variable while holding the other's value", () => {
    const values = [undefined, "", "   ", "https://endpoint.example.com"];

    for (const endpointValue of values) {
      for (const urlValue of values) {
        const env: NodeJS.ProcessEnv = {};
        if (endpointValue !== undefined) env["SPECGUARD_ENDPOINT"] = endpointValue;
        if (urlValue !== undefined) env["SPECGUARD_URL"] = urlValue === "https://endpoint.example.com" ? "https://url.example.com" : urlValue;

        const config = loadConfig(env);
        const where = JSON.stringify(env);

        if (config.endpointVariable === undefined) {
          assert.equal(config.endpoint, undefined, `named nothing but held a value: ${where}`);
        } else {
          assert.equal(config.endpoint, env[config.endpointVariable]?.trim(), `name and value disagree: ${where}`);
        }
      }
    }
  });

  it("takes the lint command from SPECGUARD_LINT_COMMAND", () => {
    assert.deepEqual(loadConfig({ SPECGUARD_LINT_COMMAND: "bundle exec specguard-lint" }).lintCommand, [
      "bundle",
      "exec",
      "specguard-lint",
    ]);
  });

  it("ignores a non-positive or unparseable timeout rather than adopting it", () => {
    for (const value of ["0", "-5", "banana", "1.5"]) {
      assert.equal(loadConfig({ SPECGUARD_TIMEOUT_MS: value }).requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    }

    assert.equal(loadConfig({ SPECGUARD_TIMEOUT_MS: "5000" }).requestTimeoutMs, 5000);
  });

  it("adopts a padded or boundary integer timeout but refuses one beyond the safe-integer range", () => {
    assert.equal(loadConfig({ SPECGUARD_TIMEOUT_MS: " 7500 " }).requestTimeoutMs, 7500);
    assert.equal(loadConfig({ SPECGUARD_TIMEOUT_MS: "1" }).requestTimeoutMs, 1);
    assert.equal(loadConfig({ SPECGUARD_TIMEOUT_MS: "9007199254740991" }).requestTimeoutMs, 9007199254740991);

    for (const value of ["9007199254740993", "1e400"]) {
      assert.equal(loadConfig({ SPECGUARD_TIMEOUT_MS: value }).requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
    }
  });
});

describe("requireApiConfig", () => {
  it("returns both halves when both are set", () => {
    const api = requireApiConfig(
      loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_abc" }),
    );

    assert.equal(api.endpoint, "https://sg.example.com");
    assert.equal(api.apiKey, "sgk_abc");
  });

  it("carries WHICH variable the endpoint came from, for the messages downstream", () => {
    const viaAlias = requireApiConfig(
      loadConfig({ SPECGUARD_URL: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_abc" }),
    );

    assert.equal(viaAlias.endpointVariable, "SPECGUARD_URL");
    assert.equal(
      requireApiConfig(loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_abc" }))
        .endpointVariable,
      "SPECGUARD_ENDPOINT",
    );
  });

  it("uses the alias rather than refusing when SPECGUARD_ENDPOINT is set but blank", () => {
    // The blocking half of the bug: this used to throw "SPECGUARD_ENDPOINT is
    // not set" at an operator who had set SPECGUARD_URL correctly.
    const api = requireApiConfig(
      loadConfig({ SPECGUARD_ENDPOINT: "  ", SPECGUARD_URL: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_abc" }),
    );

    assert.equal(api.endpoint, "https://sg.example.com");
    assert.equal(api.endpointVariable, "SPECGUARD_URL");
  });

  it("names EVERY missing variable in one message, not one per round trip", () => {
    assert.throws(
      () => requireApiConfig(loadConfig({})),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT/);
        assert.match(error.message, /SPECGUARD_API_KEY/);
        return true;
      },
    );
  });

  it("names only the half that is missing", () => {
    assert.throws(
      () => requireApiConfig(loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        // The accusation clause names one variable; the guidance sentence that
        // follows explains both, which is what makes the message actionable.
        assert.match(error.message, /and SPECGUARD_API_KEY is not set/);
        assert.doesNotMatch(error.message, /SPECGUARD_ENDPOINT and/);
        return true;
      },
    );
  });

  it("speaks the operator's spelling in the guidance, not the canonical one", () => {
    assert.throws(
      () => requireApiConfig(loadConfig({ SPECGUARD_URL: "https://sg.example.com" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_URL is your deployment's root URL/);
        assert.doesNotMatch(error.message, /SPECGUARD_ENDPOINT/);
        return true;
      },
    );
  });

  it("asks for SPECGUARD_ENDPOINT when neither spelling was set", () => {
    // Nobody chose a spelling, so the message picks the one the rest of the
    // toolchain (the shipped gem) already reads.
    assert.throws(
      () => requireApiConfig(loadConfig({ SPECGUARD_API_KEY: "sgk_abc" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT is not set/);
        return true;
      },
    );
  });

  it("carries WHICH credential it resolved, for the messages downstream", () => {
    // The other half of the `endpointVariable` treatment: the 401 branch of
    // `describeFailure` is shared by every HTTP-backed tool, so it has to be
    // told which variable and which prefix this particular caller reads rather
    // than spelling one of them out.
    const api = requireApiConfig(
      loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com", SPECGUARD_API_KEY: "sgk_abc" }),
    );

    assert.equal(api.credential.variable, "SPECGUARD_API_KEY");
    assert.equal(api.credential.prefix, "sgk_");
  });
});

/**
 * The second slot, and the property that makes it a slot rather than a rename:
 * each helper reads its OWN variable and is blind to the other's.
 *
 * SpecGuard discriminates on the token prefix before it reads a table and
 * answers 401 on a mismatch, so a helper that fell back to the other variable
 * would turn a legible "that one is not set" into a remote refusal an operator
 * has to decode.
 */
describe("requireUserApiConfig", () => {
  const ENDPOINT = { SPECGUARD_ENDPOINT: "https://sg.example.com" };

  it("returns the user key and says which credential it is", () => {
    const api = requireUserApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_abc" }));

    assert.equal(api.endpoint, "https://sg.example.com");
    assert.equal(api.apiKey, "sgu_abc");
    assert.equal(api.credential.variable, "SPECGUARD_USER_API_KEY");
    assert.equal(api.credential.prefix, "sgu_");
  });

  it("never falls back to the repository key, and never lends the user key to the other helper", () => {
    // Both directions, because either fallback alone would make one of the two
    // tools silently 401 at the deployment instead of failing here by name.
    assert.throws(
      () => requireUserApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_API_KEY: "sgk_abc" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_USER_API_KEY is not set/);
        assert.match(error.message, /an sgu_… key/);
        // The cause is the held kind, not only a missing variable.
        assert.match(error.message, /the configured key is an sgk_… repository key, which this tool does not accept/);
        assert.match(error.message, /it needs an sgu_… user key\./);
        return true;
      },
    );

    assert.throws(
      () => requireApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_abc" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_API_KEY is not set/);
        assert.match(error.message, /an sgk_… key/);
        assert.match(error.message, /the configured key is an sgu_… user key, which this tool does not accept/);
        return true;
      },
    );
  });

  it("names both missing halves in one message, exactly as its sibling does", () => {
    assert.throws(
      () => requireUserApiConfig(loadConfig({})),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT and SPECGUARD_USER_API_KEY are not set/);
        return true;
      },
    );
  });

  it("inherits the endpoint parse, rather than re-deriving a weaker one", () => {
    // The check `requireApiConfig` documents at length — a malformed endpoint
    // must be a ConfigError here and not a bare TypeError inside `new URL` two
    // layers down, where the error boundary reads it as a bug in the bridge.
    assert.throws(
      () =>
        requireUserApiConfig(
          loadConfig({ SPECGUARD_ENDPOINT: "sg.example.com", SPECGUARD_USER_API_KEY: "sgu_abc" }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT is not a usable URL/);
        return true;
      },
    );
  });

  it("speaks the endpoint spelling the operator chose", () => {
    assert.equal(
      requireUserApiConfig(
        loadConfig({ SPECGUARD_URL: "https://sg.example.com", SPECGUARD_USER_API_KEY: "sgu_abc" }),
      ).endpointVariable,
      "SPECGUARD_URL",
    );
  });
});

/**
 * The third slot, over the same shared body as the other two — so the
 * properties that make the second slot a slot are inherited rather than
 * re-asserted one by one. What is NEW here is only the seam: a helper that
 * reads the agent variable must be blind to both siblings, in both directions,
 * because the deployment refuses each prefix kind in the others' places.
 */
describe("requireAgentApiConfig", () => {
  const ENDPOINT = { SPECGUARD_ENDPOINT: "https://sg.example.com" };

  it("returns the agent key and says which credential it is", () => {
    const api = requireAgentApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_abc" }));

    assert.equal(api.endpoint, "https://sg.example.com");
    assert.equal(api.apiKey, "sga_abc");
    assert.equal(api.credential.variable, "SPECGUARD_AGENT_API_KEY");
    assert.equal(api.credential.prefix, "sga_");
  });

  it("never falls back to either sibling key, and never lends the agent key to the others", () => {
    // Both directions, every pairing: any fallback would turn a legible "that
    // one is not set" into a remote 401 an operator has to decode.
    for (const [otherVariable, otherValue] of [
      ["SPECGUARD_API_KEY", "sgk_abc"],
      ["SPECGUARD_USER_API_KEY", "sgu_abc"],
    ] as const) {
      assert.throws(
        () => requireAgentApiConfig(loadConfig({ ...ENDPOINT, [otherVariable]: otherValue })),
        (error: unknown) => {
          assert.ok(error instanceof ConfigError);
          assert.match(error.message, /SPECGUARD_AGENT_API_KEY is not set/);
          assert.match(error.message, /an sga_… key/);
          assert.match(
            error.message,
            new RegExp(`the configured key is ${otherValue.startsWith("sgk_") ? "an sgk_… repository" : "an sgu_… user"} key, which this tool does not accept — it needs an sga_… agent key\\.`),
          );
          // The variable the operator DID set is not the one reported missing.
          assert.doesNotMatch(error.message, new RegExp(`${otherVariable} is not set`));
          return true;
        },
        `agent helper must not fall back to ${otherVariable}`,
      );
    }

    assert.throws(
      () => requireApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_abc" })),
      /SPECGUARD_API_KEY is not set/,
    );
    assert.throws(
      () => requireUserApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_abc" })),
      /the configured key is an sga_… agent key, which this tool does not accept — it needs an sgu_… user key\. SPECGUARD_USER_API_KEY is not set/,
    );
  });

  it("names both missing halves in one message, exactly as its siblings do", () => {
    assert.throws(
      () => requireAgentApiConfig(loadConfig({})),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT and SPECGUARD_AGENT_API_KEY are not set/);
        return true;
      },
    );
  });

  it("inherits the endpoint parse, rather than re-deriving a weaker one", () => {
    assert.throws(
      () =>
        requireAgentApiConfig(
          loadConfig({ SPECGUARD_ENDPOINT: "localhost:3000", SPECGUARD_AGENT_API_KEY: "sga_abc" }),
        ),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT is not a usable URL/);
        return true;
      },
    );
  });

  it("gives the 401 wording the agent-specific refusal, not a sibling's", () => {
    // `describeFailure` reads `credential.rejection`; the agent credential's
    // fragment must say what is true of THIS kind — the mint-time grant —
    // rather than inheriting "per-repository" (false here: the key names a SET)
    // or the person wording (false here: it speaks for nobody's account).
    const api = requireAgentApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_abc" }));

    assert.match(api.credential.rejection, /repository set/);
    assert.doesNotMatch(api.credential.rejection, /per-repository/);
    assert.doesNotMatch(api.credential.rejection, /your own SpecGuard account/);
  });
});

/**
 * The EITHER-credential helper, and the two decisions it makes rather than
 * leaves to the caller: which key wins when both are set, and what a refusal
 * names when neither is.
 *
 * The precedence is a scope argument, not a preference: the agent key's granted
 * set is the boundary every other agent-keyed tool answers inside, so a listing
 * served from the person's wider set would advertise repositories the agent
 * cannot then open. The variable is new, so no operator's existing behavior
 * changes either way — but the rule is still written down here, where a future
 * change to it has to argue with this test.
 */
describe("requireUserOrAgentApiConfig", () => {
  const ENDPOINT = { SPECGUARD_ENDPOINT: "https://sg.example.com" };

  it("uses the agent key when it is set, even alongside a user key", () => {
    const api = requireUserOrAgentApiConfig(
      loadConfig({
        ...ENDPOINT,
        SPECGUARD_USER_API_KEY: "sgu_abc",
        SPECGUARD_AGENT_API_KEY: "sga_abc",
      }),
    );

    assert.equal(api.apiKey, "sga_abc");
    assert.equal(api.credential.variable, "SPECGUARD_AGENT_API_KEY");
    assert.equal(api.credential.prefix, "sga_");
  });

  it("falls back to the user key when no agent key is set — the shape every operator had before", () => {
    const api = requireUserOrAgentApiConfig(
      loadConfig({ ...ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_abc" }),
    );

    assert.equal(api.apiKey, "sgu_abc");
    assert.equal(api.credential.variable, "SPECGUARD_USER_API_KEY");
    assert.equal(api.credential.prefix, "sgu_");
  });

  it("never falls back to the repository key — the one credential this endpoint refuses", () => {
    assert.throws(
      () => requireUserOrAgentApiConfig(loadConfig({ ...ENDPOINT, SPECGUARD_API_KEY: "sgk_abc" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_USER_API_KEY or SPECGUARD_AGENT_API_KEY is not set/);
        assert.doesNotMatch(error.message, /SPECGUARD_API_KEY is not set/);
        assert.match(
          error.message,
          /the configured key is an sgk_… repository key, which this tool does not accept — it needs an sgu_… user key or an sga_… agent key\./,
        );
        return true;
      },
    );
  });

  it("names BOTH admissible variables in one message when neither is set", () => {
    // An operator expected to choose between two spellings must learn about
    // both in one round trip — fixing one variable only to be told about the
    // other is the exact waste the shared body's one-sentence rule exists to
    // prevent, doubled here because there are two spellings to try.
    assert.throws(
      () => requireUserOrAgentApiConfig(loadConfig({ ...ENDPOINT })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(
          error.message,
          /SPECGUARD_USER_API_KEY or SPECGUARD_AGENT_API_KEY is not set/,
        );
        // Both credential clauses get their prefix and their minting place, so
        // the operator can tell the two spellings apart without opening a
        // second file.
        assert.match(error.message, /an sgu_… key/);
        assert.match(error.message, /an sga_… key/);
        return true;
      },
    );
  });

  it("joins the endpoint to the same sentence when it is missing too", () => {
    assert.throws(
      () => requireUserOrAgentApiConfig(loadConfig({})),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(
          error.message,
          /SPECGUARD_ENDPOINT and SPECGUARD_USER_API_KEY or SPECGUARD_AGENT_API_KEY are not set/,
        );
        assert.equal(
          error.message.split(". ").filter((clause) => clause.includes("not set")).length,
          1,
          "one sentence, not one per missing half",
        );
        return true;
      },
    );
  });
});

describe("requireEndpointApiConfig", () => {
  it("returns the endpoint and NO credential — the ask an unauthenticated endpoint licenses", () => {
    // The whole point of the fourth sibling: `/version` authenticates nothing,
    // so demanding a key would invent a requirement the deployment does not
    // have. `apiKey`/`credential` are bound as `undefined` — a first-class
    // value the transport reads as "send no Authorization header", never a
    // gap.
    const api = requireEndpointApiConfig(loadConfig({ SPECGUARD_ENDPOINT: "https://sg.example.com" }));

    assert.equal(api.endpoint, "https://sg.example.com");
    assert.equal(api.endpointVariable, "SPECGUARD_ENDPOINT");
    assert.equal(api.apiKey, undefined);
    assert.equal(api.credential, undefined);
  });

  it("keeps keys out of the answer even when they are set — the tool that needs none never borrows one", () => {
    // Every credentialled helper reads ITS OWN variable; this one reads none,
    // even with all three present. Binding a key the request will not present
    // would be a second permission model with no enforcement behind it.
    const api = requireEndpointApiConfig(
      loadConfig({
        SPECGUARD_ENDPOINT: "https://sg.example.com",
        SPECGUARD_API_KEY: "sgk_abc",
        SPECGUARD_USER_API_KEY: "sgu_abc",
        SPECGUARD_AGENT_API_KEY: "sga_abc",
      }),
    );

    assert.equal(api.apiKey, undefined);
    assert.equal(api.credential, undefined);
  });

  it("names ONLY the endpoint variable when nothing is set — no key variable is anyone's to require", () => {
    // The credentialled helpers' refusal names the endpoint AND the key
    // variables, because a key is their missing half. Here a key is nobody's
    // missing half, so a sentence demanding one would send an operator to set
    // a variable this tool never reads.
    assert.throws(
      () => requireEndpointApiConfig(loadConfig({})),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT is not set/);
        assert.match(error.message, /needs no API key/);
        assert.doesNotMatch(error.message, /SPECGUARD_API_KEY/);
        assert.doesNotMatch(error.message, /SPECGUARD_USER_API_KEY/);
        assert.doesNotMatch(error.message, /SPECGUARD_AGENT_API_KEY/);
        return true;
      },
    );
  });

  it("speaks the operator's spelling — SPECGUARD_URL — when THAT is the variable set", () => {
    // The endpointVariable doctrine every credentialled helper carries: a
    // message names the variable the operator actually set, never the
    // canonical spelling they did not use. The alias, set but malformed, is
    // refused under ITS own name.
    assert.throws(
      () => requireEndpointApiConfig(loadConfig({ SPECGUARD_URL: "sg.example.com" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_URL is not a usable URL/);
        assert.doesNotMatch(error.message, /SPECGUARD_ENDPOINT/);
        return true;
      },
    );
  });

  it("inherits the endpoint parse rather than re-deriving a weaker one", () => {
    // The scheme-less host is the shape `new URL` silently accepts, so the
    // shared `requireHttpUrl` is what must refuse it — here under the fourth
    // helper, exactly as the credentialled body refuses it.
    assert.throws(
      () => requireEndpointApiConfig(loadConfig({ SPECGUARD_ENDPOINT: "sg.example.com" })),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /SPECGUARD_ENDPOINT is not a usable URL/);
        assert.match(error.message, /must be your SpecGuard/);
        return true;
      },
    );
  });
});

/**
 * The endpoint is validated where it is REQUIRED, not where it is spent.
 *
 * Unvalidated, a malformed endpoint reaches `new URL(...)` in the HTTP client and
 * throws a `TypeError`, which is not a `SpecGuardMcpError` — so the server's
 * error boundary classifies it as a defect and answers the agent with "this is a
 * bug in the bridge, not in your project or configuration". For a missing
 * `https://` that is the opposite of the truth, and it sends the agent looking in
 * the one place the fault is not. These tests pin the two shapes an operator
 * actually types.
 */
describe("requireApiConfig — a malformed endpoint is a config error, not a bridge bug", () => {
  const key = { SPECGUARD_API_KEY: "sgk_abc" };

  function refusal(env: NodeJS.ProcessEnv): ConfigError {
    try {
      requireApiConfig(loadConfig({ ...key, ...env }));
    } catch (error) {
      assert.ok(error instanceof ConfigError, `expected a ConfigError, got ${String(error)}`);
      return error;
    }

    return assert.fail("expected a ConfigError");
  }

  it("refuses an endpoint with no scheme — the commonest typo there is", () => {
    const error = refusal({ SPECGUARD_ENDPOINT: "sg.example.com" });

    assert.match(error.message, /SPECGUARD_ENDPOINT is not a usable URL: "sg\.example\.com"/);
    assert.match(error.message, /including the scheme/);
    // The half that matters: it must not disown the problem.
    assert.doesNotMatch(error.message, /bug in the bridge/);
  });

  it("refuses a scheme-less host:port, which `new URL` otherwise accepts as a protocol", () => {
    // `new URL("localhost:3000")` parses — protocol "localhost:", path "3000" —
    // so presence-plus-parse is not enough; the scheme has to be http(s).
    const error = refusal({ SPECGUARD_ENDPOINT: "localhost:3000" });

    assert.match(error.message, /not a usable URL: "localhost:3000"/);
    assert.match(error.message, /http:\/\/localhost:3000/);
  });

  it("refuses a non-HTTP scheme", () => {
    assert.match(refusal({ SPECGUARD_ENDPOINT: "ftp://sg.example.com" }).message, /not a usable URL/);
    assert.match(refusal({ SPECGUARD_ENDPOINT: "file:///etc/passwd" }).message, /not a usable URL/);
  });

  it("names SPECGUARD_URL when THAT is the variable the operator set", () => {
    // Accepting two spellings is only a kindness if the diagnostics speak the
    // one that was used — otherwise it says to fix a variable nobody set.
    const error = refusal({ SPECGUARD_URL: "sg.example.com" });

    assert.match(error.message, /SPECGUARD_URL is not a usable URL/);
    assert.doesNotMatch(error.message, /SPECGUARD_ENDPOINT is not a usable URL/);
  });

  it("accepts what a real deployment looks like, http or https, with a port or a path", () => {
    for (const endpoint of [
      "https://sg.example.com",
      "http://localhost:3000",
      "https://sg.example.com:8443",
      "https://example.com/specguard",
    ]) {
      assert.equal(requireApiConfig(loadConfig({ ...key, SPECGUARD_ENDPOINT: endpoint })).endpoint, endpoint);
    }
  });
});

describe("tokenise", () => {
  it("splits on whitespace", () => {
    assert.deepEqual(tokenise("bundle exec specguard-lint"), ["bundle", "exec", "specguard-lint"]);
  });

  it("keeps a quoted path with spaces in one token", () => {
    assert.deepEqual(tokenise('"/opt/my tools/lint" --flag'), ["/opt/my tools/lint", "--flag"]);
    assert.deepEqual(tokenise("'/opt/my tools/lint'"), ["/opt/my tools/lint"]);
  });

  it("preserves an empty quoted argument rather than dropping it", () => {
    assert.deepEqual(tokenise('lint ""'), ["lint", ""]);
  });

  it("collapses runs of whitespace and returns [] for nothing", () => {
    assert.deepEqual(tokenise("  a \t b \n "), ["a", "b"]);
    assert.deepEqual(tokenise(undefined), []);
    assert.deepEqual(tokenise("   "), []);
  });
});

/**
 * The sentences an operator reads verbatim in their MCP client when the bridge
 * is mis-configured. The examples above pin these by fragment (`/is not set/`,
 * `/needs no API key/`), which cannot tell a sentence from its remedy: the
 * per-key minting page, the WHERE-to-set-it instruction, the reassurance, the
 * closer that stops an agent debugging its own arguments and the 401 `rejection`
 * fragments each survive a single-token edit with those green. Whole literals
 * are the only pin that sees a dropped clause, so these are written out in full
 * on purpose — a deliberate wording change should have to touch them.
 */
describe("the configuration sentences an operator reads — pinned as whole literals", () => {
  function message(run: () => unknown): string {
    try {
      run();
    } catch (error) {
      assert.ok(error instanceof ConfigError, `expected a ConfigError, got ${String(error)}`);
      return error.message;
    }

    return assert.fail("expected a ConfigError");
  }

  const ENDPOINT = "https://sg.example.com";

  it("names, for each single-key tool, its own variable and the page that mints that kind of key", () => {
    const head = "This tool talks to a SpecGuard deployment, and ";
    const tail =
      " in the MCP server's environment. Set them in your MCP client's server config " +
      "(SPECGUARD_ENDPOINT is your deployment's root URL, ";
    const close = "). Tools that do not reach the deployment are unaffected.";

    assert.equal(
      message(() => requireApiConfig(loadConfig({}))),
      `${head}SPECGUARD_ENDPOINT and SPECGUARD_API_KEY are not set${tail}` +
        `SPECGUARD_API_KEY an sgk_… key issued from its API keys page${close}`,
    );
    assert.equal(
      message(() => requireUserApiConfig(loadConfig({}))),
      `${head}SPECGUARD_ENDPOINT and SPECGUARD_USER_API_KEY are not set${tail}` +
        `SPECGUARD_USER_API_KEY an sgu_… key issued from your account page${close}`,
    );
    assert.equal(
      message(() => requireAgentApiConfig(loadConfig({}))),
      `${head}SPECGUARD_ENDPOINT and SPECGUARD_AGENT_API_KEY are not set${tail}` +
        "SPECGUARD_AGENT_API_KEY an sga_… key issued from your account page's Agent keys panel" +
        close,
    );
  });

  it("names every admissible variable and its minting page when a tool answers either key", () => {
    assert.equal(
      message(() => requireUserOrAgentApiConfig(loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT }))),
      "This tool talks to a SpecGuard deployment, and " +
        "SPECGUARD_USER_API_KEY or SPECGUARD_AGENT_API_KEY is not set in the MCP server's environment. " +
        "Set them in your MCP client's server config " +
        "(SPECGUARD_ENDPOINT is your deployment's root URL, " +
        "SPECGUARD_USER_API_KEY an sgu_… key issued from your account page, or " +
        "SPECGUARD_AGENT_API_KEY an sga_… key issued from your account page's Agent keys panel). " +
        "Tools that do not reach the deployment are unaffected.",
    );
  });

  it("names the held key's kind, from its prefix, when the tool needs a different kind", () => {
    const tool = "This tool talks to a SpecGuard deployment, and ";
    const keep = "Tools that do not reach the deployment are unaffected.";
    const repositoryKept =
      "The kind is read from the prefix, so keep your sgk_… repository key where it is — " +
      "it is not lent to this tool. ";

    assert.equal(
      message(() => requireUserApiConfig(loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_API_KEY: "sgk_abc" }))),
      tool +
        "the configured key is an sgk_… repository key, which this tool does not accept — " +
        "it needs an sgu_… user key. " +
        "SPECGUARD_USER_API_KEY is not set in the MCP server's environment. " +
        "Set them in your MCP client's server config " +
        "(SPECGUARD_ENDPOINT is your deployment's root URL, " +
        "SPECGUARD_USER_API_KEY an sgu_… key issued from your account page). " +
        repositoryKept +
        keep,
    );

    assert.equal(
      message(() =>
        requireUserOrAgentApiConfig(loadConfig({ SPECGUARD_API_KEY: "sgk_abc" })),
      ),
      tool +
        "the configured key is an sgk_… repository key, which this tool does not accept — " +
        "it needs an sgu_… user key or an sga_… agent key. " +
        "SPECGUARD_ENDPOINT and SPECGUARD_USER_API_KEY or SPECGUARD_AGENT_API_KEY are not set " +
        "in the MCP server's environment. " +
        "Set them in your MCP client's server config " +
        "(SPECGUARD_ENDPOINT is your deployment's root URL, " +
        "SPECGUARD_USER_API_KEY an sgu_… key issued from your account page, or " +
        "SPECGUARD_AGENT_API_KEY an sga_… key issued from your account page's Agent keys panel). " +
        repositoryKept +
        keep,
    );

    assert.equal(
      message(() => requireUserApiConfig(loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_AGENT_API_KEY: "sga_abc" }))),
      tool +
        "the configured key is an sga_… agent key, which this tool does not accept — " +
        "it needs an sgu_… user key. " +
        "SPECGUARD_USER_API_KEY is not set in the MCP server's environment. " +
        "Set them in your MCP client's server config " +
        "(SPECGUARD_ENDPOINT is your deployment's root URL, " +
        "SPECGUARD_USER_API_KEY an sgu_… key issued from your account page). " +
        "The kind is read from the prefix, so keep your sga_… agent key where it is — " +
        "it is not lent to this tool. " +
        keep,
    );
  });

  it("reads the held kind from the prefix, so the reverse pairing and the slot a key was filed in agree", () => {
    // sgu_ under the agent helper; and an sgk_ filed under the USER variable is
    // still described as a repository key because the prefix decides.
    assert.match(
      message(() => requireAgentApiConfig(loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_abc" }))),
      /the configured key is an sgu_… user key, which this tool does not accept — it needs an sga_… agent key\. SPECGUARD_AGENT_API_KEY is not set/,
    );
    assert.match(
      message(() => requireUserApiConfig(loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_USER_API_KEY: "sgk_abc" }))),
      /the configured key is an sgk_… repository key, which this tool does not accept/,
    );
  });

  it("describes two wrong-kind keys together without picking one", () => {
    assert.match(
      message(() =>
        requireUserApiConfig(
          loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_API_KEY: "sgk_abc", SPECGUARD_AGENT_API_KEY: "sga_abc" }),
        ),
      ),
      /the configured keys are an sgk_… repository key and an sga_… agent key, which this tool does not accept — it needs an sgu_… user key\./,
    );
  });

  it("uses neutral wording for an unprefixed token and never claims it is an sgk_ key", () => {
    const text = message(() =>
      requireUserApiConfig(loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_API_KEY: "plain-token" })),
    );
    assert.match(text, /the configured key is not a key kind this tool accepts — it needs an sgu_… user key\. /);
    assert.doesNotMatch(text, /the configured key is an sg[kua]_/);
    assert.doesNotMatch(text, /sgk_… repository key where it is/);
    assert.match(text, /SPECGUARD_USER_API_KEY is not set/);
  });

  it("keeps the endpoint in the same sentence as a wrong-kind cause", () => {
    const text = message(() => requireAgentApiConfig(loadConfig({ SPECGUARD_USER_API_KEY: "sgu_abc" })));
    assert.match(text, /SPECGUARD_ENDPOINT and SPECGUARD_AGENT_API_KEY are not set in the MCP server's environment\./);
  });

  it("tells the credential-free tool where to set the endpoint and that no key is needed", () => {
    assert.equal(
      message(() => requireEndpointApiConfig(loadConfig({}))),
      "This tool talks to a SpecGuard deployment, and SPECGUARD_ENDPOINT " +
        "is not set in the MCP server's environment. Set it in your MCP client's server config " +
        "(SPECGUARD_ENDPOINT is your deployment's root URL). This tool needs no API key — the " +
        "endpoint it reads answers unauthenticated by design — so no key variable is required " +
        "here. Tools that do not reach the deployment are unaffected.",
    );
  });

  it("closes a malformed-endpoint refusal by placing the fault in the MCP server's environment", () => {
    assert.equal(
      message(() =>
        requireApiConfig(loadConfig({ SPECGUARD_API_KEY: "sgk_abc", SPECGUARD_ENDPOINT: "sg.example.com" })),
      ),
      'SPECGUARD_ENDPOINT is not a usable URL: "sg.example.com". It must be your SpecGuard ' +
        "deployment's root URL including the scheme — for example " +
        "https://specguard.example.com, or http://localhost:3000 for a local deployment. " +
        "This is the MCP server's own environment: fix SPECGUARD_ENDPOINT in your MCP client's server " +
        "config. Nothing about your project or your arguments is wrong.",
    );
  });

  it("states what a 401 means for the repository key and for the user key", () => {
    const repository = requireApiConfig(
      loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_API_KEY: "sgk_abc" }),
    );
    const user = requireUserApiConfig(
      loadConfig({ SPECGUARD_ENDPOINT: ENDPOINT, SPECGUARD_USER_API_KEY: "sgu_abc" }),
    );

    assert.equal(
      repository.credential.rejection,
      "for the repository you are asking about — keys are per-repository, and a " +
        "revoked key's 401 names the revocation",
    );
    assert.equal(
      user.credential.rejection,
      "for your own SpecGuard account — a user key speaks for a person and lists what " +
        "that person may open, an sgk_… repository key is refused here without a lookup, " +
        "and a revoked key's 401 names the revocation",
    );
  });
});
