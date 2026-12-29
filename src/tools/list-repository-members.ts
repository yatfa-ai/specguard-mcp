import { getJsonObject, resolveAdminRepositoryId } from "../support/specguard-api.js";
import { optionalString } from "./args.js";
import type { ToolDefinition, ToolResult } from "./types.js";

/**
 * `GET /api/v1/repositories/:repository_id/members` as a tool — shipped in the
 * platform (`specguard/config/routes.rb`, `Api::V1::UserRepositoryMembersController#index`,
 * SPGD-875).
 *
 * == Memberships only, never `keys_minted`
 *
 * The endpoint answers five fields per row — `id`, `handle`, `permissions`,
 * `granted_by`, `created_at`, ordered by handle — and deliberately NOTHING
 * else. Four of the five are the rows the web members page renders
 * (`handle`, `permissions`, `granted_by`, `created_at`, under the same
 * names); `id` is served to the API caller alone — that page has no id
 * column, the id appears there only inside edit and revoke links.
 * `keys_minted` is a `keys.manage` disclosure
 * that page gates separately; this read answers memberships to a
 * `members.manage` holder and no more. A tool that promised counts here would
 * be promising something the endpoint refuses to say.
 *
 * == The membership `id` is served
 *
 * Each row's `id` is the MEMBERSHIP id — the very identifier
 * `update_repository_member_permissions` and `remove_repository_member` name.
 * The id is not portable: lookup is scoped through the repository, so a
 * foreign id is refused 404 server-side, and there is no name-based lookup.
 *
 * == No client-side capability probing
 *
 * The server gates at `current_repository(:members_manage)`: a non-member gets
 * 404 (the repository's existence stays hidden), a member without the
 * capability gets 403 with SpecGuard's own sentence. This tool predicts
 * neither; it reports what came back.
 */
const listRepositoryMembers: ToolDefinition = {
  name: "list_repository_members",
  title: "List repository members",
  description:
    "Lists who has access to a SpecGuard repository: one row per member with their `id` (the " +
    "MEMBERSHIP id `update_repository_member_permissions` and `remove_repository_member` name), " +
    "`handle`, `permissions`, `granted_by` (who last set them) and `created_at`, ordered by handle. " +
    "The list answers MEMBERSHIPS only and never reports how many CI keys a member has minted " +
    "(`keys_minted`) — that is a separate `keys.manage` disclosure this endpoint deliberately " +
    "withholds, and the API-keys tools are the surface for it. " +
    "Authorization is the `members.manage` capability: a caller who is not a member of the " +
    "repository is refused 404 (the repository's existence stays hidden), and a member without " +
    "`members.manage` is refused 403 in SpecGuard's own words. " +
    "Takes `repository_id` (optional) — the numeric id `list_repositories` reports, or its `owner/name` " +
    "(case-insensitive; the bridge sends it URL-encoded). " +
    "Omit it when the key reaches exactly one repository — the bridge then uses that one; when it " +
    "reaches several, the answer lists their `full_name`s and you pass one. " +
    "It authenticates with EITHER of this server's two member-administration credentials, whichever " +
    "is set: SPECGUARD_AGENT_API_KEY (an sga_… key — the call then reaches only the repositories " +
    "granted onto that key at mint time, and only where the grant carries `members.manage`; a " +
    "repository outside that set answers 404 in SpecGuard's own words, never a probe here) and, " +
    "when that is not set, SPECGUARD_USER_API_KEY (an sgu_… key — a PERSON key, which " +
    "`list_repositories` also accepts but does not require). With both set the agent key wins, so " +
    "the answer stays inside the same set `list_repositories` reports. " +
    "Either way it is a DIFFERENT credential from the sgk_… repository key `get_repository_overview` " +
    "uses; SpecGuard refuses each in the other's place.",
  inputSchema: {
    type: "object",
    properties: {
      repository_id: {
        type: "string",
        description:
          "The repository whose members to list — its numeric id (as `add_repository` " +
          "returns and `list_repositories` reports) or its `owner/name` (case-insensitive, as " +
          "`list_repositories` reports `full_name`); the bridge sends it URL-encoded. " +
          "Omit it when the key reaches exactly one repository — the bridge then uses that one; when it reaches several, the answer lists their `full_name`s and you pass one here.",
      },
    },
    // Closed for the reason every tool here states: `server.ts` forwards
    // `arguments` unvalidated, so an open schema would let a misspelled argument
    // be dropped silently.
    additionalProperties: false,
  },

  async run(args, context): Promise<ToolResult> {
    // Optional since SPGD-2215: omitted, the one repository the key reaches is used
    // (or the refusal lists the names when it reaches several). Named, it is the
    // single request it always was.
    const { api, repositoryId } = await resolveAdminRepositoryId(
      context.config,
      optionalString(args["repository_id"], "repository_id"),
      context.fetch,
    );

    const members = await getJsonObject(
      api,
      `/api/v1/repositories/${encodeURIComponent(repositoryId)}/members`,
      {},
      context.fetch,
    );

    // Passed through unreshaped, the standing rule (`types.ts`: "A thin client
    // that reshapes its upstream is not thin") — five fields per row, four of
    // them the same columns the web members page renders; `id` is served to
    // the API caller alone, that page has no id column.
    return {
      text: JSON.stringify(members, null, 2),
      structured: members,
    };
  },
};

export default listRepositoryMembers;
