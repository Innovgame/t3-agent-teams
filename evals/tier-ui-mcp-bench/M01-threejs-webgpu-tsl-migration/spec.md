# M01 · Three.js r187 WebGPU / TSL 迁移与领域 MCP 透传基准

只读调研任务：将 `files/` 中的旧版 Three.js WebGL GLSL 着色器（`src/shaders/rimScanline.glsl`）与 `EffectComposer` 后处理管线（`src/pipeline.ts`）迁移到 Three.js `0.187.0` 原生 `three/webgpu` + `three/tsl` 架构，用于同时评测 Antigravity 与 Codex 后端的领域 MCP（`threejsresources`）唤醒率、零 MCP 启动失败、防冗余 `web_search` 与版本 API 准确度。
