import { useState } from 'react';
import {
  FolderClock,
  Layers,
  LayoutGrid,
  ListChecks,
  Plus,
  Power,
  Cpu,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';
import type { ActivePage } from '../../types/workflow';

export function SidebarNav() {
  const activePage = useAppStore((s) => s.activePage);
  const setActivePage = useAppStore((s) => s.setActivePage);
  const projectName = useAppStore((s) => s.projectName);
  const createNewProject = useAppStore((s) => s.createNewProject);
  const poolConfig = useAppStore((s) => s.poolConfig);
  const tasks = useAppStore((s) => s.tasks);
  const nodes = useAppStore((s) => s.nodes);
  const pushToast = useAppStore((s) => s.pushToast);

  const [showShutdown, setShowShutdown] = useState(false);
  const [shutdownDone, setShutdownDone] = useState(false);
  const [shuttingDown, setShuttingDown] = useState(false);

  const liveActiveCount =
    nodes.filter((n) => ['running', 'queued', 'waiting_approval'].includes(n.data.status)).length ||
    tasks.filter((t) => ['running', 'queued', 'waiting_approval'].includes(t.status)).length;

  const healthyAccountCount =
    poolConfig?.mode === 'mock'
      ? poolConfig.mock_account_count
      : (poolConfig?.accounts || []).filter((a) => a.enabled && a.ok !== false).length;

  const navItems: { id: ActivePage; label: string; icon: React.ReactNode; badge?: number; subBadge?: string }[] = [
    { id: 'apps', label: '我的应用', icon: <LayoutGrid className="h-4 w-4" /> },
    { id: 'projects', label: '最近项目', icon: <FolderClock className="h-4 w-4" /> },
    {
      id: 'pool',
      label: '能力池',
      icon: <Cpu className="h-4 w-4" />,
      subBadge: healthyAccountCount > 0 ? `${healthyAccountCount}号` : undefined,
    },
    { id: 'assets', label: '素材库', icon: <Layers className="h-4 w-4" /> },
    {
      id: 'tasks',
      label: '任务与日志',
      icon: <ListChecks className="h-4 w-4" />,
      badge: liveActiveCount > 0 ? liveActiveCount : undefined,
    },
  ];

  const handleShutdown = async (stopMuse2api: boolean) => {
    setShuttingDown(true);
    try {
      await api.shutdownSystem(stopMuse2api);
      setShutdownDone(true);
    } catch (err: any) {
      pushToast(`关闭服务失败：${err?.message}`, 'error');
      setShuttingDown(false);
    }
  };

  return (
    <>
      <aside className="flex h-full w-[160px] shrink-0 flex-col justify-between border-r border-slate-200/80 bg-white px-3 py-4 select-none">
        <div>
          <div className="mb-3.5 px-2 text-[13px] font-semibold tracking-wide text-slate-400">
            创作工作台
          </div>
          <nav className="space-y-1">
            {navItems.map((item) => {
              const isActive = activePage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActivePage(item.id)}
                  className={`flex w-full items-center justify-between rounded-xl px-2.5 py-2.5 text-[14px] font-medium transition ${
                    isActive
                      ? 'bg-slate-100 text-slate-900'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span className="flex items-center gap-2 truncate">
                    <span className={isActive ? 'text-blue-600' : 'text-slate-400'}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-500 px-1.5 text-[11px] font-semibold text-white">
                      {item.badge}
                    </span>
                  )}
                  {item.badge === undefined && item.subBadge && (
                    <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-600">
                      {item.subBadge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom pinned active canvas card + new + shutdown */}
        <div className="space-y-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => setActivePage('canvas')}
            className={`w-full rounded-xl border px-3 py-2.5 text-left text-[13px] font-medium leading-snug transition ${
              activePage === 'canvas'
                ? 'border-[#C9DFFE] bg-[#ECF4FF] text-[#1D4ED8]'
                : 'border-slate-200/80 bg-slate-50 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <div className="line-clamp-2">画布：{projectName}</div>
          </button>

          <button
            type="button"
            onClick={() => createNewProject('street_dance')}
            className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-medium text-slate-500 transition hover:bg-slate-50 hover:text-slate-800"
          >
            <Plus className="h-4 w-4" /> 新建短片画布
          </button>

          <button
            type="button"
            onClick={() => {
              setShutdownDone(false);
              setShuttingDown(false);
              setShowShutdown(true);
            }}
            className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-medium text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
          >
            <Power className="h-4 w-4" /> 关闭服务
          </button>

          <button
            type="button"
            onClick={() => setActivePage('tasks')}
            title="查看软件版本与后台系统日志"
            className="flex w-full items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <span>v{poolConfig?.app_version || '1.5.0'}</span>
            <span className="font-mono text-[10.5px] text-slate-400">
              {poolConfig?.app_commit || 'studio'}
            </span>
          </button>
        </div>
      </aside>

      {/* In-app Shutdown Confirmation Modal */}
      {showShutdown && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                  <Power className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-[16px] font-bold text-slate-900">
                    {shutdownDone ? '后台服务已安全关闭' : '关闭本地服务'}
                  </h3>
                  <p className="text-[13px] text-slate-500">
                    {shutdownDone
                      ? '可以放心关闭此浏览器标签页；下次双击 start-studio.bat 即可重启。'
                      : '仅关闭浏览器标签页时后台仍会继续保活；如需释放内存请选择下方方式：'}
                  </p>
                </div>
              </div>
              {!shutdownDone && (
                <button
                  type="button"
                  onClick={() => setShowShutdown(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {shutdownDone ? (
              <div className="mt-5 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-[13.5px] leading-relaxed text-emerald-800">
                已完成停服并清理关联的无头浏览器进程（不会影响你的常规 Chrome/Edge 窗口）。你现在可以直接关闭当前页面。
              </div>
            ) : (
              <div className="mt-5 space-y-2.5">
                <button
                  type="button"
                  disabled={shuttingDown}
                  onClick={() => handleShutdown(true)}
                  className="w-full rounded-xl bg-rose-600 px-4 py-2.5 text-[13.5px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {shuttingDown ? '正在停止服务...' : '彻底关闭全部（画布 + muse2api + 无头浏览器）'}
                </button>
                <button
                  type="button"
                  disabled={shuttingDown}
                  onClick={() => handleShutdown(false)}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-[13.5px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  仅关闭画布（保留 muse2api 后台 15 分钟自动保活）
                </button>
                <button
                  type="button"
                  disabled={shuttingDown}
                  onClick={() => setShowShutdown(false)}
                  className="w-full rounded-xl px-4 py-2 text-[13px] font-medium text-slate-400 hover:text-slate-600"
                >
                  取消
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
