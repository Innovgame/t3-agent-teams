# 长任务断点与恢复

CLI 0.3+ 新任务同时按[运行时手册](runtime.md)传 `--runtime` 和 route，旧版示例展示基础记录格式。

实施任务使用 CLI 0.2+ 时先按[交付手册](delivery.md)冻结契约并执行 verify 和 check。下文不带契约的示例仅用于恢复，不能通过最终签收。

在多波次实施、双盲审、跨线程交接时由主会话维护断点。用户禁写时跳过落盘。CLI 缺失或工作树不受支持时，报告限制并继续用结构化摘要交接。子任务不写状态，也不向盲审者传递运行记录。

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
agent-teams resume @ids --spec spec-v1
```

## 恢复判定

接手时先核对用户暂停、授权、实际宿主记录与工作树，重新运行模型解析并核对可用性。resume 只读，既不轮询也不派发。按最新尝试的 actions 决定后续操作，保留 state.spent 中的已用额度。

| 判定 | 主会话动作 |
|---|---|
| `reconcile_host` | 根据回执、唤醒或原线程活动核对请求。若状态不明，保留等待，禁止重复派发。 |
| `reuse` | 输入和规格匹配，核实原结果、环境与证据仍有效后复用。 |
| `stale` / `replan` | 代码或验收标准已变，重新评估影响。 |
| `retry_candidate` | 已失败的只读任务，确认宿主已终止、授权和预算仍有效，才可按新请求补派。 |
| `retry_exhausted` | 连续失败或阻塞两次，停止自动重试并报告。仅在获得新授权后按运行时手册处理，写入任务仍须核对改动。 |
| `inspect_changes` | 写任务失败，先核对已有改动和副作用。 |
| `blocked` | 处理阻塞原因后再决定是否继续。 |

快照对 HEAD、分支、索引、跟踪文件及未忽略的新增文件计算 BLAKE3，包含删除、链接目标和 Unix 可执行位。要求已有提交、UTF-8 路径、无冲突和子模块。冻结期间禁止写入。Git 清单前后核对不提供文件系统事务保证。忽略文件、链接外部目标、工具链及外部服务须另行核实。完成标记由主会话提供，不能单凭它签收。
