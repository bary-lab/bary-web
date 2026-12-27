# Bary Web `v2.4.0`

[![CI](https://github.com/bary-lab/bary-web/actions/workflows/ci.yml/badge.svg)](https://github.com/bary-lab/bary-web/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/bary-lab/bary-web)](https://github.com/bary-lab/bary-web/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

**▶ [在线 WebGPU 实机交互演示（无需安装）](https://bary-lab.github.io/bary-web/) · ▶ [35 KB 零 CDN 单文件 HTML 演示](https://bary-lab.github.io/bary-web/killer-demo.html)**

**由 `78 KB`（gzip）零外部依赖 Rust WebAssembly 内核驱动的 WebGPU 优先 3D 引擎与 AI 几何校验运行时**——内置 SoA ECS、3D 刚体物理、骨骼蒙皮、Khronos 级 glTF 2.0/Draco 解析器、确定性 **`verify-3d` 穿模/悬空自动修复**、**`35.84 KB`（`10.08 KB` gzip）零 CDN 单文件 HTML 导出**，以及 **`bary/three` 一行兼容 Three.js 加速层**。

> **隶属 [Bary Lab](https://github.com/bary-lab) 开源 3D 管线**（详见 [`ARCHITECTURE.md`](./ARCHITECTURE.md)）—— 在纯 Rust 无头引擎 [**`bary`**](https://github.com/bary-lab/bary)（`849 KiB` 纯 CPU / `3.67 MiB` GPU）中由 AI 极速创作与路径追踪，再通过 **`bary-web`**（本仓库）完成确定性几何校验、浏览器审片与零依赖 Web 交付。

[English](./README.md) | **简体中文** | [发布说明 (`v2.4.0`)](./docs/RELEASE_NOTES_v2.4.0.md) | [架构设计](./ARCHITECTURE.md) | [更新日志](./CHANGELOG.md)

---

## 视觉与性能实测亮点 *（打开 Chrome 即可直接体验）*

### 1. 电影级 HDR 质感 vs Three.js 官方 `webgl_animation_keyframes`（`LittlestTokyo.glb`）

![同镜头左右对比：左 Three.js 0.188 官方示例 vs 右 Bary Web 赛博雨夜东京（实时湿路面 SSR、8 盏霓虹点光、12-Tap Vogel 软阴影、SSAO 与 HDR Bloom）](./docs/assets/tokyo-night-split.png)

> *同一份 3.9 MB Draco 压缩的 `LittlestTokyo.glb` 同步相机渲染。右侧在锁定 **60 FPS / 0.30 ms CPU**（比 Three.js 无光照官方示例 CPU 快 **2.9×**）的同时，实时叠加了湿路面 SSR 反射、软阴影、SSAO、8 盏实景霓虹灯、HDR Bloom 与 GPU 粒子雨。*

### 2. `bary/three` 一行迁移：兼顾旧 OOP 代码与 `InstancedMesh` 公平对标

![一行迁移对比：10,000 个标准 THREE.Mesh() 循环，左 three@0.188 (36.4 FPS / 16,950 draws) vs 右 bary/three (60.0 FPS / 4 draws)](./docs/assets/compat-1line-duel.png)

```diff
- import * as THREE from 'three';
+ import * as THREE from 'bary/three';
```

- **传统 OOP Three.js 代码（`10,000 × new THREE.Mesh()`）**：`bary/three` 自动合批为 WebGPU 间接绘制——帧率 **36.4 → 60.0 FPS**，Draw Calls **16,950 → 4**，CPU 提速 **11.2×**（`27.36 ms → 2.45 ms`）。
- **与优化后的 Three.js WebGPU `InstancedMesh` 公平对标**：即使 Three.js 手写 `InstancedMesh` 并开启 WebGPU，Bary Web 的 `78 KB` Rust WASM SoA 内核在 10 万动态 PBR 实体下 CPU 仍快 **3.2×**（`2.84 ms` vs `9.15 ms`），在 **36× 骨骼动画 `LittlestTokyo.glb` 超级都市** 下 CPU 快 **17.0×**（`1.51 ms` vs `25.66 ms`），Draw Calls 少 **39.2×**。

### 3. 内置 50 万 GPU 计算粒子 + 2,000 个 Rust 3D 碰撞刚体 *（零外部物理库）*

![50 万 GPU Compute 发光粒子 + 2,000 个 Rust WASM 金属碰撞刚体与湿黑曜石 SSR 反射](./docs/assets/physics-500k-arena.png)

---

## 30 秒 Killer Demo：本地一键跑通 AI 3D 闭环

```bash
git clone https://github.com/bary-lab/bary-web.git && cd bary-web
npm install && npm run build && npm run demo:30s
```

[`examples/killer-demo-30s.mjs`](./examples/killer-demo-30s.mjs) 在 **~20 ms** 内跑完完整的 5 阶段 AI 原生 3D 闭环：
1. **生成故障场景**：创建带经典 AI 生成缺陷的工业机械臂展示台 `bary.scene.v1` IR（9 节点、6 材质、3 光源）。
2. **确定性 `verifySceneIR` 审计**：精准检测穿模深度（`0.18 m` 地面穿插、`0.50 m` 底座穿插）、悬空高度（`1.35 m`、`0.42 m`）、未归一化四元数（`norm = 2.5000`）与相机裁剪状态（初始得分 **`10/100`**）。
3. **`autoFixSceneIR` + `diffSceneIR` 自动修复**：仅 **1 轮迭代（`~2.0 ms`）** 生成极简、可 Git Diff 的 **4 条 `bary.scene.patch.v1` 语义补丁**。
4. **复检通过**：校验 schema 与几何规则全部归零，**`passed: true`，得分 `100/100`**（热校验仅 **`~0.10 ms`**）。
5. **单文件零 CDN HTML 导出**：输出离线可交互 WebGPU PBR + Canvas3D 兜底查看器 `examples/out/bary-killer-demo.html`（**`35.84 KB` raw / `10.08 KB` gzip**，`0` 外部 CDN 链接）。

### 启动内置 Web 校验 MCP 服务 *（7 个确定性工具）*

Bary Web 内置零依赖 stdio JSON-RPC 2.0 MCP 服务，用于 `bary.scene.v1` 校验、自动修复与单文件 HTML 导出（与原生 [`bary mcp`](https://github.com/bary-lab/bary) 互补）：

```bash
node packages/engine/bin/bary-mcp.mjs
```

---

## 与 Three.js `0.188.0` 实测对比

以下性能数据均在真实 Chrome（Apple Metal 3 硬件 WebGPU，1440×900，4× MSAA，**20/20 WebGPU 校验通过，0 控制台报错，0 WebGPU 验证错误**）实测获得，可通过 `npm run test:e2e` 在本地复现。

### 同管线 `LittlestTokyo.glb` 动画与蒙皮扩展（`1×` 至 `36×`）

| 动画城市规模 | 节点 / 骨骼关节 | Three.js `0.188` FPS / CPU | **Bary Web FPS / CPU** | CPU 提速 | Draw Calls（`Three → Bary`） |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **1×** 官方示例 | 214 / 32 | 60.0 FPS / 0.86 ms | **60.0 FPS / 0.30 ms** | **2.9×** | `78 → 71` |
| **9×** 街区 | 1,926 / 288 | 60.0 FPS / 3.48 ms | **60.0 FPS / 0.49 ms** | **7.1×** | `696 → 71`（少 **9.8×**） |
| **16×** 城区 | 3,424 / 512 | 58.5 FPS / 5.98 ms | **54.7 FPS / 0.96 ms** | **6.2×** | `1,236 → 71`（少 **17.4×**） |
| **36×** 超级都市 | 7,704 / 1,152 | 38.5 FPS / 25.66 ms | **39.5 FPS / 1.51 ms** | **17.0×** | `2,780 → 71`（少 **39.2×**） |

### 10 万动态 PBR 实体群（Direct-SDR 对等路径，2048px 阴影）

| 实体数 | 引擎 | 平均 FPS | CPU Step | 相对耗时 | Draw Calls | JS 堆内存 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **100,000** | **Bary Web (Rust + WebGPU)** | **48.2** | **2.84 ms** | **1.0×** | **4** | **16.1 MB** |
| 100,000 | Three.js 0.188 (WebGPU `InstancedMesh`) | 47.4 | 9.15 ms | 慢 **3.2×** | 4 | 21.0 MB |
| 100,000 | Three.js 0.188 (WebGL2 `InstancedMesh`) | 43.6 | 22.67 ms | 慢 **8.0×** | 3 | 28.1 MB |

---

## 定位边界与已知限制

- **WebGPU 浏览器支持**：完整 HDR / SSR / 50 万 GPU 粒子能力需要支持 WebGPU 的浏览器（Chrome/Edge 113+、Safari 26+、支持 WebGPU 的 Firefox）；导出的单文件 HTML 查看器在无 WebGPU 环境下会自动无缝降级到零依赖 Canvas3D 软件渲染器。
- **`bary/three` 兼容范围**：覆盖主流 Three.js 核心 API（`Scene`、`PerspectiveCamera`、`WebGLRenderer`、`Mesh`、`InstancedMesh`、`Group`、`Object3D`、`Box3`、`Matrix4`、`Raycaster`、`MeshStandardMaterial`、`MeshPhysicalMaterial` 等），但不承诺 100% 覆盖全部 `three/examples/jsm` 插件或自定义 GLSL `ShaderMaterial`。
- **内置物理引擎定位**：零分配 Rust 空间哈希刚体物理专为轻量化体积（免下载 650 KB+ 外部物理库）设计；若需复杂关节约束、布娃娃或车辆悬挂，可搭配 Rapier/Jolt。

---

## 本地开发与验证命令

```bash
npm install
npm run build       # 编译 bary.wasm（~78 KB gzip）+ 引擎 + 展示页
npm run test        # 运行 35 项 Rust 单元测试 + 40 项 Vitest 引擎测试（5 个测试文件）
npm run demo:30s    # 运行 5 阶段 30 秒 Killer Demo 并生成零 CDN 单文件 HTML
npm run dev         # 启动 6 大实时 WebGPU 交互展示（Tokyo 36x / 50万粒子+物理 / 一行迁移 / 画廊 / 10万集群 / 自检）
```

## 开源协议

本项目核心代码采用 [MIT](./LICENSE) 协议开源。
