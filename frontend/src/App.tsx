import { useEffect } from 'react';
import { CanvasEditor } from './components/canvas/CanvasEditor';
import { NodeInspector } from './components/inspector/NodeInspector';
import { PickConfirmModal } from './components/inspector/PickConfirmModal';
import { NodeLibraryPanel } from './components/layout/NodeLibraryPanel';
import { SidebarNav } from './components/layout/SidebarNav';
import { TopBar } from './components/layout/TopBar';
import { AssetsPage } from './components/pages/AssetsPage';
import { PoolPage } from './components/pages/PoolPage';
import { ProjectsPage } from './components/pages/ProjectsPage';
import { TasksPage } from './components/pages/TasksPage';
import { useAppStore } from './stores/appStore';

export default function App() {
  const bootstrap = useAppStore((s) => s.bootstrap);
  const activePage = useAppStore((s) => s.activePage);
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#F6F8FC] text-slate-800">
      <SidebarNav />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {activePage === 'canvas' && <TopBar />}

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {activePage === 'canvas' && (
            <>
              <NodeLibraryPanel />
              <CanvasEditor />
              <NodeInspector />
            </>
          )}
          {activePage === 'apps' && <ProjectsPage mode="apps" />}
          {activePage === 'projects' && <ProjectsPage mode="projects" />}
          {activePage === 'pool' && <PoolPage />}
          {activePage === 'assets' && <AssetsPage />}
          {activePage === 'tasks' && <TasksPage />}
        </div>
      </div>

      <PickConfirmModal />

      {/* Toast stack */}
      <div className="pointer-events-none fixed right-4 top-14 z-50 flex flex-col gap-2">
        {toasts.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => dismissToast(t.id)}
            className={`pointer-events-auto max-w-md rounded-xl border px-4 py-2.5 text-left text-[13.5px] font-medium shadow-lg backdrop-blur-md transition ${
              t.type === 'success'
                ? 'border-emerald-200 bg-emerald-50/95 text-emerald-800'
                : t.type === 'error'
                  ? 'border-rose-200 bg-rose-50/95 text-rose-800'
                  : 'border-slate-200 bg-white/95 text-slate-700'
            }`}
          >
            {t.message}
          </button>
        ))}
      </div>
    </div>
  );
}
