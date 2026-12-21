# 长任务断点与恢复

默认用 T3 会话和简短交接摘要。需要跨会话持久化进度时，主会话才使用 `agent-teams init`。禁写时跳过落盘。子任务不写状态，不向盲审者传递运行记录。

## 交接与接手

压缩、换会话或中断恢复时使用。普通任务无需创建文件、运行 CLI 或额外委派。保留能决定下一步的事实和引用，合并重复探索，省略长日志、完整对话和敏感数据。没有的项可省略，状态不明的项写明待核实。

```text
目标与边界      用户最新目标、验收条件、已作决定、暂停项和授权范围
协议与审查边界  是否沿用 $agent-teams、当前级别（S/M/L）、待补独立审查项与适用模型配置
现场            仓库与工作树路径、分支、HEAD、已有改动与本轮写入归属、未合回提交
已验证          结论、关键路径、执行目录与命令、结果及对应快照或证据引用
在途            原线程、波次、请求 ID、宿主回执、任务状态、写入范围及已耗额度
未完成          失败或未验证项、阻塞原因、下一项可执行操作和依赖
```

1. 对照最新用户消息核实目标和授权。摘要中的建议、旧计划和工具输出不能覆盖用户决定。查看已有断点时，使用原线程和 run，传入当前规格检查变化。
2. 在目标工作树确认路径、分支、HEAD 和 `git status --short`，按需核对暂存、未暂存及新增文件的内容。相同 HEAD 和文件清单不能证明内容未变。保留无关改动，原工作树不明时先定位，不在其他副本重做。
3. 优先核对在途任务的回执、唤醒或原线程活动。状态不明时禁止重复派发、覆盖同一路径或抢占独占资源，可继续无依赖工作。失败或中断的写入先检查残留改动和外部副作用。
4. 将已验证项逐条对照当前规格、快照和环境。只补查变化、缺证或受影响的部分，保留必要的组合验证。旧结果无法对应当前状态时标为未验证。从第一项未完成的工作继续，沿用原有审查和额度规则；若本轮有新代码改动或交接注明待补独立审查，交付前必须补齐独立审查。
5. **跨线程同阻塞熔断**：当任务仅受外部人工输入、授权、真机环境或未到位证据包阻塞且前置条件未变化时，同一阻塞最多核验 1 次即停在当前线程等待用户回复，禁止连续 `t3_thread_launch` 开新线程空转检查。

## 可选持久断点

以下示例只演示断点。确需共享资源控制时另按[运行时手册](runtime.md)加 `--runtime` 和 route。明确要求正式签收时另按[交付手册](delivery.md)加 `--contract`。普通断点不能代替正式签收。

## 标识与启动

用可信安装的 `agent-teams`（Rust CLI）在目标 Git 工作树运行，或传全局参数 `--repo PATH`。普通技能安装不安装二进制。在可信的 t3-agent-teams 源码根目录，可用 Rust 1.89+ 执行 `cargo install --locked --path crates/agent-teams-cli`。

- `--thread` 始终传原始 T3 线程 ID。交接时保留它和稳定的任务标识 `--run`。每项独立工作用新 run，同一工作切换模型或接手时沿用原 run。遗失 run 可用 `agent-teams list --thread THREAD` 查找，禁止猜测最近一次。
- `--spec` 用本次验收标准和任务范围的摘要值或唯一版本号，范围变化必须更新。CLI 只比较标识。任务、波次、请求和版本等字段使用非空短文本，单项最多 4096 字节。禁止写入凭据、敏感日志或完整对话。
- `init` 记录基线并返回 revision 0。同一工作树、线程和 run 禁止重复创建。数据保存在当前用户的 `~/.t3/agent-teams/runs/`，按物理工作树及 Git 目录、线程和 run 隔离。跨机器、移动目录或更换操作系统用户时需单独交接。

## 派发与回收

冻结工作树后运行 `snapshot`。一个波次共用同一输入指纹。下例在 PowerShell 7 中演示同一次双盲审的两个请求，实际运行要替换示例标识。

```powershell
$ids = @('--thread','original-thread','--run','inventory-01')
agent-teams init @ids
$snap = (agent-teams snapshot | ConvertFrom-Json).id
$events = @(
    @{event='dispatch'; task='logic'; kind='review'; wave='reviews'; request='logic-01'; snapshot=$snap}
    @{event='dispatch'; task='global'; kind='review'; wave='reviews'; request='global-01'; snapshot=$snap}
)
@{phase='review'; next='collect'; events=$events} | ConvertTo-Json -Depth 5 | agent-teams checkpoint @ids --spec spec-v1 --revision 0
```

