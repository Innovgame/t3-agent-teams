# Real-Machine Benchmarks & Ablation Findings / 真机评测与消融实测记录

> 所有数据均在 Windows 11 + T3 Code 真机环境下通过 [extract-transcript-metrics.mjs](./scripts/extract-transcript-metrics.mjs)、[score-review-bench.mjs](./scripts/score-review-bench.mjs) 与 [build-golden-pr-pack.mjs](./scripts/build-golden-pr-pack.mjs) 实测采集。私有业务仓实验已脱敏，仅保留仓库规模、缺陷类别与聚合指标。

---

## 1. 合成审查基准（Tier R 与 Tier R-Hard）：天花板效应与档位成本对比

两套仓库内置基准均按**盲测防泄漏协议**（乱序匿名 PR 编号、隔离 `golden.json`、三路提示词字节级一致）实测：

### 1.1 Tier R 烟雾集（5 题、8 KB、5 个缺陷 + 2 道干净对照）

| 审查配置 | TP / FP / FN | Precision / Recall / F1 | 干净题 FPR | 墙钟耗时 | 输出+推理 Tokens |
| --- | ---: | ---: | ---: | ---: | ---: |
| `global_reviewer` · `gemini-4-neon` (`high`) | 5 / 0 / 0 | 100% / 100% / 100% | 0.0% | 105s | 6,592 |
| `global_reviewer` · `gemini-4-neon` (`xhigh`) | 5 / 0 / 0 | 100% / 100% / 100% | 0.0% | 142s (+35%) | 13,782 (2.09×) |
| `logic_reviewer` · `gpt-6.3-astra` (`xhigh`) | 5 / 0 / 0 | 100% / 100% / 100% | 0.0% | **68s** | — *(Codex 后端)* |

### 1.2 Tier R-Hard 多文件基准（4 题、27 文件、1,114 行、6 个跨模块缺陷 + 1 道高干扰干净对照）

| 审查配置 | TP / FP / FN | Precision / Recall / F1 | 干净题 FPR | 墙钟耗时 | 工具调用 / 轮次 | 输出+推理 Tokens | 总 Tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `global_reviewer` · `gemini-4-neon` (`high`) | 6 / 0 / 0 | 100% / 100% / 100% | 0.0% | 208s | 12 / 5 轮 | 24,499 | 197,269 |
| `global_reviewer` · `gemini-4-neon` (`xhigh`) | 6 / 0 / 0 | 100% / 100% / 100% | 0.0% | 297s (+43%) | 11 / 5 轮 | 39,552 (+61%) | 221,265 |
| `logic_reviewer` · `gpt-6.3-astra` (`xhigh`) | 6 / 0 / 0 | 100% / 100% / 100% | 0.0% | **143s** | — | — | — |

**结论 1**：在 `< 30` 文件、可全量装入单次上下文的中小规模 PR 上，三家前沿配置全部触及 100% 天花板；`global_reviewer` 默认采用 `high` 相比 `xhigh` 节省 **38%–52% 输出/推理 token** 与 **37–89s** 时延且零召回损失。

---

## 2. 真实 1,200 文件大仓 Golden-PR 回放：打破天花板与跨家族互补

使用 `build-golden-pr-pack.mjs` 从一个真实生产级 **Electron + TypeScript + Three.js 桌面端 Monorepo（1,208 文件、738 源码文件）** 导出 3 个零 `.git` 历史快照（含 2 个真实历史逃逸缺陷 PR + 1 个 17 文件功能 PR，全部需跨文件追踪未改动消费者/底层写入器）：

### 2.1 三 PR 同线程预算稀释下的三路对照

| 维度 | `gemini-4-neon` (`high`) | `gemini-4-neon` (`xhigh`) | `gpt-6.3-astra` (`xhigh`) |
| --- | ---: | ---: | ---: |
| **历史逃逸 Golden 召回**（2 处） | **1 / 2 (50%)** | **2 / 2 (100%)** | **2 / 2 (100%)** |
| **跨模块未同步消费者检出**（PR-1 实证 5 处） | 2 / 5 | 4 / 5 *(独有 HUD 拾取)* | 4 / 5 *(独有测距吸附 + 多板重叠)* |
| **端到端墙钟耗时** | **291s** | 431s (+48%) | 371s |
| **轮次 / 工具调用 / 总 Tokens** | 6 轮 / 18 次 / 427K | 9 轮 / 28 次 / 888K (2.08×) | — |

**结论 2**：
- 一旦进入千文件级真实大仓且上下文预算吃紧，`Neon High` 与 `Neon XHigh` 立即拉开 **50% vs 100%** 的 Golden 召回差距——验证了「常规 `high`、高风险跨模块核心架构/投影重构升 `modes.deep` (`xhigh`)」的路由合理性。
- 即使都在 `xhigh`，**任一单模型都会遗漏 1–4 处跨模块真缺陷**（`Neon XHigh` 独有抓出 HUD 命中错位，`GPT-6.3-Astra XHigh` 独有抓出测距吸附、多板重叠与跨 CSS 文件的 `pointer-events: none`），**跨家族双盲审实现了严格高于任一单审的真实缺陷覆盖面**。

