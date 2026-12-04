# @nexus/integrations

A generic integrations registry as a Convex component: one table,
`integrations`, with one row per external system an app talks to.

| Field | |
| --- | --- |
| `name` | Unique handle: `warehouse`, `gmail`, … (`[a-z][a-z0-9_-]*`) |
| `type` | What it is: `postgres`, `gmail`, … |
| `auth` | How the credential is found — one of `{ kind: 'env', envVar }`, `{ kind: 'nango', connectionId, providerConfigKey }`, `{ kind: 'machine' }` |
| `settings` | Free-form, non-secret settings |
| `status` | `active` \| `disabled` \| `error` |

Functions (`components.integrations.lib.*`): `list({ type? })`, `get({ name })`,
`upsert({ name, type, auth, settings?, status? })`, `setStatus`, `remove`.
Each returns/accepts `{ id, name, type, auth, settings, status, createdAt, updatedAt }`;
`id` is stable across upserts.

**No secrets are stored.** A component cannot read the app's environment or
run Node, so turning `auth` into a usable credential happens in the app (typically a small `lib/integrations.ts` in the app that resolves `env` and
`nango` auth into a secret).

Mount it by path in the app's `convex/convex.config.ts`:

```ts
import integrations from '<path to this repo>/packages/integrations/src/component/convex.config'
app.use(integrations)
```
