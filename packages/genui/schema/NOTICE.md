# Upstream notice

The JSON files in this directory are copied from
[a2ui-project/a2ui](https://github.com/a2ui-project/a2ui) at commit
`07cedd297cea06a0c0a6ce29469e222b893884c9` and are distributed under the
Apache License, Version 2.0 (see `LICENSE`).

Files copied without modification:

- `agent_to_renderer.json`
- `common_types.json`
- `basic-catalog.json`

`catalog.json` is `basic-catalog.json` under the relative filename used by the
upstream component reference. `scripts/generate-genui-schema.cjs` combines it
with the local Zeus catalog for offline validation; the local catalog itself is
derived from the catalog contract in `docs/design/genui-catalog-contract.md`
and is not an upstream artifact.

Ajv 8.17.1 (MIT) is used only at development time to emit the standalone
validators in `generated/`. The generated files carry no runtime Ajv
dependency and are shipped as part of the compiled package.
