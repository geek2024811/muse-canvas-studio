# MuseCanvas Studio · 多账号 Muse 创作画布

基于 **React + `@xyflow/react` + Tailwind CSS + Python FastAPI + SQLite + FFmpeg** 构建的网页版 AI 短片创作画布，深度整合 [`czg86389-hub/muse2api`](https://github.com/czg86389-hub/muse2api) 多账号池。

## 核心能力
- **9 类可视化创作节点**：文本输入、参考图/素材、AI 写作、AI 出图（多候选图并行扇出）、选图确认（人工锁定闸门）、AI 视频、Muse 空间（静态沙箱预览）、导出成品（FFmpeg 音画对齐自动拼接 + 原件 ZIP）、分组框。
- **多账号并行提速**：
  - 单账号时，多路视频分镜自动串行排队并展示「等待空闲账号（同账号有前序任务正在生成中）」。
  - 接入 N 个健康 Muse 账号后，多路候选图与多段 10s 分镜自动并行生成；单号触发 24h/7d 冷却时由 `muse2api` 自动无感换号。
- **0 配额演练模式（Mock）**：内置一键切换「演练·1号排队」「演练·3号并行」「真实 Muse 多账号」，无需消耗真实额度即可测试完整画布流转与 FFmpeg 拼接导出。
- **完整工作台**：我的应用（内置 30s 竖屏街舞与 16s 商品广告模板）、最近项目（自动版本保存 v1..vN）、能力池（多账号管理/导入/保活/查额度/外部 OpenAI 模型）、素材库、任务中心。

## 快速启动与关闭（Windows）

项目根目录已内置一键控制脚本（会自动联动管理本机的 `muse2api` 18610 端口 与 `MuseCanvas Studio` 18700 端口）：

- **一键启用**：双击 **`start-studio.bat`**（自动在后台无黑窗启动 `muse2api` + 画布服务，并自动打开 `http://127.0.0.1:18700`）
- **生成桌面图标**：双击 **`create-desktop-shortcut.bat`**（自动在桌面生成带自定义图标的 **`MuseCanvas Studio`** 快捷方式，双击无黑窗直接打开工作台）
- **一键关闭**：在网页左下角点 **「关闭服务」**，或双击 **`stop-studio.bat`**（彻底停止画布服务、`muse2api` 及无头浏览器，不会误关你自己的 Chrome/Edge 窗口）
- **查看状态**：双击 **`status-studio.bat`**

也可在 PowerShell 中命令行控制：
```powershell
.\scripts\ctl.ps1 -Action start
.\scripts\ctl.ps1 -Action status
.\scripts\ctl.ps1 -Action restart
.\scripts\ctl.ps1 -Action stop
```

## 接入真实 `muse2api` 多账号
1. 启动 [`czg86389-hub/muse2api`](https://github.com/czg86389-hub/muse2api)（默认端口 `18610`）。
2. 在 MuseCanvas 左侧进入 **「能力池」**，填入 `muse2api` 地址与 `MUSE2API_KEY`，点击 **测试连接 → 保存配置** 并切换为 **真实 muse2api 多账号模式**。
3. 可直接在能力池导入/测试/保活多账号，或使用 `muse2api` 自带的 Chrome 扩展一键导号。
4. （可选）如需实时透传 Muse 网页状态气泡与任务硬取消，可参考 [`muse2api_patch/README.md`](muse2api_patch/README.md)。
