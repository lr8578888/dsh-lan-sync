# dsh-lan-sync

Sync the **plugin list** and **plugin configuration data** between DeepSeek Harness
instances on the same LAN. Each enabled node announces itself over UDP broadcast,
serves a token-protected peer API, and exposes a tab in the Plugins page where you
discover peers, see the diff, and apply the peer's inventory or configuration.

## What it syncs

**Plugin list (inventory).** The set of bundles and Loader entries (rows) each machine
runs, with each bundle's version and every row's enabled state. Applying compares every
bundle and every row that exists on both machines and toggles the differences
(`pluginManager.setBundleEnabled`, `pluginManager.setPluginEnabled`). Bundles the peer
has but this machine has never installed are reported as *missing* — they are listed
so you can install them from **Plugins**; nothing is installed automatically, because a
local directory or Git spec is not a spec the Host can install blindly.

**Plugin data (configuration).** Each row's profile-layer `config` override, read through
`configEditor.configuration()` and written through `configEditor.edit()`. Applying
rewrites every entry both machines share, one entry at a time, so a rejecting entry can
never stop the rest. Entries whose config contains a key that looks like a secret
(`token`, `password`, `apikey`, `cookie`, …) are flagged as sensitive and are never
transferred unless the peer sets `includeSensitive: true`; this plugin's own row and this
plugin's own configuration are never copied.

## Install

DSH installs bundles from a package directory or a Git spec. From **Plugins → Add plugin**,
pick the local directory, or install this repository by Git spec (pin a full commit when
you want the Plugin Manager's Git update path to work):

```sh
# local checkout
dsh --profile <profile>   # then Plugins → Add plugin → choose this directory

# Git spec (install_bundle / Add plugin)
github:lr8578888/dsh-lan-sync#<full-40-character-commit>
```

Every machine that should take part installs the same bundle, then enables it and opens
**Plugins → LAN sync**.

## How to use it

1. Open **Plugins**, then the **LAN sync** tab (or 局域网同步).
2. The card shows this node, its peer port, its discovery port and its sync token.
3. Click **Scan** to refresh discovered peers, or **Add** a machine by address and port
   (default `47890`).
4. Click **Pull & compare** on a peer to fetch its snapshot and show the differences.
5. **Apply plugin list** or **Apply configuration data** writes the differences to this
   profile. Every action reports what it changed, skipped, and what it could not find.

### Sync token

Every peer requires its own sync token, so a token that leaks only affects one
machine's read access. Set the same `token` in every node's configuration, or store one
token per peer from the tab ("Peer token"). Without a token the peer's snapshot refuses
with `401 token-required`, and the tab shows the token input.

## Configuration

All values live in `cordis.patch.yml` under the `lan-sync` row:

| Field | Default | Meaning |
| --- | --- | --- |
| `port` | `47890` | Peer HTTP port, bound to `0.0.0.0`. |
| `discoveryPort` | `47891` | UDP port used for the announcement broadcasts. |
| `announceMs` | `5000` | How often this node announces itself. |
| `peerTtlMs` | `25000` | A peer silent longer than this shows offline. |
| `timeoutMs` | `5000` | Timeout for one peer request. |
| `displayName` | `''` | Name shown to other nodes; empty means the host name. |
| `token` | `''` | Shared secret peers must present; empty means a token is generated once and kept in `<profile>/.lan-sync/state.json`. |
| `includeSensitive` | `false` | Whether configuration data holding secret-looking keys is shared. |

## Security notes

- The peer API answers on `0.0.0.0`, so every address of this machine is reachable by
  the rest of the LAN. Configure the same `token` on every node before trusting other
  machines.
- Configuration overrides are carried to other machines when you apply them. With
  `includeSensitive` left `false` (the default), entries whose config holds a secret-
  looking key are never transferred at all.
- The UI API (`/lan-sync/api/*`) is same-origin only and does not serve to cross-site
  requests.

## Requirements

- A profile-level Web Host (Desktop or Web) with `pluginManager`, `configEditor` and
  `webServer`. `configEditor` is required for configuration data; without it the plugin
  still discovers peers and syncs the plugin list.
- The peer and discovery ports are free and reachable over the LAN (Windows firewall
  prompts are expected for a fresh port).

## Verified against

DSH `0.2.2-rc.5` (Desktop profile, Windows). On that release the following were
exercised on a live instance:

- peer API listening on `0.0.0.0:47890`, UDP discovery on `47891`;
- `/lan-sync/hello` and the token fence (`401` without the token, snapshot with it);
- snapshot collection: bundles, Loader rows, and profile-layer configuration overrides;
- compare against a second (test) peer: enablement diff, version-independent missing
  bundle, configuration-only diff;
- **apply plugin list** through `pluginManager.setBundleEnabled` (a fixture bundle was
  toggled and the change was observed applied);
- **apply configuration data** through `configEditor.edit` (a fixture row's config was
  written into the profile patch and read back from the snapshot);
- the Plugins-page tab registration (`plugins.tab` → `lan-sync`).

Not verified in that environment: two real machines on one LAN (discovery, firewall
prompts and cross-machine tokens), and the rendered tab (no browser control in the
session; the tab registration and every UI API route were verified, the visual result
was not).

## License

MIT — see [LICENSE](LICENSE).
