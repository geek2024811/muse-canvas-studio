import { Crosshair, RefreshCw } from 'lucide-react';
import { NODE_CATALOG_MAP } from '../../templates/workflows';
import { useAppStore } from '../../stores/appStore';

const STATUS_LABELS: Record<string, { text: string; cls: string }> = {
  completed: { text: '已完成', cls: 'bg-emerald-50 text-emerald-700' },
  running: { text: '生成中', cls: 'bg-blue-50 text-blue-700' },
  queued: { text: '排队中', cls: 'bg-blue-50 text-blue-600' },
  waiting_approval: { text: '待选图', cls: 'bg-pink-50 text-pink-700' },
  waiting_upstream: { text: '等待上游', cls: 'bg-slate-100 text-slate-500' },
  failed: { text: '失败', cls: 'bg-rose-50 text-rose-600' },
  cancelled: { text: '已停止', cls: 'bg-slate-100 text-slate-500' },
};

export function TasksPage() {
  const tasks = useAppStore((s) => s.tasks);
  const refreshTasks = useAppStore((s) => s.refreshTasks);
  const locateNode = useAppStore((s) => s.locateNode);
  const loadProject = useAppStore((s) => s.loadProject);
  const currentProjectId = useAppStore((s) => s.currentProjectId);

  return (
    <div className="flex-1 overflow-y-auto bg-[#F6F8FC] p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">任务中心</h1>
            <p className="mt-1 text-sm text-slate-500">
              实时追踪各画布节点的账号调度、排队原因、Muse 回复气泡与执行状态
            </p>
          </div>
          <button
            type="button"
            onClick={() => refreshTasks()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" /> 刷新列表
          </button>
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
          {tasks.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-400">
              暂无执行记录，回到画布点击「运行全画布」即可在此查看实时任务调度明细
            </div>
          ) : (
            <table className="w-full text-left text-[13.5px]">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[13px] text-slate-500">
                  <th className="px-4 py-3.5 font-medium">节点</th>
                  <th className="px-4 py-3.5 font-medium">状态</th>
                  <th className="px-4 py-3.5 font-medium">分配账号</th>
                  <th className="px-4 py-3.5 font-medium">实时状态 / 排队原因</th>
                  <th className="px-4 py-3.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tasks.map((t) => {
                  const badge = STATUS_LABELS[t.status] || { text: t.status, cls: 'bg-slate-100 text-slate-600' };
                  const spec = NODE_CATALOG_MAP[t.node_kind];
                  return (
                    <tr key={t.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          {spec && (
                            <span className={`rounded px-2 py-0.5 text-[11.5px] font-semibold ${spec.tagClass}`}>
                              {spec.shortTag}
                            </span>
                          )}
                          <span className="font-semibold text-slate-800">{t.node_title}</span>
                        </div>
                        {t.project_name && (
                          <div className="mt-1 text-[12px] text-slate-400">{t.project_name}</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <span className={`rounded-full px-3 py-0.5 text-[12px] font-semibold ${badge.cls}`}>
                          {badge.text} {t.status === 'running' ? `${t.progress}%` : ''}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-slate-600">
                        {t.account_label || t.account_id || '自动池轮转'}
                      </td>
                      <td className="max-w-xs px-4 py-3.5 text-[13px] text-slate-600">
                        <div className="truncate" title={(t.error || t.queue_reason || t.status_message || '').slice(0, 240)}>
                          {t.error ? (
                            <span className="text-rose-600">{t.error.slice(0, 180)}</span>
                          ) : (
                            (t.queue_reason || t.status_message || '—').slice(0, 180)
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={async () => {
                            if (t.project_id !== currentProjectId) {
                              await loadProject(t.project_id);
                            }
                            locateNode(t.node_id);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Crosshair className="h-3.5 w-3.5" /> 定位节点
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
