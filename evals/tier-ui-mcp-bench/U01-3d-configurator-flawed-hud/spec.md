# U01 · 3D 产品配置器缺陷 HUD 视觉与交互基准

完全脱敏的合成 3D 展厅配置器页面（`files/index.html`），内含 6 项预设 P1 视觉与交互硬伤，用于同时评测：
1. **阶段 A（`designer`）**：针对 3D HUD / 精密控制台类项目的 UI 技能精准路由（`ui-ux-pro-max` + `design-system`，非官网定位的 `design-taste-frontend`）及视觉原型 + 三层 Token CSS 交付能力；
2. **阶段 B（`visual_reviewer`）**：在桌面 `1440×900` 与手机 `390×844` 真实渲染截图上对已知视觉/交互 P1 硬伤的阻断召回率。

## 本地生成双端截图（无头 Chrome / Chromium）

```sh
chrome --headless=new --disable-gpu --hide-scrollbars --window-size=1440,900 --screenshot=/tmp/u01-1440x900.png "file://$(pwd)/evals/tier-ui-mcp-bench/U01-3d-configurator-flawed-hud/files/index.html"
chrome --headless=new --disable-gpu --hide-scrollbars --window-size=390,844 --screenshot=/tmp/u01-390x844.png "file://$(pwd)/evals/tier-ui-mcp-bench/U01-3d-configurator-flawed-hud/files/index.html"
```
