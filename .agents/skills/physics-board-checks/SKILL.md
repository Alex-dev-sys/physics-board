---
name: physics-board-checks
description: Choose and run regression tests for physics-board changes to drawing, physics, documents, storage or collaboration. Skip prose-only edits.
---

Use the smallest relevant checks, then widen for shared changes. Run from the repo root with RUN_CLOUD_INTEGRATION unset. Arguments below are spec basenames in tests/.

- Node logic and fake cloud: `npm run test:fast`. Filter with `-- physics-math` for expressions, vectors and KaTeX or `-- cloud-merge cloud-generation` for rebase. Include cloud-roles and cloud-versions for permissions and restore.
- Browser: `npm test -- <names> --workers=2`. Drawing → grid, eraser, line-style, tool-shortcuts. Physics UI → physics-tools, physics-presets. Files → board-files, pdf-pages, media-windows, export-pdf. Persistence → workspace, personal-board, cloud-local-copy.
- Shape schema changes span app/pdf-schema.mjs and app/board-shapes.ts. Check personal persistence, sync.spec.ts (local SQLite rooms) and fake cloud separately.
- Real Supabase tests create accounts and files. Only for an authorized isolated target, follow README.md “Проверка с отдельным Supabase” and tests/cloud-test-config.ts. Report untested integrations.

Use `npm run typecheck` for TS changes. For shared contracts run `npm test -- --workers=3` and verify the build when relevant. Check git diff after Next regenerates next-env.d.ts.
