# ADR-002：Core/UI 发布配对改为制品摘要绑定

- 状态：已接受
- 日期：2026-12-07
- 取代：`docs/release/pairing-release-order.md` 中「最终 UI commit 必须等于 Core
  记录 `uiCommit`」的硬门禁

## 背景

Core 的 release tag 内保存 `uiCommit`，UI 发布门禁要求该字段与 UI main 的
release SHA 逐字相等。这条规则无法稳定满足：

1. Core 记录写入时，UI 分支还没有合并；GitHub 的 squash merge 会生成新的
   commit SHA。
2. Core 发布前 UI 的 `pnpm-lock.yaml` 无法解析新的 `@zeus-js/*` 版本，最终
   lockfile 必然产生在 Core 发布之后，也就是另一个 commit。
3. 结果每次都要走 amendment：写证据包、创建额外 protected tag、重新验收，
   发布被元数据流程卡住，而不是被制品质量卡住。

## 决策

rc/latest 的默认配对方式改为 **Artifact binding**：

- Core tag 内的 `uiCommit` 仍然读取并记录，但只作为「候选声明」，不再要求与
  UI release SHA 相等。
- 发布门禁继续强制：
  - `coreVersion` 等于 Core tag 版本；
  - 所有 `@zeus-js/*` pin 等于 `coreVersion`；
  - 发布 checkout 等于 release SHA；
  - `pnpm-lock.yaml` 存在且可计算 sha256。
- `uiVersion` 在 Core 记录中是声明值。direct 模式仍要求与发布版本相等；
  artifact 模式允许 UI follow-up 版本（例如 Core rc.11 对应 UI rc.12），
  报告记录 `declaredUiVersion`，实际制品由 tree、lockfile 和 registry
  provenance 绑定。
- pairing 报告写出：
  - release commit、根 tree、`pnpm-lock.yaml` sha256；
  - Core 记录的 `uiCommit` 与 `commitMatchesDeclared`；
  - `pairingMode: "direct" | "artifact"`。
- 发布后的 registry 验证继续要求每个 tarball：
  - registry integrity 与其 SLSA provenance subject 的 sha512 一致；
  - provenance 的 source commit 等于 release SHA；
  - workflow repository / path / ref 符合发布工作流。

因此，最终绑定关系是：

```text
Core v<coreVersion> (immutable tag + commit)
  ↕ versions + @zeus-js pins
UI pairing report (release commit + tree + lockfile sha256)
  ↕ npm integrity + SLSA provenance (source commit = release commit)
published @zeus-web tarballs
```

## 保留的 fail-closed 行为

- Core tag 不存在、无法解析、或记录缺失/损坏：拒绝。
- 版本或 pins 不一致：拒绝。
- 发布 checkout 不是 release SHA，或 tree/lockfile 摘要无法计算：拒绝。
- 同名 npm 版本已存在：由 registry 拒绝覆盖；partial publish 由 preflight
  明确区分 PUBLISHED / ABSENT / FAILED。
- 任一 tarball 缺 integrity、缺 provenance、provenance commit 不匹配：拒绝。

## 后果

- squash merge 和「Core 后生成 lockfile」不再触发 amendment。
- Core 记录中的 `uiCommit` 不再是发布阻断条件，审计时以 pairing 报告的 tree /
  lockfile 摘要与 registry 报告为准。
- amendment 机制保留，但只用于异常恢复，不再作为正常发布路径。
- 不再要求为了配对元数据重发 Core 或移动 tag。
