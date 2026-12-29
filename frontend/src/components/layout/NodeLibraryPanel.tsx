import { ChevronsLeft, ChevronsRight } from 'lucide-react';
import { NODE_CATALOG } from '../../templates/workflows';
import { useAppStore } from '../../stores/appStore';
import type { NodeKind } from '../../types/workflow';

export function NodeLibraryPanel() {
  const open = useAppStore((s) => s.nodeLibraryOpen);
  const toggle = useAppStore((s) => s.toggleNodeLibrary);
  const addNode = useAppStore((s) => s.addNode);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);

  const onDragStart = (event: React.DragEvent, kind: NodeKind) => {
    event.dataTransfer.setData('application/muse-node-kind', kind);
    event.dataTransfer.effectAllowed = 'move';
  };

  if (!open) {
    return (
      <div className="flex h-full w-11 shrink-0 flex-col items-center border-r border-slate-200/80 bg-[#FAFBFD] py-3.5">
        <button
          type="button"
          onClick={toggle}
          title="展开节点库"
          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
        >
          <ChevronsRight className="h-4 w-4" />
        </button>
      </div>
    );
  }

  return (
    <aside className="flex h-full w-[244px] shrink-0 flex-col border-r border-slate-200/80 bg-[#FAFBFD] select-none">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5">
        <span className="text-[14px] font-bold text-slate-700">节点库</span>
        <button
          type="button"
          onClick={toggle}
          title="折叠节点库"
          className="rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
        >
          <ChevronsLeft className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
        {NODE_CATALOG.map((item) => (
          <div
            key={item.kind}
            draggable
            onDragStart={(e) => onDragStart(e, item.kind)}
            onClick={() => addNode(item.kind, undefined, selectedNodeId)}
            className="group cursor-grab rounded-xl border border-slate-200/75 bg-white px-3.5 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition hover:border-blue-300 hover:shadow-sm active:cursor-grabbing"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[14px] font-semibold text-slate-800 group-hover:text-blue-700">
                {item.name}
              </span>
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11.5px] font-medium text-slate-500 group-hover:bg-blue-50 group-hover:text-blue-600">
                {item.shortTag}
              </span>
            </div>
            <p className="text-[12.5px] leading-[1.5] text-slate-500">{item.description}</p>
          </div>
        ))}
      </div>
    </aside>
  );
}
