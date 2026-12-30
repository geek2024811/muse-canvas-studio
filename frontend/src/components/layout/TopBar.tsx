import { useState } from 'react';
import {
  LayoutTemplate,
  Minus,
  Play,
  Plus,
  Redo2,
  Undo2,
  Zap,
  Users,
} from 'lucide-react';
import { useAppStore } from '../../stores/appStore';

export function TopBar() {
  const projectName = useAppStore((s) => s.projectName);
  const projectVersion = useAppStore((s) => s.projectVersion);
  const saveState = useAppStore((s) => s.saveState);
  const renameCurrentProject = useAppStore((s) => s.renameCurrentProject);
  const pastLen = useAppStore((s) => s.past.length);
  const futureLen = useAppStore((s) => s.future.length);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const applyAutoLayout = useAppStore((s) => s.applyAutoLayout);
  const zoomPercent = useAppStore((s) => s.zoomPercent);
  const setZoomPercent = useAppStore((s) => s.setZoomPercent);
  const activeRun = useAppStore((s) => s.activeRun);
  const startWorkflowRun = useAppStore((s) => s.startWorkflowRun);
  const poolConfig = useAppStore((s) => s.poolConfig);
  const switchRunMode = useAppStore((s) => s.switchRunMode);
  const setActivePage = useAppStore((s) => s.setActivePage);

  const [editingTitle, setEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(projectName);

  const isRunning = activeRun?.status === 'running' || activeRun?.status === 'paused';
  const mode = poolConfig?.mode || 'mock';
  const mockCount = poolConfig?.mock_account_count || 1;
  const realCount = (poolConfig?.accounts || []).filter((a) => a.enabled && a.ok !== false).length;

  const commitTitle = () => {
    setEditingTitle(false);
    if (draftTitle.trim() && draftTitle.trim() !== projectName) {
      renameCurrentProject(draftTitle);
    }
  };

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200/80 bg-white px-5 select-none">
      {/* Left: Title + Version badge + Quick Multi-Account Mode Switcher */}
      <div className="flex min-w-0 items-center gap-3">
        {editingTitle ? (
          <input
            autoFocus
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTitle();
              if (e.key === 'Escape') setEditingTitle(false);
            }}
            className="w-64 rounded-lg border border-blue-400 bg-blue-50/30 px-2.5 py-1 text-[15px] font-bold text-slate-800 outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setDraftTitle(projectName);
              setEditingTitle(true);
            }}
            title="点击重命名工作流"
            className="max-w-[260px] truncate text-[15px] font-bold text-slate-800 hover:text-blue-600"
          >
            {projectName}
          </button>
        )}

        <span
          className={`shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12.5px] font-medium ${
            saveState === 'saved'
              ? 'border-emerald-200/80 bg-emerald-50 text-emerald-600'
              : saveState === 'saving'
                ? 'border-blue-200 bg-blue-50 text-blue-600'
                : 'border-amber-200 bg-amber-50 text-amber-600'
          }`}
        >
          {saveState === 'saving'
            ? '保存中...'
            : saveState === 'unsaved'
              ? `未保存 v${projectVersion}`
              : `已保存 v${projectVersion}`}
        </span>

        {/* Mode & Multi-Account quick toggle (always visible so users never mistake mock for real) */}
        <div className="ml-1 flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-slate-200/80 bg-slate-50 p-0.5">
          <button
            type="button"
            onClick={() => switchRunMode('mock', 1)}
            className={`whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-medium transition ${
              mode === 'mock' && mockCount === 1
                ? 'bg-amber-100 text-amber-800 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
            title="0配额演练：模拟单号排队效果（不出真实 AI 成片）"
          >
            演练·1号
          </button>
          <button
            type="button"
            onClick={() => switchRunMode('mock', 3)}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-medium transition ${
              mode === 'mock' && mockCount >= 3
                ? 'bg-amber-100 text-amber-800 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
            title="0配额演练：模拟 3 账号并行（不出真实 AI 成片）"
          >
            <Zap className="h-3 w-3 shrink-0" /> 演练·3号
          </button>
          <button
            type="button"
            onClick={() => {
              if (!poolConfig?.muse2api_connected) {
                setActivePage('pool');
              } else {
                switchRunMode('muse2api');
              }
            }}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-semibold transition ${
              mode === 'muse2api'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            title="切换为真实 muse2api 多账号池（真实出片）"
          >
            <Users className="h-3.5 w-3.5 shrink-0" />
            {poolConfig?.muse2api_connected ? `真实 Muse (${realCount}号)` : '接入真实 Muse'}
          </button>
        </div>
      </div>

      {/* Right: Resume unfinished + Undo/Redo + Layout + Zoom */}
      <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        <button
          type="button"
          disabled={isRunning}
          onClick={() => startWorkflowRun(null, true)}
          title="智能补跑：跳过已完成且文件完好的节点，只补跑失败/未跑镜头并直接复用已成功镜头拼接导出"
          className="mr-1 inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-blue-600 px-3.5 py-1.5 text-[13.5px] font-semibold text-white shadow-xs transition hover:bg-blue-700 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5 shrink-0 fill-current" /> 补跑未完成
        </button>

        <button
          type="button"
          disabled={pastLen === 0}
          onClick={undo}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-1.5 text-[13px] font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-40"
        >
          <Undo2 className="h-3.5 w-3.5 shrink-0" /> 撤销
        </button>
        <button
          type="button"
          disabled={futureLen === 0}
          onClick={redo}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-1.5 text-[13px] font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-40"
        >
          <Redo2 className="h-3.5 w-3.5 shrink-0" /> 重做
        </button>
        <button
          type="button"
          onClick={applyAutoLayout}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200/80 bg-slate-50 px-3 py-1.5 text-[13px] font-medium text-slate-600 transition hover:bg-slate-100"
        >
          <LayoutTemplate className="h-3.5 w-3.5 shrink-0" /> 整理排版
        </button>

        <div className="ml-1 flex items-center rounded-lg border border-slate-200/80 bg-slate-50 text-[13px] font-medium text-slate-600">
          <button
            type="button"
            onClick={() => setZoomPercent(Math.max(40, zoomPercent - 10))}
            className="px-2 py-1.5 hover:text-slate-900"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="w-11 text-center tabular-nums">{zoomPercent}%</span>
          <button
            type="button"
            onClick={() => setZoomPercent(Math.min(160, zoomPercent + 10))}
            className="px-2 py-1.5 hover:text-slate-900"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
}