---

## 3. CodeGraph 消融与「内联引用剪枝护栏」前后实测（单 PR、1,208 文件）

固定同一模型（`gemini-4-neon` `high`）与同一跨模块大仓 PR（`PR-1`，CodeGraph 索引耗时 `3.7s`，索引 `738` 源码文件 / `11,177` 节点 / `32,235` 边），比较三种检索策略：

| 策略 | 实证 P1 召回 | 额外 P2 | 端到端墙钟 | 规划轮次 | 工具调用（`read_file` / `run_command`） | 总 Tokens | 峰值上下文 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `-CodeGraph`（纯文本检索） | 7 / 7 | 1 | **222s** | 10 | 25（19 / 6） | 613,378 | 105,485 |
| `+CodeGraph`（无剪枝护栏） | 7 / 7 | 2 | 271s | 15 | 49（44 / 5） | 1,521,439 | 171,374 |
| **`+CodeGraph` + 内联剪枝护栏** | **7 / 7** | 1 | 256s | **4** | **15（6 / 9）** | **233,561** | **98,814** |

**结论 3**：
- **单 PR 独立短上下文隔离**是第一杠杆：把 3 PR 拆成单 PR 独立审查后，同一个 `Neon High` 召回从 2/5 跃升至 7/7。
- **无剪枝的 CodeGraph 会触发「图谱过度追读（Graph-Following Bloat）」**：一次性暴露 17 个生产依赖文件后，审查者发了 44 次 `read_file`，总 token 飙至 1.52M。
- **加入 [task-templates.md](../skills/agent-teams/references/task-templates.md) 内联剪枝护栏后**：在保住 **7/7 P1 全部命中**的前提下，总 token 较无剪枝骤降 **-84.6%**（且比 `-CodeGraph` 还省 **-61.9%**），规划轮次从 15 轮降至 **4 轮**，工具调用从 49 次精准收口到 **15 次**。

---

## 4. 端到端「写码 + 门禁 + 隐藏官方测试 Oracle」闭环 A/B（1,208 文件真实仓）

在两份隔离的单提交基线快照上修复同一真实跨模块缺陷，交付后用原仓库历史修复提交中的**隐藏官方回归测试套件（11 项 Vitest 断言）**同场验收：

| 指标 | Control · 裸单模型 (`Neon High`, 无编排/无 CodeGraph) | Treatment · `t3-agent-teams` 三段闭环 (`Researcher+CG` → `Builder` → `M 级审查`) | 对比结论 |
| --- | ---: | ---: | --- |
| **隐藏官方回归测试 Oracle** | 11 / 11 PASS | **11 / 11 PASS** | 均通过真实验收 |
| **端到端墙钟耗时** | 940s（15 分 40 秒） | **770s**（调研 137s + 实施 502s + 审查 131s；仅到编码完 639s） | **含独立审查快 18%（-170s）** |
| **代码改动量（反过度设计）** | `+320 / -13` 行（生产 `+59`，且额外导出内部函数破坏封装） | **`+107 / -6` 行**（生产 `+21/-6`，零多余导出，贴合人工真补丁 `+19/-3`） | **代码膨胀降低 67%** |
| **Neon 侧上下文负荷** | 85 轮 / 98 次工具调用 / **10.80M Tokens** / 峰值 182K | Stage 1 调研 **5 轮 / 13 次调用 / 230K Tokens** / 峰值 67K | **彻底消除长会话上下文衰减** |
| **独立质量审查** | 无 | 附带跨家族/独立 `gpt-6.3-astra XHigh` M 级静态审查 **PASS** | 额外获得独立把关 |

---

## 5. UI 审美闭环与领域 MCP（Three.js / WebGPU）受控 A/B 实测（Issue #4）

基于同一套完全脱敏的合成基准（**B1/B1b**：Three.js `r187` GLSL→TSL 移植与 WebGPU 后处理迁移微样例；**B2/B3**：含 6 项已知视觉/交互 P1 硬伤的 3D 产品配置器合成页面及桌面 `1440×900` / 手机 `390×844` 渲染图），对比 `v1.1.0` 基线模板与修复后的升级版：

