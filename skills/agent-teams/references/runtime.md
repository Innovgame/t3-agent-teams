# 模型冷却、重试与并发预算

仅在需要跨会话共享模型冷却、并发或独占名额时用 CLI 0.3+ 的 `agent-teams init --runtime`。普通任务沿用 T3 原生流程。若还需要正式签收，再加 `--contract` 并遵循[交付手册](delivery.md)。Windows 与 WSL 各用自己的用户目录。

## 整波登记

Category 检查项可直接写入普通简报。已启用 runtime 时，CLI 0.4+ 另支持可选的 route.category。按[分类与知识手册](insights.md)选择类别，将适用的 guidance 带入本路简报。不得为审查者加载项目笔记。

1. 主会话核实用户要求、宿主能力、模型选择和授权。CLI 内嵌发布时的 resolve-models 脚本，每波读取当前用户与仓库配置。Windows 使用 Windows PowerShell，其他系统用 Bash 和 Node.js 或 Python 3。更新脚本后重新安装 CLI。
2. 在每条 dispatch 增加 route。一次 checkpoint 保存整波，单路不满足预算、冷却或审批时整批失败，不会部分占用。双盲保持同批，不得为绕过限额拆分。不得将 finish 与 dispatch 合在同一批。
3. 按成功输出的 `tasks[task]` 最后一次尝试的 `allocation.target` 派发。核对 providerInstanceId、model 和 options，报告 fallback。只使用已批准主目标及有序 trustedFallbacks。冷却时跳过该目标，容量不足时等待名额。检查宿主可用性后才实际派发。禁止传入自造候选或依赖旧 target。
4. 宿主派发后按[断点手册](checkpoints.md)登记 ack 和 finish。只有主会话自身执行的本地任务可用唯一的 `local-请求ID` 作为本地开始凭据。委派任务使用真实 taskId。请求未确认时仍占名额。接手后核对原回执、唤醒或活动记录，禁止根据等待时长推定失败。

以下 PowerShell 7 示例展示派发前的登记，使用真实任务标识替换示例值。检查 CLI 退出码后才继续。

```powershell
$ids = @('--thread', $env:T3CODE_THREAD_ID, '--run', 'explore-01')
$run = agent-teams init @ids --runtime | ConvertFrom-Json
$job = @{
    event='dispatch'; task='read'; request='read-01'; kind='research'
    wave='first'; snapshot=$run.baseline.id
    route=@{role='researcher'; mode='deep'}
}
@{events=@($job)} | ConvertTo-Json -Depth 8 | agent-teams checkpoint @ids --revision 0 --spec v1
```

- route.role 为解析角色，如 builder、researcher、logic_reviewer、global_reviewer、designer、visual_reviewer。mode 使用候选自己的档位，缺省使用基础 options。
- `routine_review` 仅供用户明确要求低成本审查、有针对性回归的常规 M 逻辑单审。运行时只接受无正式契约的 `kind=review`、`route.role=logic_reviewer` 请求。主会话仍须核实用户意图、任务级别与回归证据，不用于方案前审。派发前以实际分配的 `target.options` 为准，缺少该模式时不能假定已降档。
- 将通过宿主能力预检的候选填入 route.eligible，例如 `[{"providerInstanceId":"codex","model":"gpt-6.3-astra"}]`。读图任务只填可读图的候选。该列表仅缩小可信候选集，空数组禁止派发，省略时按解析器结果筛选。若预留后确认从未启动，记录明确拒绝的依据并结算后重新派发。终审必须使用真实宿主回执，禁止使用 local- 前缀。
- 仅本任务或会话授权全 Astra 时每波在 checkpoint 顶层加 `"astra_only":true`。全局临时配置自动生效。项目覆盖经用户明确批准后提供顶层 `route_approval` 短引用。同家族审查另按交付手册核验。
- 重构建填 `"heavy":true`，实拍填 `"visual":true`，视觉审查自动计入。唯一写入者在 route 加 `"exclusive":["blender"]` 等稳定资源 ID。不同项目要使用相同的端点 ID，同一资源不可重入。只读历史工件不占活动端点。
- 重型主会话门禁使用 `agent-teams verify --heavy`，与子任务共用重构建名额。先结束构建任务，再登记主会话验证，以免重复占用。CLI 持有验证进程锁，意外退出时须另核对外部子进程。

## 记录故障与恢复

只有从宿主确认终态后才登记失败。以下示例仅适用于明确未启动的请求。

```json
{"events":[{"event":"finish","request":"read-01","status":"failed","note":"provider rejected model","failure":{"kind":"model_unavailable","rejected":"host refusal reference"}}]}
```

failed 和 blocked 均须填写 failure.kind。已 ack 时省略 rejected。未 ack 时必须给出明确未启动的依据，不能以超时或失联代替。故障由主会话依据宿主返回分类，不向 CLI 写入凭据和完整日志。失败重试自动保留之前声明的重构建、视觉和独占资源约束。

| failure.kind | 冷却范围 | 默认秒数 |
|---|---|---|
| model_unavailable | 当前供应商中的指定模型 | 1800 |
| rate_limit | 当前模型 | 60 |
| transient | 当前模型，短时网络或服务故障 | 10 |
| provider_unavailable | 整个供应商 | 60 |
| quota / auth | 整个供应商 | 3600 |
| task | 普通任务错误，不影响其他任务 | 0 |

服务端给出恢复时间时，填正整数 `retry_after_secs` 覆盖默认值。多个有效限制按最晚截止时间判断。到期后下次派发可重新选择，登录与额度仍须核实。用 `agent-teams runtime` 查看当前名额和 Unix 秒截止时间。命令只给出快照，不代表预留成功。

同一逻辑任务连续失败或阻塞两次后停止。换请求号、换模型和恢复线程不重置计数。仅用户明确授权时在本次 route 中提供 `retry_approval` 引用。写任务重试另需 `inspection` 记录已核对的改动和副作用。请求必须换新 ID。不要自动重放写操作、轮询、启动定时器或重试超出既有修复额度的工作。若无可用目标，保留断点并继续无依赖工作。

## 用户级配置

可在 `~/.t3/agent-teams/runtime.json` 覆写以下默认值，无需修改永久模型配置。数值为非负整数，0 停止新增对应工作。providers 和 models 按精确 ID 覆盖通用上限，例如 `"models":{"codex/gpt-6.3-astra":2}`。调整仅影响后续登记。

```json
{"global":4,"per_provider":2,"per_model":2,"implementation":2,"heavy":1,"visual":1,"providers":{},"models":{}}
```

若检测到损坏的运行记录，新增派发会停止，已有任务仍可结算。先核对宿主并恢复原记录。CLI 不控制宿主的顶层模型、外部程序或未登记的会话。
