# @nexus/org-mcp

An app's MCP server on Convex, built on
[`convex-mcp-gateway`](https://github.com/tfohlmeister/convex-mcp-gateway).

## Seven tools that never change

| Tool | Does | Annotations |
| --- | --- | --- |
| `guide` | Lists every capability by class, with notes on the data; with `name`, one capability's description and argument schema. | read-only |
| `read` | Runs a read capability. Changes nothing. | read-only |
| `edit` | Runs an edit capability: changes the app's own data and nothing else. | not read-only, not destructive, closed-world |
| `draft` | Runs a draft capability: prepares something a person finishes. | not read-only, not destructive, closed-world |
| `write` | Runs a write capability: sends, submits, deletes, or is seen by someone else. | destructive, open-world |
| `feedback` | A note about the connector to whoever runs it. | not read-only, not destructive, closed-world |
| `query_warehouse` | One read-only SQL statement. | read-only |

claude.ai caches a connector's tool list and does not reliably refresh it, even
across a reconnect. So the list above is fixed, and everything an app can do is
a **capability** behind `read` / `edit` / `draft` / `write`, discovered through
`guide`. Adding a capability is a deploy; nobody reconnects.

The four class tools exist so a person can set each to Always allow, Needs
approval or Blocked in Claude on its own. The test for a capability's class: if
Claude did it fifty times by mistake, what is the damage?

- **read**: none; it changes nothing.
- **edit**: nothing a person cannot see and put right. Only the app's own data
  changes, nobody else sees it, nothing leaves the system, and a mistake is
  visible and easy to undo in the app. Better still (and the norm for bulk
  capabilities): it skips values a person set and marks its changes as
  Claude's. The capability's description says which.
- **draft**: clutter someone deletes. Nothing takes effect until a person, or a
  later write, finishes it.
- **write**: real. Sends, submits, deletes, overwrites what a person set, or is
  seen by someone else.

## Using it

```ts
// convex/orgMcp/surface.ts — what the connector is and what it can do
export const SURFACE: OrgMcpSurface = {
  key: 'my-app', displayName: 'My App', path: '/mcp',
  about: '…', dataNotes: ['…'], sqlDialect: 'Postgres', feedbackRecipient: '…',
  capabilities: [
    { name: 'set_names', cls: 'edit', description: '…', inputSchema: { type: 'object', … },
      run: (ctx, caller, args) => … },
  ],
}

// convex/orgMcp/functions.ts — one function per tool, for the gateway
const fns = makeOrgMcpFunctions(SURFACE, { resolveCaller, recordSignal, queryWarehouse })
export const guide = fns.guide // …read, edit, draft, write, feedback, queryWarehouse

// convex/orgMcp/gateway.ts
export const gateway = new McpGateway(components.mcpGateway)
export const tools = makeOrgMcpTools(internal.orgMcp.functions, SURFACE)
```

The app routes `/mcp` to `gateway.handleMcpRequest` with
`makeOrgMcpAuthorize(SURFACE, isMember)` and `orgMcpInstructions(SURFACE)`, and
serves the OAuth discovery documents with `authServerMetadataResponse`,
`withExactResource` and `oauthContinueResponse` (see `src/oauth.ts` for why each
is needed with Better Auth's `mcp` plugin and its cross-domain session).

`hooks.resolveCaller` turns the MCP session's subject into a member (throw if
not one); `hooks.recordSignal` stores feedback and missed lookups;
`hooks.queryWarehouse` runs one read-only statement.

What the dispatchers guarantee: the org is fixed by the surface, arguments are
checked against the schema `guide` shows before anything runs (strings sent for
numbers, booleans and objects are coerced), a capability's own error reaches the
model with its message, and a call to the wrong class names the right one.
