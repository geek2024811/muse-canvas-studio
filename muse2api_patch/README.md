# muse2api 轻量增强补丁（可选）

> **说明**：`MuseCanvas Studio` 默认**无需改动 `muse2api` 任何一行代码**即可直接连接使用（兼容 `czg86389-hub/muse2api` v1.6.20+）。
> 如果希望解锁与参考截图一致的进阶实时体验，可对本地 `muse2api` 仓库应用此轻量补丁：

## 补丁解锁的 4 项进阶能力
1. **节点级指定账号**：`ImageRequest` / `VideoRequest` / `ChatRequest` 增加可选字段 `account_id`（留空则走默认多账号自动轮转）。
2. **精确排队原因与账号名回传**：任务查询返回 `account_label` 与 `queue_reason`（区分 `waiting_account` / `waiting_slot`）。
3. **实时 Muse 回复气泡回传**：捕获 Muse 网页生成阶段的过渡回复文本并写入任务 `status_message` 字段。
4. **真正取消运行中的任务**：新增 `POST /v1/tasks/{task_id}/cancel`，通过内部 `stop_event` 立即中止对应 CDP 生成并释放账号锁。

## 使用方法

```powershell
# 在 muse-canvas 根目录执行（指向你本地的 muse2api 目录）
python muse2api_patch/apply_canvas_enhancements.py "D:\path\to\muse2api"
```

脚本会自动备份原始 `app.py` 为 `app.py.bak`，并幂等地注入扩展字段与取消端点。如需还原，只需把 `app.py.bak` 覆盖回 `app.py`。
