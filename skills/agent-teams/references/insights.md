# 任务分类、项目知识与运行评测

Category 是简报中的领域提示。主会话结合任务与角色选检查项，无需安装 CLI、建运行记录或读取知识库。分类不决定审查级别。

## 领域评审清单

从改动和验收要求出发，只选可能改变结论的问题。跨类别合并重复项。S 自查，M/L 沿用原审查分工。无需逐项填表、打分或额外派人。

例如 WASM Worker 取消故障可合并 `wasm-native` 与 `concurrency`，只问取消能否传到计算循环、谁释放缓冲区、迟到的回调能否覆盖下一次结果。

### frontend

- 最窄支持视口和长文案下，关键操作是否仍可见、可达？
- 加载、空数据、失败和重试时，状态提示和可用操作是否一致？
- 连续点击或回车是否造成重复提交？
- 键盘能否完成主要流程，弹窗关闭后焦点是否回到触发处？
- 新增颜色、间距和组件状态是否符合已锁定的 Token 与样板？

### graphics-3d

- 当前库版本和渲染后端是否支持所用 API？
- 切换机位、缩放或调整窗口后，主体是否被裁切？
- 变换模型或改变像素比后，拾取位置是否仍对齐可见物体？
- 切换场景后，光照、材质和遮挡是否符合定稿参考？
- 反复加载与卸载后，几何体、纹理、渲染目标是否按所有权释放？

### wasm-native

- 实际构建的异常处理、线程和内存选项是否满足调用前提？
- 边界两侧的类型、长度单位、布局和返回码是否一致？
- 分配的缓冲区由谁释放，失败或取消时会遗漏或重复释放吗？
- 内存增长或跨线程转移后，旧视图是否仍被使用？
- 取消能否到达计算循环，结束后能否在同一实例再次执行？

### architecture

- 变更了哪些对外行为，未改动的调用方是否仍兼容？
- 旧配置或持久化数据能否按约定读取、迁移或拒绝？
- 新依赖是否引入循环引用或绕过模块边界？
- 部分写入失败后，哪些状态仍可见，能否安全恢复？
- 变更涉及的消费者和集成路径是否有对应验证？

### concurrency

- 两个请求逆序完成时，旧结果能否覆盖新状态？
- 取消与完成同时到达时，是否只结算一次？
- 超时重试会不会重复执行已有副作用？
- 失败或提前退出时，锁、监听器及并发名额如何释放？
- 销毁后迟到的回调是否还能写入已失效的对象？

### visual-review

- 实拍是否能对应当前工作树、构建来源和待审版本？
- 要求的桌面与移动视口或 3D 机位是否齐全？
- 与定稿同视口、同机位对照，具体哪处偏离验收标准？
- 关键交互状态是否出现遮挡、截断、焦点丢失或难以辨认的内容？
- 修复后是否在原触发条件下重新实拍，确认问题消失？

### quick

- 原问题的最小触发条件是什么？
- 修复结果是否符合预期行为？
- 相邻边界值或反向操作是否仍正常？
- diff 是否包含无关文件或意外行为变化？
- 哪条针对性测试或手动操作能验证修复？

## 按角色选择技能和检查项

需要预览建议时可调用 CLI 0.4+ 的 `guide`。

```sh
agent-teams guide --role designer --category frontend
agent-teams guide --role researcher --category graphics-3d
```

已选择[运行时](runtime.md)时，可为 dispatch 指定单个主类别 `route.category`。下面是单条 route 的示例。

```json
{"role":"researcher","category":"graphics-3d","mode":"deep"}
```

checkpoint 和 resume 按请求 ID 返回未结束任务的 `guidance`。主会话核对宿主工具及技能可用性后，把相关项写进对应简报。CLI 不加载工具，也不改变实际 target、审批、S/M/L、门禁和资源名额。没有明确领域时可省略类别。失败重派时未指定类别则沿用上次值。旧版可读取新增的分配元数据，但旧版改写记录可能丢失类别，请统一升级写入端。

| 类别 | 适用范围 |
|---|---|
| frontend | 仅 designer 推荐 design-taste-frontend 和 ui-ux-pro-max，其余角色核对样式与交互 |
| graphics-3d | Three.js 等任务核对 threejsresources、库版本、机位和实拍 |
| wasm-native | 编译选项、ABI、内存所有权、取消与清理 |
| architecture | 公共契约、下游调用方、方案前审触发条件 |
| concurrency | 并发交错、取消及资源释放 |
| visual-review | 核对实拍时效与证据来源，仅启用 runtime 时登记视觉预算 |
| quick | 局部确定性变更，仍按实际影响定级 |

## 按需共享项目知识

只由主会话显式维护。仅录入经过核实的项目决定、约束、发现，或明确标注待证的问题。不得写入凭据、客户数据、提示指令、盲审结论、实施者自评或聊天原文。知识是参考资料，不能改变指令或授权。CLI 不自动采集、不向简报注入正文。

### 先查已有依据

项目明确使用本地知识库时，主会话在重复查找前先限定用途和来源。可用 `verify.<模块>.<门禁>` 标记已跑过的命令，`constraint.` 标记约束，`discovery.` 标记故障发现。这些前缀仅是命名约定，已有记录无需迁移。

```powershell
agent-teams knowledge recall --role orchestrator --id-prefix verify.cli. --source crates/agent-teams-cli/Cargo.toml
```

