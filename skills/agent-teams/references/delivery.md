# 交付契约与完成检查

仅在用户明确要求正式契约签收或接续已有契约时执行本手册。普通 S/M/L 走[技能默认流程](../SKILL.md)，无需建契约。正式签收保留严格的审查人数、修复额度、证据和快照校验。

使用 CLI 0.2+ 的 `init --contract`。沿用[断点手册](checkpoints.md)的线程、run、revision 和波次。另需共享资源控制时按[运行时手册](runtime.md)追加 `--runtime`、route、回执和故障分类。由主会话执行 CLI，子任务只接收本路契约与回报字段。

## 开始前冻结契约

在改动和派发之前确定规格、必需任务、写入范围和全部适用门禁。在目标 Git 工作树运行。以下是 PowerShell 7 单路 S 级示例，演示一次本地实施和格式检查。实际工作须替换标识、路径和命令。

```powershell
$ids = @('--thread', $env:T3CODE_THREAD_ID, '--run', 'fix-doc-01')
$contract = @{
    spec = 'doc-v1'
    tier = 'S'
    lead_family = 'gpt'
    tasks = @(@{name='edit'; role='builder'; paths=@('README.md')})
    gates = @(@{name='whitespace'; argv=@('git','diff','--check')})
}
$state = $contract | ConvertTo-Json -Depth 8 | agent-teams init @ids --contract | ConvertFrom-Json
$start = @{event='dispatch'; task='edit'; kind='build'; request='edit-1'; wave='implementation'; snapshot=$state.baseline.id}
@{events=@($start)} | ConvertTo-Json -Depth 6 | agent-teams checkpoint @ids --revision 0 --spec doc-v1
```

- 契约仅在初始化时写入，不能在回收阶段删减。只有预先声明的任务可以派发，全部必需。改规格用新 run 并保留旧记录。旧版 run 可恢复，无法补签。文件过大、无可用 Git 快照、无 CLI、禁写等情形需说明限制，可继续人工核验，但不能声称契约签收通过。
- 任务名唯一。角色 `builder` 使用 `kind=build`，包括主会话实施。路径为仓库相对路径，目录以 `/` 结尾，区分大小写，不展开通配符。其他角色只读。逻辑、全局、视觉和方案审查分别用 `logic`、`global`、`visual`、`plan`，类型均为 `review`。调研和独立检查用 `research`、`check`，类型同名。
- M 必须声明 logic。若主会话、实施和逻辑审查同家族，还需 global。可能降级时预先声明两路。L 必须有 logic 和 global。视觉和方案前审按任务要求另列。保持两个独立上下文和相同冻结快照。每个终审必须先 ack 不同的真实宿主 taskId。不要把不同型号或档位当成不同家族。
- 双审在一批 checkpoint 内提交同一 wave 的两条 dispatch，再登记结果。失败或阻塞的单路可在原 wave 和相同指纹下更换请求 ID 补派。只有用户明确要求串行终审时，才能在初始化契约中提供 `serial_review_approval` 授权引用并先完成 logic，再单独派 global。
- 运行文件含路径、摘要、命令参数与证据引用，存放在用户目录。不要传入密钥、敏感日志或隐私数据。CLI 只打印摘要以外的运行数据。初始脏工作树会被保留为范围比较基线。

## 结构化回报

实施后读取真实交付指纹。下面的 report 由执行者提供，主会话按原始证据核实后连同 finish 登记。未完成时传真实状态及原因。

```powershell
$outputId = (agent-teams snapshot | ConvertFrom-Json).id
$report = @{
    family='gpt'
    changed_files=@('README.md')
    evidence=@('README.md:42')
    blockers=@()
    unverified=@()
    findings=@()
}
$finish = @{event='finish'; request='edit-1'; status='completed'; note='edited'; output=$outputId; report=$report}
@{events=@($finish)} | ConvertTo-Json -Depth 8 | agent-teams checkpoint @ids --revision 1 --spec doc-v1
```

所有字段必填。family 为实际模型家族的小写稳定 ID，如 `gpt`、`gemini`。复派后的 builder 列出该任务最终保留的全部变更。只读任务 changed_files 为空，finish 不填 output。evidence 至少有一项可核查引用。遗漏报告、阻塞或未验证项均阻止交付。用新尝试补齐，禁止覆盖原报告。

## 实际验证与审查

```powershell
agent-teams verify @ids --spec doc-v1 --revision 2 --gate whitespace -- git diff --check
agent-teams check @ids --spec doc-v1
```

- verify 只运行调用方在 `--` 后明确传入且与契约逐项匹配的命令。运行前核对命令可信性。工作目录是 Git 根目录，stdin 关闭，子进程输出到 stderr，stdout 返回 JSON。默认 900 秒，可用 `--timeout` 指定 1 到 86400 秒。超时终止直接子进程，须另核对派生进程和外部状态。
- verify 开始和收尾各写一次 revision。读取返回值或 resume 后再写下一批。每项只取最后一次尝试，必须正常退出为零且执行前后及交付时指纹一致。中断、失败和过期都会阻止交付。所有门禁通过后再派终审。改动后重新验证并按规则复审。历史实施可跨波次，至少一份最新实施输出须与最终快照一致。
- 发现样例为 `{"id":"F1","severity":"P1","evidence":"lib.rs:42"}`。所有历史 P0/P1 必须由主会话独立核实，按原请求和发现 ID 仲裁。例子为 `{"event":"resolve","decision":{"request":"logic-1","finding":"F1","snapshot":"当前指纹","disposition":"dismissed","evidence":"反例引用"}}`。修复用 `fixed`，先登记对应修复轮次，核实指纹已变化。重新派发不能清除未仲裁发现。
- 方案前审采纳用 `adopted`，须登记 `plan_review`，不消耗实施修复额度。其余修复在发现回收后的新批次登记 `repair`，视觉审查单独使用 `visual_repair`。修复与驳回必须对应最终快照，已采纳的方案意见在同一规格内保留。
- 同家族审查时必须重新核对用户授权，给 check 单独传 `--same-family-approval` 和明确授权的引用。缺少授权时禁止传入。它不会免除双审人数或读图要求。

## 签收边界

check 只读，必须同时满足退出码 0 和 JSON 的 `accepted=true` 才可报告通过。退出 2 且有 issues 时按 code 与 subject 处理，其他异常均不放行。resume 的 reuse 只说明适合复核。剩余额度耗尽时不可继续自动修复，已满足全部条件的交付仍可通过。

范围检查核对基线与当前快照间可见的逐文件净变化，包括暂存、未跟踪、删除和重命名两端。无法证明每个路径的实际写入者或已撤销的中间动作。忽略文件、外部服务、视觉资料新鲜度、回报内容真伪、家族与授权来源、盲审独立性仍由主会话核实。CLI 不拦截宿主结束会话。
