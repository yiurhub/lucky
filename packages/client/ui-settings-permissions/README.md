---
description: "The console's Permission rules page: dsh approval presets and allow/ask/deny permission-rule CRUD across policy layers."
kind: "package-reference"
---

# @lucky/ui-settings-permissions

English | [中文](README.zh.md)

## Summary

The Permission rules page manages which tool calls run without asking. A top control picks the dsh approval preset (sandbox × approval) and reflects changes made elsewhere, such as the `/permissions` composer command. Below it, rules are grouped Allow, Ask and Deny and show the matched pattern, the layer they live in and a delete action, with a filter and refresh. An inline form adds rules by tool spec, verdict and layer; deny wins globally across layers.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The package declares `lucky.client.windows = ["console"]` and registers the `permissions` page into `ctx.pages` (icon `nav-permissions`, order 120); the page title is Permission rules.

- **Approval preset**: the dropdown renders dsh's advertised preset table through dsh's client presentation and zh/en dictionaries; an in-force custom combination is shown display-only; selecting a preset calls `setPermissionMode`; the panel re-reads the mode on `permission.mode-changed` events; a danger-full-access preset shows a bypass badge.
- **Rule list**: grouped Allow, Ask and Deny; each row shows `toolName[:ruleContent]`, the layer badge and a delete button; the filter matches verdict and label; Refresh re-reads the list; the loading skeleton shapes to the panel height; empty and error states replace the list.
- **Add rule**: the input accepts `bash` (whole tool), `bash:git diff` (command prefix) or `write:/tmp/*` (path prefix); two dropdowns choose the verdict (Allow, Ask, Deny) and target layer (Local default, Session, Project, User, Policy); Enter submits, and the input clears while the list reloads on success.
- Add, delete and preset failures surface as toasts; a load failure replaces the list with an error state and Retry.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

`src/client.tsx` registers the page lazily. `src/permissions-panel.tsx` performs CRUD over the api client (`listPermissionRules`, `addPermissionRule`, `deletePermissionRule`, `getPermissionMode`, `setPermissionMode`), flattens the layer map in `policy`, `user`, `project`, `local`, `session` order, parses the spec on the first colon, filters with `useDeferredValue`, computes an adaptive skeleton over three groups, and subscribes through `connectEvents` for `permission.mode-changed`. Preset labels and dictionaries are imported directly from `@deepseek-ai/dsh-client-ui-permission-presets` so dsh stays the owner of preset ids and copy. `src/locales.ts` holds the page copy and `src/permissions-panel.module.css` the scoped styles.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [@lucky/ui-settings](../ui-settings/README.md) — the console page registry and refresh-on-activate helper.
- [@lucky/ui-primitives](../ui-primitives/README.md) — `Dropdown`, `TextInput`, `Badge`, `EmptyState`, `Modal` and icons.
- [@lucky/client-runtime](../runtime/README.md) — the permission RPC client, toast bus and event socket this panel uses.
- [@lucky/ui-settings-general](../ui-settings-general/README.md) — the sibling General page sharing the same settings frame.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders a console page only and contributes no model context.

#### KV Cache effect

It contributes no model context, so it has no effect on the KV cache.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The spec input splits on the first colon only (`toolName:ruleContent`), and rows support deletion rather than inline editing; changing a rule means delete and re-add.
- Rule changes made outside this page (runtime "don't ask again" additions or edits from another window) appear only after Refresh or reactivating the page; only preset changes are pushed live.
- An in-force preset combination that is not in dsh's advertised table is listed as a display-only entry and cannot be chosen as a target.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
