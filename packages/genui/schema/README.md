# A2UI 1.0 schema snapshot

These files are copied verbatim from the A2UI specification at
`07cedd297cea06a0c0a6ce29469e222b893884c9`:

- `agent_to_renderer.json`
- `common_types.json`
- `basic-catalog.json`
- `catalog.json` (the same Basic catalog under the relative name referenced by
  the upstream component tree)
- `LICENSE`

`../src/schema/generated/` contains Ajv standalone validators compiled at build
time. They are checked in so the browser and WebView never compile schemas or
evaluate generated code at runtime.

The validator generation script is `scripts/generate-genui-schema.cjs`. Run it
from the repository root after changing a snapshot or catalog. The script
adds the local Zeus catalog and routes the four supported envelope operations.

The JSON snapshot and the generated validators are excluded from Prettier and
ESLint: the former must stay byte-identical to the pinned upstream files, and
the latter is one generated source line. `validate.ts` is the hand-written
adapter and follows the repository style normally.
