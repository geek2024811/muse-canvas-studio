import { useCallback, useEffect, useState } from 'react';
import { Copy, Crosshair, ListChecks, RefreshCw, Terminal, Trash2 } from 'lucide-react';
import { api } from '../../services/api';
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

interface LogEntry {
  ts: string;
  iso: string;
  level: string;
  logger: string;
  message: string;
}

export function TasksPage() {
  const tasks = useAppStore((s) => s.tasks);
  const poolConfig = useAppStore((s) => s.poolConfig);
  const refreshTasks = useAppStore((s) => s.refreshTasks);
  const locateNode = useAppStore((s) => s.locateNode);
  const loadProject = useAppStore((s) => s.loadProject);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const pushToast = useAppStore((s) => s.pushToast);

  const [tab, setTab] = useState<'tasks' | 'logs'>('tasks');
  const [logLevel, setLogLevel] = useState<'ALL' | 'INFO' | 'WARNING' | 'ERROR'>('ALL');
  const [includeNoisy, setIncludeNoisy] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logFile, setLogFile] = useState('');
  const [appVersion, setAppVersion] = useState(poolConfig?.app_version || '1.5.0');
  const [appCommit, setAppCommit] = useState(poolConfig?.app_commit || '');
  const [loadingLogs, setLoadingLogs] = useState(false);

  const fetchLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      const res = await api.getSystemLogs(250, logLevel, includeNoisy);
      setLogs(res.logs || []);
      setLogFile(res.log_file || '');
      if (res.version) setAppVersion(res.version);
      if (res.commit) setAppCommit(res.commit);
    } catch {
      // ignore transient network error
    } finally {
      setLoadingLogs(false);
    }
  }, [logLevel, includeNoisy]);

  useEffect(() => {
    if (tab !== 'logs') return;
    fetchLogs();
    if (!autoRefresh) return;
    const timer = setInterval(fetchLogs, 3000);
    return () => clearInterval(timer);
  }, [tab, autoRefresh, fetchLogs]);

  const handleCopyLogs = async () => {
    const text = logs
      .map((l) => `${l.iso} [${l.level}] ${l.logger}: ${l.message}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      pushToast(`已复制 ${logs.length} 条系统日志到剪贴板`, 'success');
    } catch {
      pushToast('复制失败，请手动选中日志文本复制', 'error');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#F6F8FC] p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-bold text-slate-900">任务中心与系统日志</h1>
              <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 font-mono text-[12px] font-semibold text-blue-700">
                v{appVersion}
                {appCommit ? ` · ${appCommit}` : ''}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500">
              实时追踪各画布节点的账号调度、排队原因，并可随时查看后台实时运行日志排查问题
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-[13px]">
              <button
                type="button"
                onClick={() => setTab('tasks')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-semibold transition ${
                  tab === 'tasks' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <ListChecks className="h-4 w-4" /> 任务调度 ({tasks.length})
              </button>
              <button
                type="button"
                onClick={() => setTab('logs')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-semibold transition ${
                  tab === 'logs' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Terminal className="h-4 w-4" /> 系统日志
              </button>
            </div>
            <button
              type="button"
              onClick={() => (tab === 'tasks' ? refreshTasks() : fetchLogs())}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-4 w-4 ${loadingLogs ? 'animate-spin' : ''}`} /> 刷新
            </button>
          </div>
        </div>

        {tab === 'tasks' ? (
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
                    const badge = STATUS_LABELS[t.status] || {
                      text: t.status,
                      cls: 'bg-slate-100 text-slate-600',
                    };
                    const spec = NODE_CATALOG_MAP[t.node_kind];
                    return (
                      <tr key={t.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3.5">
                          <div className="flex items-center gap-2">
                            {spec && (
                              <span
                                className={`rounded px-2 py-0.5 text-[11.5px] font-semibold ${spec.tagClass}`}
                              >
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
                          <span
                            className={`rounded-full px-3 py-0.5 text-[12px] font-semibold ${badge.cls}`}
                          >
                            {badge.text} {t.status === 'running' ? `${t.progress}%` : ''}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-slate-600">
                          {t.account_label || t.account_id || '自动池轮转'}
                        </td>
                        <td className="max-w-xs px-4 py-3.5 text-[13px] text-slate-600">
                          <div
                            className="truncate"
                            title={(t.error || t.queue_reason || t.status_message || '').slice(0, 240)}
                          >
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
        ) : (
          <div className="space-y-3">
            {/* System Log Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <span className="font-semibold text-slate-600">日志级别：</span>
                {(['ALL', 'INFO', 'WARNING', 'ERROR'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setLogLevel(lvl)}
                    className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                      logLevel === lvl
                        ? lvl === 'ERROR'
                          ? 'bg-rose-600 text-white'
                          : lvl === 'WARNING'
                            ? 'bg-amber-500 text-white'
                            : 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {lvl === 'ALL' ? '全部' : lvl}
                  </button>
                ))}
                <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-slate-600">
                  <input
                    type="checkbox"
                    checked={autoRefresh}
                    onChange={(e) => setAutoRefresh(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                  />
                  <span>每 3 秒自动刷新</span>
                </label>
                <label className="ml-2 flex cursor-pointer items-center gap-1.5 text-slate-500">
                  <input
                    type="checkbox"
                    checked={includeNoisy}
                    onChange={(e) => setIncludeNoisy(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                  />
                  <span>显示静态/轮询访问日志</span>
                </label>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopyLogs}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Copy className="h-3.5 w-3.5" /> 复制日志
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await api.clearSystemLogs();
                    setLogs([]);
                    pushToast('已清空当前页面日志缓存（磁盘文件仍保留）', 'info');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-3.5 w-3.5" /> 清屏
                </button>
              </div>
            </div>

            {logFile && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/70 bg-white px-4 py-2 text-[12px] text-slate-500">
                <span>
                  本地持久化日志文件：<code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">{logFile}</code>
                </span>
                <span>
                  muse2api：{poolConfig?.muse2api_connected ? '已连通' : '未连通'} · FFmpeg：
                  {poolConfig?.ffmpeg_available ? '可用' : '缺失'}
                </span>
              </div>
            )}

            {/* Terminal Log Console */}
            <div className="h-[520px] overflow-y-auto rounded-2xl border border-slate-800 bg-[#0F172A] p-4 font-mono text-[12.5px] leading-relaxed text-slate-200 shadow-inner">
              {logs.length === 0 ? (
                <div className="py-12 text-center text-slate-500">
                  暂无匹配日志（运行画布、测试模型或调用接口后，后台日志会实时出现在这里）
                </div>
              ) : (
                <div className="space-y-1">
                  {logs.map((item, idx) => {
                    const lvlColor =
                      item.level === 'ERROR'
                        ? 'text-rose-400'
                        : item.level === 'WARNING'
                          ? 'text-amber-400'
                          : 'text-emerald-400';
                    return (
                      <div key={`${item.iso}_${idx}`} className="break-all">
                        <span className="text-slate-500">{item.ts}</span>{' '}
                        <span className={`font-semibold ${lvlColor}`}>[{item.level}]</span>{' '}
                        <span className="text-sky-400/90">{item.logger}:</span>{' '}
                        <span className="text-slate-100">{item.message}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