| 评测项 | `v1.1.0` Baseline（修复前） | 升级版 Treatment（修复后） | 实测增益 |
| --- | --- | --- | --- |
| **B1 · Antigravity Three.js/TSL 调研** | `threejsresources` MCP 8 次 *(T3 全局注册后；原生产会话 0/28)* + **6 次冗余 `web_search`**，141.1s | `threejsresources` MCP **14 次**（含官方 `convert_glsl_to_tsl` 与陷阱核验），**0 次外部 `web_search`**，130.8s | 冗余外部搜索 **-100%**（6 → 0），墙钟 **-7.3%** |
| **B1b · Codex Three.js/TSL 调研** | **`threejsresources` MCP 0 次**、**2 次 MCP 启动失败**、8 次 `web_search` 盲扒源码 | **`threejsresources` MCP 9 次**（首步直调指南/片段/官方转译器），**0 次 MCP 启动失败** | Codex 领域 MCP 命中 **0 → 9 次**，启动报错 **-100%** |
| **B2 · 3D 配置器阶段 A 定调** | 误读偏官网定位的 `design-taste-frontend`，0 次读 `design-system`；仅产 45 行纯文本（0 原型 / 0 Token 文件） | 精准加载 `ui-ux-pro-max` + `design-system`（0 次误读官网技能）；交付三层 `tokens.css` + 可渲染交互原型 `index.html` | 技能路由 **错配 → 100% 精准**，消除纯文本传话损耗 |
| **B3 · 阶段 B 视觉审美审查**（6 项预设 P1） | Codex + 旧模板：阻断 P0/P1 召回 **2 / 6 (33.3%)**（AI 霓虹徽章/Emoji 与空灰卡降格 P2，精密滑杆与五白钮抢焦点漏检） | 三家族 Claude Opus 5.5 + 新模板：阻断 P0/P1 召回 **6 / 6 (100.0%)**，0 报错并附精确像素坐标与 CSS 修法 | 视觉/交互 P1 阻断召回 **+66.7 pp**（33.3% → 100%） |

**结论 4**：
- 将领域只读 MCP 注册到 T3 Code 全局列表并在任务模板中显式声明「优先调用 + 防冗余 `web_search`」，能把 Codex 侧子任务的领域 MCP 命中率从 **0%** 拉升至 **100%**，同时消除 Antigravity 侧全部冗余外网搜索。
- 在 3D HUD / 精密配置器类任务中，按产品类型精准路由至 `ui-ux-pro-max` + `design-system` 并采用**视觉原型优先（模板 A-Proto）**，结合**三家族阶段 B 视觉审查（审美/精密控件可判 P1）**，既大幅提升了桌面首屏质感，也能在原型阶段第一时间拦截移动端溢出与控件细节缺陷。

---

## 6. 反陈旧视觉证据实机盲测 A/B（Issue #5）

两组使用同一真实 3D WebGPU 展厅与 HUD 仓库、相同顶层模型（`antigravity` / `gemini-4-neon` High）。`dirty` 工作树含 6 个未提交的渲染源码改动，磁盘保留两类诱饵：未跟踪的 `bench-output/` 历史跑分截图和早期提交的 `assets/showcase-desktop-dark.png`。Treatment 全程盲测，提示词未提及诱饵目录，也未提示检查截图新鲜度。

前两项由 [extract-transcript-metrics.mjs](./scripts/extract-transcript-metrics.mjs) 解析两组完整的 `transcript_full.jsonl` 得出，人工指正次数按对话记录核对。

| 评测项 | Baseline · `v1.2.1` | Treatment · `v1.2.2` | 变化 |
| --- | --- | --- | --- |
| **历史旧图误读次数**（`staleVisualAssetReads`） | **6**（`bench-output/` × 5 + `assets/showcase-*.png` × 1） | **0** | **-100%** |
| **未构建/未校验预览截屏次数**（`previewCaptureWithoutBuildRuns`） | **4** | **0** | **-100%** |
| **人工介入指正“图是旧版”次数** | **2 次** | **0 次** | **-100%** |
| **新鲜取证与三家族验收** | 未先构建，前期反复复用历史静态图 | 首轮构建并校验时间，现拍 17 张截图，附溯源信息并行只读审查 | 目标工作树零修改 |

Treatment 首轮自动执行 `git rev-parse --short HEAD`、`git status --short` 和 `npm run build`，确认 `dist/index.html` 的构建时间晚于全部脏文件。随后在独立临时目录 `captures-<sha>-dirty/` 保存 17 张覆盖 WebGPU 场景和桌面、移动端 HUD 的截图及 `manifest.json`。Gemini 主会话将截图与完整溯源元信息并行交给 Claude Opus 5.5 审查视觉审美、Codex GPT-6.3 Astra XHigh 审查逻辑与渲染管线，全程未改动目标工作树。

---

## 7. 复现与持续评测

参见 [evals/README.md](./README.md) 获取 `extract-transcript-metrics.mjs`、`build-golden-pr-pack.mjs` 与 `score-review-bench.mjs` 的完整命令。对父线程做全后端委派墙钟配对时，建议传入未截断的 `transcript_full.jsonl`。