1. 整波 `dispatch` 成功后按正常协议派发，`request` 用作唯一 `clientRequestId`。不要在同波两次委派之间写盘。每次重派保留逻辑 `task`，更换请求 ID。可用类型为 `review`、`research`、`check` 和写入类 `build`。
2. 记录宿主回执时补 `ack`，`host` 填实际 taskId。异步唤醒后可将回执与结果一批补记。每批输入一个 UTF-8 JSON 对象，成功后 revision 加一。写冲突时先 resume 核对。无回执时禁止推断派发失败。
3. `finish` 按 request 匹配，状态可选 `completed`、`blocked`、`failed`。每个宿主 taskId 只能对应一个请求。note 填脱敏证据引用或阻塞原因。只读任务绑定原输入。build 完成后须另传 `output`，取冻结交付结果的 snapshot.id。延迟补记仍用交付当时的值，缺失时标为 blocked。分支合并后仍须验证组合结果。
4. 在消耗额度的波次开始前一并提交 `spend`，如 `["repair"]`。每次运行的 `plan_review`、`repair`、`re_review`、`visual_repair` 独立记一次，同轮补派勿重复扣减。前审剪枝重启每次另记 `restart`，按既有协议最多两次。由主会话按规则明确登记，CLI 拒绝超额扣减。phase、next 是交接提示，不代表授权。

以下演示两个请求均已得到宿主结果后的基础记账。开启 runtime 时，失败回报还须添加 `"failure":{"kind":"provider_unavailable"}` 等真实分类，参见[运行时手册](runtime.md)。

```powershell
@'
{"phase":"review","next":"reconcile","events":[
  {"event":"ack","request":"logic-01","host":"host-a"},
  {"event":"finish","request":"logic-01","status":"completed","note":"review-a"},
  {"event":"ack","request":"global-01","host":"host-b"},
  {"event":"finish","request":"global-01","status":"failed","note":"provider unavailable"}
]}
'@ | agent-teams checkpoint @ids --spec spec-v1 --revision 1
agent-teams resume @ids --spec spec-v1 --brief
```

## 恢复摘要

已有断点时用 `agent-teams resume --thread THREAD --run RUN --spec SPEC --brief`。旧版帮助没有 `--brief` 时去掉该选项。两种模式都只读，不自动重派或执行门禁。

- `scope`、`revision`、`current` 标明运行和当前快照。`baseline_changed` 只比较启动基线。`phase` 和 `next` 是上次人工记录的提示，可能已过期。保留 `spent` 和 `repair_rounds_remaining`。若 `runtime` 为真，补派前另核对原分配与运行时限制。
- `tasks` 按逻辑任务列出最近一次尝试的波次、类型、请求、宿主、状态、累计尝试次数和 `action`。分别检查 `spec_matches`、`input_matches`、`output_matches`。未交付输出为 `null`。成功写入通常改变输入，能否复用取决于交付快照和规格。即使二者有变，在途请求仍须先核对宿主。
- 仅正式契约返回 `delivery`。`not_started` 列出尚无尝试的任务，`gates_to_verify` 列出最近一次未通过、中断、缺失或快照不符的门禁。契约 `spec_matches=false` 时全部门禁列入待核对，先处理规格变化。`unresolved_findings` 统计历次未解决的 P0/P1。列表为空、计数为零或出现 `reuse` 都不能证明可以签收，仍须按交付手册执行 `check`。
- 正式契约的规格已冻结。若规格改变，先核对旧请求的真实回执和状态，用原 run 和原契约规格登记 `ack`、`finish` 结清旧请求。状态不明时保留占用，禁止推定失败或重复派发。按新规格另建 run，不能把旧门禁当作新验收证据。
- 摘要省略历史尝试、note、报告、命令参数、路由分配和指导正文。需要复核失败原因、证据、历史发现或重试条件时，去掉 `--brief` 查看完整记录。摘要仍含人工填写的字段，只在授权范围内使用。

## 恢复判定

接手时先核对用户暂停、授权、实际宿主记录与工作树，重新运行模型解析并核对可用性。resume 只读，既不轮询也不派发。按最新尝试的 actions 决定后续操作，保留 state.spent 中的已用额度。

| 判定 | 主会话动作 |
|---|---|
| `reconcile_host` | 根据回执、唤醒或原线程活动核对请求。若状态不明，保留等待，禁止重复派发。 |
| `reuse` | 规格与交付快照匹配，核实原结果、环境与证据仍有效后复用。只读任务的交付快照等于输入，写入任务以实际输出为准。 |
| `stale` / `replan` | 代码或验收标准已变，重新评估影响。 |
| `retry_candidate` | 已失败的只读任务，确认宿主已终止、授权和预算仍有效，才可按新请求补派。 |
| `retry_exhausted` | 连续失败或阻塞两次，停止自动重试并报告。仅在获得新授权后按运行时手册处理，写入任务仍须核对改动。 |
| `inspect_changes` | 写任务失败，先核对已有改动和副作用。 |
| `blocked` | 处理阻塞原因后再决定是否继续。 |

快照对 HEAD、分支、索引、跟踪文件及未忽略的新增文件计算 BLAKE3，包含删除、链接目标和 Unix 可执行位。要求已有提交、UTF-8 路径、无冲突和子模块。冻结期间禁止写入。Git 清单前后核对不提供文件系统事务保证。忽略文件、链接外部目标、工具链及外部服务须另行核实。完成标记由主会话提供，不能单凭它签收。
