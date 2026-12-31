# Lucky Core Guidelines

Engineering rules for changes to lucky's own code. Read this index before finishing any change; open the owning file for the surface you touched.

| File | Covers |
|---|---|
| [general.md](general.md) | Repository-wide rules: provider layer, dsh-first, naming, comments, packages, errors, tests, docs |
| [backend.md](backend.md) | Backend packages, RPC handlers, contract services, dsh host/plugins, desktop main, persistence |
| [frontend.md](frontend.md) | Browser packages, stores, projections, UI components, styling, motion, i18n |

These rules are the repository's own; dsh's guidelines apply where lucky integrates with dsh. When a rule and the code disagree, the rule is the target — fix the code or update the rule in the same change.
