# Agent keys

Agent keys let an AI agent use a small set of admin tasks through the API, without a browser session. Each key belongs to one administrator account, is limited to the scopes you pick, and expires.

## What an agent can and can't do

| Scope | Allows |
| --- | --- |
| `overview:read` | Overview, release health and search performance |
| `users:read` | The People list (contact details stay owner-only) |
| `users:ban` | Suspend a member for 1 to 7 days, and lift a suspension that ends within 7 days |
| `feedback:read` | The feedback list |
| `feedback:write` | Change a feedback item's review state |
| `content:read` | Content and revision history |
| `content:write` | Save content drafts |

No key can publish, unpublish or restore content, read the activity log, change roles, unlock authenticators, sign everyone out, change Autopilot, suspend for more than 7 days, suspend an administrator, erase member data or release anything. Those stay with the owner.

## Create a key

1. Make an administrator account for the agent (one account per agent). Turn on its authenticator like any other administrator.
2. As the owner, open Admin > Security > Agent keys, choose the account, give the key a label, tick only the scopes the agent needs, and pick how many days it lasts (1 to 90, default 30). You confirm your password first.
3. Copy the key straight away. It is shown once and only its hash is stored.

Up to 20 keys can be active at once.

## Store it safely

- Keep the key in a secret store, for example a Claude environment secret, limited to the API host. Never paste it into a routine's prompt, a chat, a GitHub issue or this repository: the repository is public.
- The agent sends it as `Authorization: Bearer ra_agent_…` to `https://<api host>/api/admin/...`. Requests that carry a browser `Origin` header are refused, so a key can't be used from a web page.

## Limits and safety

- 600 requests per key per hour. Twenty failed key attempts from one address in an hour block that address for the hour.
- A key stops working when it expires, when you revoke it, when its account is suspended or stops being an administrator, or when you sign out all non-owner sessions.
- Every change made with a key goes in the activity log with the key's ID.
- Revoke a key from the same card. It stops working on the next request.

## Release order

Agent keys and timed suspensions need database schema 11 (`worker/migrations/0011_agent_keys.sql`). Release the API compatibility build first, then run `migrate-final` for the same commit, then the static site. Until the API reports schema 11 the Agent keys card stays hidden and the static release gate fails closed.