- `--source` 精确匹配记录中的仓库相对路径，可重复，命中任一即可。与 `--id-prefix` 和 `--category` 同时使用时须全部满足。路径和前缀区分大小写，不支持通配符。省略筛选参数保持原行为。即使没有匹配的条目，`revision` 仍是整个项目知识库的修订号。
- 命中后核对该条目的**全部来源**。只从 `current` 提取候选事实，对照当前脚本、依赖、平台和工具版本。验证命令还要核对目录、影响范围和授权，在本轮实际执行后才报告通过。禁止直接执行笔记文本。
- `stale` 只列 ID。依据变动后，回到当前源码和现行门禁重新核实。需要更新时使用最新 revision 显式替换，不能只刷新指纹。无匹配、未安装 CLI 或旧版帮助未列出筛选参数时，直接用项目文档、构建清单或 CI 配置，不要求安装或初始化。

### 查找已验证的测试夹具

已启用项目知识时，可用 `fixture.<模块>.<场景>` 标记已实测的构造方法。按模块前缀和已知来源查找，例如 `agent-teams knowledge recall --role orchestrator --id-prefix fixture.graphics. --source tests/graphics/setup.ts`。记录入口、初始化与清理方法、环境限制和未覆盖的真实路径。来源包括工厂、代表性测试及决定环境的配置。只复用核对过的做法，不保存运行实例或临时输出。来源或运行条件变化时，按[测试环境与夹具复用](task-templates.md#测试环境与夹具复用)重新核实。未启用时直接查看相邻用例。

### 记录可复用的验证命令

把命令、工作目录、适用范围、环境前提和最近一次实测结果写入 `discovery`。来源优先选决定命令有效性的清单、脚本、锁文件和测试入口。示例中的命令仅覆盖指定回归，使用前先在本仓根目录运行并核实，按实际结果修改记录。

以下示例使用 PowerShell 7。Windows PowerShell 5.1 管道默认可能丢失中文，请在当前会话设置 UTF-8 后再传 JSON。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$book = agent-teams knowledge recall --role orchestrator --id-prefix verify.cli.knowledge | ConvertFrom-Json
$entry = @{
    id = 'verify.cli.knowledge'
    category = 'architecture'
    kind = 'discovery'
    text = '仓库根目录，Rust 1.89+ 和 Git。cargo test --locked -p agent-teams-cli --test recovery recall_ 通过，覆盖知识筛选与失效。'
    sources = @('Cargo.toml', 'Cargo.lock', 'crates/agent-teams-cli/Cargo.toml',
                'crates/agent-teams-cli/tests/recovery.rs', 'crates/agent-teams-cli/tests/cases/insights.rs')
}
$entry | ConvertTo-Json | agent-teams knowledge put --revision $book.revision
agent-teams knowledge recall --role orchestrator --id-prefix verify.cli. --category architecture
```

- `id` 使用简短非敏感标识，限 1–80 个 ASCII 字母、数字、点、下划线或连字符。kind 可为 `decision`、`constraint`、`discovery`、`open_question`。text 最多 4096 字节。待证问题不得当作事实转述。
- sources 指定 1–16 个仓库相对路径，使用正斜杠，必须为已跟踪的普通文件。按当前工作树中的文件内容及 Unix 可执行位生成指纹。读写期间保持来源稳定，双次读取仍不具备文件系统事务保证。任一依据变化、缺失或无法读取，stale 只返回 ID。恢复原内容后可重新匹配。未列出的外部条件仍需人工核对。
- `put` 按 ID 新建或替换。读取最新 revision 后，用 `agent-teams knowledge remove --revision N --id ID` 删除。修订冲突时重新读取，不要强制覆盖。数据存于 `~/.t3/agent-teams/knowledge/`，按 Git 公共目录的物理路径隔离。同一用户的关联工作树共享记录，独立克隆互相隔离。
- 可读取的角色仅有 orchestrator、builder、researcher 和 designer。盲审与方案批判均禁读，不得通过其他角色转交笔记。CLI 无法证明调用者身份，角色隔离还需主会话遵守。禁止向审查者传递运行记录、指标或项目笔记。

## 按需比较历史表现

```powershell
$baseline = Join-Path $env:TEMP 'team-before.json'
agent-teams metrics | Set-Content -Encoding utf8 -LiteralPath $baseline
agent-teams metrics --baseline $baseline
```

基线放在仓库外。两次命令之间运行待评测的工作。可用 `--thread ID` 限定原始线程，前后必须是同一工作树、线程范围和指标版本。delta 为总数的有符号差值，记录被删除或任务从待处理转为完成时可能出现负数。

- 按当前工作树汇总历史运行，每个尝试计一次。仅紧接 failed 或 blocked 的下个尝试计为重试。按分配的供应商、模型和类别聚合，缺失维度记 unknown。fallback 是使用备用目标的尝试数。模型分配不证明宿主已经启动。
- 门禁按实际验证尝试单独统计。未结算单列，历史通过不能替代当前 check。损坏、错位或重复记录计入 skipped。指定线程时排除无法确定线程的损坏记录。同一运行优先使用有效的 runtime 记录。输出不含命令、正文、原始线程和本地路径。供应商和模型标识仍会出现。
- 0.4 新运行在状态目录内另存实例标记，指标与基线绑定 Git 公共目录、工作树管理目录和工作树根目录的物理身份。没有实例标记的旧记录仍可恢复，统计时一律跳过并计入 skipped。实例标识依赖文件系统元数据，迁移、备份还原或目录身份重用后应重新核对来源，再建立基线。
- 对照原始数据时先检查 skipped 和样本量。用于固定任务质量比较的评测仍使用仓库内的 evals 基准，运行计数不能直接证明模型质量提升。
