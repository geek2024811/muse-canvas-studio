import { memo } from 'react';
import { NodeResizer, type Node, type NodeProps } from '@xyflow/react';
import type { WorkflowNodeData } from '../../types/workflow';

type GroupNodeProps = NodeProps<Node<WorkflowNodeData>>;

export const GroupNode = memo(function GroupNode({ data, selected }: GroupNodeProps) {
  return (
    <div
      className={`h-full w-full rounded-2xl border-2 border-dashed p-3.5 transition-colors ${
        selected ? 'border-blue-400 bg-blue-50/35' : 'border-slate-300/80 bg-slate-100/35'
      }`}
    >
      <NodeResizer
        isVisible={selected}
        minWidth={280}
        minHeight={200}
        lineClassName="!border-blue-400"
        handleClassName="!h-2.5 !w-2.5 !rounded-full !border-2 !border-blue-500 !bg-white"
      />
      <div className="inline-flex items-center gap-2 rounded-lg bg-white/95 px-3 py-1.5 text-[13px] font-semibold text-slate-700 shadow-xs">
        <span className="rounded bg-slate-400 px-2 py-0.5 text-[11px] text-white">分组</span>
        <span>{data.title || '画布章节分组'}</span>
        <span className="text-[12px] font-normal text-slate-400">（不消耗执行配额）</span>
      </div>
    </div>
  );
});
