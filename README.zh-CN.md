# Bary `v2.4.0`

[English](./README.md) | **简体中文** | [发布说明 (`v2.4.0`)](./docs/RELEASE_NOTES_v2.4.0.md) | [架构设计](./ARCHITECTURE.md) | [更新日志](./CHANGELOG.md)

**AI 原生、WebGPU 优先的高性能 3D 引擎：零外部依赖 Rust WebAssembly 内核（仅 `78.00 KB` gzip，内置 SoA ECS + 3D 刚体物理 + 关键帧动画 + 骨骼蒙皮 + Khronos 级 glTF 2.0/Draco 解析器）+ 双向 `bary.scene.v1` 场景 IR + 确定性 `verify-3d` 几何审计与自动修复 + 内置零依赖 `bary-mcp` 服务 + `35.84 KB`（`10.08 KB` gzip）单文件零 CDN HTML 导出 + 生产级 `bary/three` 一行迁移兼容层。**

> **隶属 [Bary Lab](https://github.com/bary-lab) 开源生态**（详见 [`ARCHITECTURE.md`](./ARCHITECTURE.md)）—— 在纯 Rust 无头引擎与 GPU 路径追踪器 [**Bary**](https://github.com/bary-lab/bary)（MIT/Apache-2.0）中由 AI 极速创作与渲染，并通过 **Bary Web**（`bary-lab/bary-web`，MIT WebGPU/WASM 运行时）完成确定性验证、浏览器审片与零依赖 Web 交付。

---

## 30 秒 Killer Demo：本地一键复现

```bash
npm install && npm run build && npm run demo:30s
```

[`examples/killer-demo-30s.mjs`](./examples/killer-demo-30s.mjs) 在 **~24 ms** 内跑完完整的 5 阶段 AI 原生 3D 闭环：
1. **生成故障场景**：创建带经典 AI 生成缺陷的工业机械臂展示台 `bary.scene.v1` IR（9 节点、6 材质、3 光源）。
2. **确定性 `verifySceneIR` 审计**：精准检测穿模深度（`0.18 m` 地面穿插、`0.50 m` 底座穿插）、悬空高度（`1.35 m`、`0.42 m`）、未归一化四元数（`norm = 2.5000`）与相机裁剪状态（初始得分 **`10/100`**）。
3. **`autoFixSceneIR` + `diffSceneIR` 自动修复**：仅 **1 轮迭代（`2.54 ms`）** 生成极简、可 Git Diff 的 **4 条 `bary.scene.patch.v1` 语义补丁**。
4. **复检通过**：校验 schema 与几何规则全部归零，**`passed: true`，得分 `100/100`**（热校验仅 **`0.15 ms`**）。
5. **单文件零 CDN HTML 导出**：输出离线可交互 WebGPU PBR + Canvas3D 兜底查看器 `examples/out/bary-killer-demo.html`（**`35.84 KB` raw / `10.08 KB` gzip**，`0` 外部 CDN 链接）。

也可以直接将任意支持 MCP 协议的 AI Agent（Claude、Cursor、Windsurf 等）接入内置零依赖 stdio 服务：

```bash
npx bary-mcp   # 暴露 7 个确定性 3D 工具（JSON-RPC 2.0 stdio）
```

---

## `v2.4.0` 核心亮点

- **生产级 `bary/three` Three.js 一行迁移兼容层**：
  - 完整常量：`FrontSide`、`BackSide`、`DoubleSide`、`SRGBColorSpace`、`LinearSRGBColorSpace`、`NoColorSpace`。
  - 扩展材质：`MeshPhysicalMaterial`（支持 `transmission`、`ior`、`emissiveIntensity`、`alphaMode`、`alphaTest` 及 `DoubleSide` → `doubleSided`）。
  - 实例化渲染：`InstancedMesh`（`count`、`setMatrixAt`/`getMatrixAt`、`setColorAt`/`getColorAt`、`instanceMatrix`、`dispose`）。
  - 核心 3D 数学与查询：`Box3`（支持层级与 `InstancedMesh` 的 `expandByObject`/`setFromObject`、`intersectsBox`、`getSize`/`getCenter`）、`Matrix4`（含**负缩放手性守恒的 `decompose`**、`determinant`、`compose`、`multiply`、`invert`）以及 `Raycaster`（精确 Ray-vs-OBB 与 `InstancedMesh` `instanceId` 拾取）。
  - 场景图与阴影健壮性：`Object3D.traverse()`、`Object3D.remove()` 子树句柄递归销毁、全链路幂等 `dispose()` 以及 `DirectionalLight.shadow.normalBias`。
- **`bary-studio` ↔ `bary` 跨仓库 `bary.scene.v1` 100% 字段级对齐**：
  - 原生兼容 `bary-studio` 导出的 camelCase JSON、`generator: "bary-studio"`、天空盒预设、`BTreeMap` 字典序参数、`meshInline` 真实顶点/索引重建、`gltfRef`、`alphaMode`/`alphaCutoff`/`doubleSided`、`emissiveStrength`、`ior` 与 `transmission`，端到端零漂移往返。
- **Khronos glTF 2.0 一致性与 WebGPU 生产稳定性（继承自 `v2.3.0`）**：
  - 负缩放行列式奇偶性、`accessor.sparse`、MikkTSpace 切线与镜像手性、Morph Targets、`KHR_texture_transform`、70 组恶意畸形 GLB 零 Panic 防护、法线偏移紧凑阴影视锥、透明物体从后到前排序、严格 sRGB/Linear 纹理策略、`0×0` 窗口防护与 `device.lost` 恢复。
- **自动化 GitHub Actions CI（`.github/workflows/ci.yml`）**：
  - 自动校验 `cargo test --workspace`、`cargo clippy --workspace --all-targets -- -D warnings`、`bary.wasm` gzip 体积红线（`< 90 KB`，实测 `78.00 KB`）、`npm test -w bary`（`40/40`）、`bary-mcp` 协议冒烟与 `npm run demo:30s`。

---

## 与 Three.js `0.188.0` 实测对比

以下性能数据均在真实 Chrome（Apple Metal 3 硬件 WebGPU，1440×900，4× MSAA，**20/20 WebGPU 校验通过，0 控制台报错，0 WebGPU 验证错误**）实测获得，可通过 `npm run test:e2e` 在本地复现。

### 一行迁移：`10,000` 个标准 `new THREE.Mesh()` 场景提速 **11.2×**

```diff
- import * as THREE from 'three';
+ import * as THREE from 'bary/three';
```

| 10,000 个标准 `new THREE.Mesh()` 循环 | 平均帧率 | CPU 耗时 | Draw Calls | 优势 |
| :--- | ---: | ---: | ---: | :--- |
| `import * as THREE from 'three'` (WebGL2) | 36.4 FPS | 27.36 ms | 16,950 | 基线 |
| **`import * as THREE from 'bary/three'`** | **60.0 FPS** | **2.45 ms** | **4** | **CPU 快 11.2× · Draw 少 4,238× · 帧率 +65%** |

### 同管线 `LittlestTokyo.glb` 动画与蒙皮扩展（`1×` 至 `36×`）

| 动画城市规模 | 节点 / 骨骼关节 | Three.js `0.188` FPS / CPU | **Bary FPS / CPU** | CPU 提速 | Draw Calls（`Three → Bary`） |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **1×** 官方示例 | 214 / 32 | 60.0 FPS / 0.86 ms | **60.0 FPS / 0.30 ms** | **2.9×** | `78 → 71` |
| **9×** 街区 | 1,926 / 288 | 60.0 FPS / 3.48 ms | **60.0 FPS / 0.49 ms** | **7.1×** | `696 → 71`（少 **9.8×**） |
| **16×** 城区 | 3,424 / 512 | 58.5 FPS / 5.98 ms | **54.7 FPS / 0.96 ms** | **6.2×** | `1,236 → 71`（少 **17.4×**） |
| **36×** 超级都市 | 7,704 / 1,152 | 38.5 FPS / 25.66 ms | **39.5 FPS / 1.51 ms** | **17.0×** | `2,780 → 71`（少 **39.2×**） |

### 10 万动态 PBR 实体群（Direct-SDR 对等路径，2048px 阴影）

| 实体数 | 引擎 | 平均 FPS | CPU Step | 相对耗时 | Draw Calls | JS 堆内存 |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **100,000** | **Bary (Rust + WebGPU)** | **48.2** | **2.84 ms** | **1.0×** | **4** | **16.1 MB** |
| 100,000 | Three.js 0.188 (WebGPU Instanced) | 47.4 | 9.15 ms | 慢 **3.2×** | 4 | 21.0 MB |
| 100,000 | Three.js 0.188 (WebGL2 Instanced) | 43.6 | 22.67 ms | 慢 **8.0×** | 3 | 28.1 MB |

---

## 本地开发与验证命令

```bash
npm install
npm run build       # 编译 bary.wasm（196.37 KB raw / 78.00 KB gz）+ bary + 展示页
npm run test        # 运行 35 项 Rust 单元测试 + 40 项 Vitest 引擎测试（5 个测试文件）
npm run demo:30s    # 运行 5 阶段 30 秒 Killer Demo 并生成零 CDN 单文件 HTML
npm run dev         # 启动 6 大实时 WebGPU 交互展示（Tokyo 36x / 50万粒子+物理 / 一行迁移 / 画廊 / 10万集群 / 自检）
```

## 开源协议

本项目核心代码采用 [MIT](./LICENSE) 协议开源。
