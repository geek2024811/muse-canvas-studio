import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import {
  ClipboardPaste,
  Crosshair,
  Film,
  Image as ImageIcon,
  Play,
  Square,
  Upload,
  Sparkles,
} from 'lucide-react';
import { api } from '../../services/api';
import { NODE_CATALOG_MAP } from '../../templates/workflows';
import { useAppStore } from '../../stores/appStore';
import type { NodeKind, WorkflowNodeData } from '../../types/workflow';
import {
  extractClipboardPayload,
  isEditableElement,
  readClipboardImage,
} from '../../utils/clipboard';
import { GroupNode } from './GroupNode';
import { WorkflowNode } from './WorkflowNode';

const nodeTypes = {
  workflowNode: WorkflowNode,
  groupNode: GroupNode,
};

function CanvasInner() {
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, fitView, setViewport, getZoom, zoomTo } = useReactFlow();

  const nodes = useAppStore((s) => s.nodes);
  const edges = useAppStore((s) => s.edges);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const activeRun = useAppStore((s) => s.activeRun);
  const focusRequest = useAppStore((s) => s.focusRequest);
  const fitViewTs = useAppStore((s) => s.fitViewTs);
  const zoomPercent = useAppStore((s) => s.zoomPercent);

  const onNodesChange = useAppStore((s) => s.onNodesChange);
  const onEdgesChange = useAppStore((s) => s.onEdgesChange);
  const onConnect = useAppStore((s) => s.onConnect);
  const selectNode = useAppStore((s) => s.selectNode);
  const addNode = useAppStore((s) => s.addNode);
  const updateNodeData = useAppStore((s) => s.updateNodeData);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const refreshAssets = useAppStore((s) => s.refreshAssets);
  const pushToast = useAppStore((s) => s.pushToast);
  const setZoomPercent = useAppStore((s) => s.setZoomPercent);
  const locateNode = useAppStore((s) => s.locateNode);
  const startWorkflowRun = useAppStore((s) => s.startWorkflowRun);
  const stopWorkflowRun = useAppStore((s) => s.stopWorkflowRun);
  const setPickModalNodeId = useAppStore((s) => s.setPickModalNodeId);
  const [paneMenu, setPaneMenu] = useState<{ x: number; y: number; flowX: number; flowY: number } | null>(null);

  const pasteIntoCanvas = useCallback(
    async (
      payload: { files?: File[]; imageUrl?: string },
      opts?: { targetAssetId?: string | null; flowPos?: { x: number; y: number } },
    ) => {
      const files = payload.files || [];
      const fallbackFlowPos =
        opts?.flowPos ||
        (() => {
          const rect = reactFlowWrapper.current?.getBoundingClientRect();
          if (rect) {
            return screenToFlowPosition({
              x: rect.left + rect.width * 0.42,
              y: rect.top + rect.height * 0.42,
            });
          }
          return { x: 160, y: 180 };
        })();

      if (files.length > 0) {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const useExisting = i === 0 && Boolean(opts?.targetAssetId);
          const nid = useExisting
            ? opts!.targetAssetId!
            : addNode('asset', { x: fallbackFlowPos.x + i * 40, y: fallbackFlowPos.y + i * 40 });
          const existingNode = nodes.find((n) => n.id === nid);
          const catHint = existingNode?.data.assetCategory;
          updateNodeData(nid, {
            ...(!useExisting
              ? { title: file.name.replace(/\.[^.]+$/, '').slice(0, 22) || '粘贴图片素材' }
              : {}),
            status: 'running',
            statusMessage: `正在上传剪贴板素材 ${file.name}...`,
          });
          try {
            const uploaded = await api.uploadAsset(
              file,
              currentProjectId || undefined,
              nid,
              catHint,
            );
            updateNodeData(nid, {
              previewUrl: uploaded.kind === 'image' ? uploaded.url : uploaded.thumbnail_url || undefined,
              outputVideoUrl: uploaded.kind === 'video' ? uploaded.url : undefined,
              audioUrl: uploaded.kind === 'audio' ? uploaded.url : undefined,
              assetId: uploaded.id,
              assetCategory: uploaded.category || catHint,
              detectedAspectRatio: uploaded.aspect_ratio || undefined,
              totalDurationMs: uploaded.duration_ms || undefined,
              status: 'completed',
              statusMessage: `已粘贴素材：${uploaded.filename}${uploaded.aspect_ratio ? ` (${uploaded.aspect_ratio})` : ''}`,
            });
            await refreshAssets();
            pushToast(
              useExisting
                ? `已粘贴替换到当前素材卡「${existingNode?.data.title || '素材'}」`
                : `已从剪贴板粘贴新建素材卡「${file.name}」`,
              'success',
            );
          } catch (err: any) {
            updateNodeData(nid, { status: 'failed', error: err?.message || '上传失败' });
            pushToast(`粘贴上传失败：${err?.message}`, 'error');
          }
        }
        return;
      }

      if (payload.imageUrl) {
        const useExisting = Boolean(opts?.targetAssetId);
        const nid = useExisting ? opts!.targetAssetId! : addNode('asset', fallbackFlowPos);
        updateNodeData(nid, {
          status: 'running',
          statusMessage: '正在拉取剪贴板图片链接...',
        });
        try {
          const imported = await api.importAssetFromUrl(
            payload.imageUrl,
            currentProjectId || undefined,
            nid,
          );
          updateNodeData(nid, {
            previewUrl: imported.kind === 'image' ? imported.url : imported.thumbnail_url || undefined,
            outputVideoUrl: imported.kind === 'video' ? imported.url : undefined,
            assetId: imported.id,
            detectedAspectRatio: imported.aspect_ratio || undefined,
            totalDurationMs: imported.duration_ms || undefined,
            status: 'completed',
            statusMessage: `已粘贴拉取素材：${imported.title || imported.filename}`,
          });
          await refreshAssets();
          pushToast('已从剪贴板图片链接导入素材', 'success');
        } catch (err: any) {
          updateNodeData(nid, { status: 'failed', error: err?.message || '拉取失败' });
          pushToast(`剪贴板链接拉取失败：${err?.message}`, 'error');
        }
      }
    },
    [nodes, screenToFlowPosition, addNode, updateNodeData, currentProjectId, refreshAssets, pushToast],
  );

  // Global Ctrl+V paste on canvas (when not typing inside an input/textarea)
  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      if (isEditableElement(ev.target)) return;
      const payload = extractClipboardPayload(ev);
      if (payload.files.length === 0 && !payload.imageUrl) return;
      ev.preventDefault();
      const selNode = selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) : null;
      const targetAssetId = selNode && selNode.data.kind === 'asset' ? selNode.id : null;
      pasteIntoCanvas(payload, { targetAssetId });
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [selectedNodeId, nodes, pasteIntoCanvas]);

  // Sync external zoom changes from TopBar
  useEffect(() => {
    const currentPct = Math.round(getZoom() * 100);
    if (Math.abs(currentPct - zoomPercent) >= 3) {
      zoomTo(zoomPercent / 100, { duration: 150 });
    }
  }, [zoomPercent, getZoom, zoomTo]);

  // Fit view when locateNode is requested
  useEffect(() => {
    if (!focusRequest) return;
    const target = nodes.find((n) => n.id === focusRequest.nodeId);
    if (target) {
      fitView({ nodes: [{ id: target.id }], padding: 0.9, duration: 400, maxZoom: 1.05 });
    }
  }, [focusRequest, nodes, fitView]);

  // Smooth fitView when auto-layout or split expansion runs
  useEffect(() => {
    if (!fitViewTs) return;
    const timer = setTimeout(() => {
      fitView({ padding: 0.14, duration: 320, maxZoom: 0.96 });
    }, 60);
    return () => clearTimeout(timer);
  }, [fitViewTs, fitView]);

  // Initial gentle fitView on project switch
  const projectId = useAppStore((s) => s.currentProjectId);
  useEffect(() => {
    if (!projectId) return;
    const timer = setTimeout(() => {
      fitView({ padding: 0.16, duration: 280, maxZoom: 0.98 });
    }, 60);
    return () => clearTimeout(timer);
  }, [projectId, fitView]);

  // Semantic edge styling (green completed / blue dashed active / blue waiting / slate idle)
  const styledEdges = useMemo<Edge[]>(() => {
    const nodeMap = new Map(nodes.map((n) => [n.id, n.data]));
    return edges.map((edge) => {
      const src = nodeMap.get(edge.source);
      const tgt = nodeMap.get(edge.target);
      const srcDone = src?.status === 'completed';
      const tgtDone = tgt?.status === 'completed';
      const tgtActive =
        tgt?.status === 'running' ||
        tgt?.status === 'queued' ||
        tgt?.status === 'waiting_approval';
      const srcActive = src?.status === 'running' || src?.status === 'queued';

      if (srcDone && tgtDone) {
        return {
          ...edge,
          type: 'default',
          animated: false,
          style: { stroke: '#22C55E', strokeWidth: 2 },
        };
      }
      if (srcDone && tgtActive) {
        return {
          ...edge,
          type: 'default',
          animated: true,
          style: { stroke: '#3B82F6', strokeWidth: 2, strokeDasharray: '5 5' },
        };
      }
      if (srcActive || tgt?.status === 'waiting_upstream') {
        return {
          ...edge,
          type: 'default',
          animated: false,
          style: { stroke: '#3B82F6', strokeWidth: 1.8 },
        };
      }
      return {
        ...edge,
        type: 'default',
        animated: false,
        style: { stroke: '#94A3B8', strokeWidth: 1.6 },
      };
    });
  }, [nodes, edges]);

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    const isFile = Array.from(event.dataTransfer.types || []).includes('Files');
    event.dataTransfer.dropEffect = isFile ? 'copy' : 'move';
  }, []);

  const onDrop = useCallback(
    async (event: React.DragEvent) => {
      event.preventDefault();
      // Support dropping local files directly onto the canvas to auto-create Asset nodes!
      const files = event.dataTransfer.files;
      if (files && files.length > 0) {
        const basePos = screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        });
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const nid = addNode('asset', { x: basePos.x + i * 40, y: basePos.y + i * 40 });
          updateNodeData(nid, {
            title: file.name.replace(/\.[^.]+$/, '').slice(0, 22) || '本地素材',
            status: 'running',
            statusMessage: `正在上传 ${file.name}...`,
          });
          try {
            const uploaded = await api.uploadAsset(file, currentProjectId || undefined, nid);
            updateNodeData(nid, {
              previewUrl: uploaded.kind === 'image' ? uploaded.url : uploaded.thumbnail_url || undefined,
              outputVideoUrl: uploaded.kind === 'video' ? uploaded.url : undefined,
              audioUrl: uploaded.kind === 'audio' ? uploaded.url : undefined,
              assetId: uploaded.id,
              detectedAspectRatio: uploaded.aspect_ratio || undefined,
              totalDurationMs: uploaded.duration_ms || undefined,
              status: 'completed',
              statusMessage: `已拖入素材：${uploaded.filename}${uploaded.aspect_ratio ? ` (${uploaded.aspect_ratio}${uploaded.duration_ms ? ` · ${(uploaded.duration_ms / 1000).toFixed(1)}s` : ''})` : ''}`,
            });
            await refreshAssets();
            pushToast(`已拖入画布并上传「${file.name}」`, 'success');
          } catch (err: any) {
            updateNodeData(nid, { status: 'failed', error: err?.message || '上传失败' });
            pushToast(`上传「${file.name}」失败：${err?.message}`, 'error');
          }
        }
        return;
      }

      const kind = event.dataTransfer.getData('application/muse-node-kind') as NodeKind;
      if (!kind || !NODE_CATALOG_MAP[kind]) return;
      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      addNode(kind, position);
    },
    [screenToFlowPosition, addNode, updateNodeData, currentProjectId, refreshAssets, pushToast],
  );

  const isRunningOrPaused =
    activeRun && (activeRun.status === 'running' || activeRun.status === 'paused');

  const progressRatio =
    activeRun && activeRun.total_nodes > 0
      ? Math.round((activeRun.completed_nodes / activeRun.total_nodes) * 100)
      : 0;

  return (
    <div ref={reactFlowWrapper} className="relative h-full w-full flex-1 bg-[#F6F8FC]">
      <ReactFlow
        nodes={nodes}
        edges={styledEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onNodeClick={(_, node) => {
          setPaneMenu(null);
          selectNode(node.id, true);
        }}
        onPaneClick={() => {
          setPaneMenu(null);
          selectNode(null, false);
        }}
        onPaneContextMenu={(event) => {
          event.preventDefault();
          const rect = reactFlowWrapper.current?.getBoundingClientRect();
          const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
          setPaneMenu({
            x: rect ? event.clientX - rect.left : event.clientX,
            y: rect ? event.clientY - rect.top : event.clientY,
            flowX: flowPos.x,
            flowY: flowPos.y,
          });
        }}
        onMoveEnd={(_, viewport) => setZoomPercent(viewport.zoom * 100)}
        defaultEdgeOptions={{ type: 'default' }}
        minZoom={0.35}
        maxZoom={1.8}
        deleteKeyCode={['Backspace', 'Delete']}
        fitView
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.25} color="#CBD5E1" />
        <MiniMap
          pannable
          zoomable
          position="bottom-right"
          className="!mb-4 !mr-4 !h-[96px] !w-[152px]"
          nodeColor={(node: Node) => {
            const d = node.data as WorkflowNodeData | undefined;
            return d?.kind ? NODE_CATALOG_MAP[d.kind]?.minimapColor || '#64748B' : '#64748B';
          }}
          maskColor="rgba(241, 245, 249, 0.65)"
        />
      </ReactFlow>

      {/* Right-click canvas context menu for quick clipboard image paste */}
      {paneMenu && (
        <div
          style={{ left: paneMenu.x, top: paneMenu.y }}
          className="absolute z-40 min-w-[210px] overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl"
        >
          <button
            type="button"
            onClick={async () => {
              const pos = { x: paneMenu.flowX, y: paneMenu.flowY };
              setPaneMenu(null);
              const res = await readClipboardImage();
              if (res.error) {
                pushToast(res.error, 'info');
                return;
              }
              await pasteIntoCanvas(
                { files: res.file ? [res.file] : [], imageUrl: res.imageUrl },
                { flowPos: pos },
              );
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700"
          >
            <ClipboardPaste className="h-4 w-4 text-blue-600" />
            <span>粘贴剪贴板图片到此处</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const pos = { x: paneMenu.flowX, y: paneMenu.flowY };
              setPaneMenu(null);
              addNode('asset', pos);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[13px] font-medium text-slate-600 hover:bg-slate-50"
          >
            <Upload className="h-4 w-4 text-slate-400" />
            <span>在此新建空白素材卡</span>
          </button>
        </div>
      )}

      {/* Bottom Floating Execution Pill (matches reference screenshot) */}
      {isRunningOrPaused && activeRun && (
        <div className="pointer-events-auto absolute bottom-[68px] left-1/2 z-20 flex max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-4 rounded-2xl border border-slate-200/90 bg-white/95 px-4 py-3 shadow-[0_12px_32px_rgba(15,23,42,0.10)] backdrop-blur-md">
          <div className="flex min-w-0 max-w-[300px] items-start gap-2.5">
            <span
              className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${
                activeRun.status === 'paused'
                  ? 'bg-pink-500 animate-pulse'
                  : 'bg-blue-500 animate-pulse'
              }`}
            />
            <div className="min-w-0">
              <div className="truncate text-[13.5px] font-semibold text-slate-800">
                {activeRun.status === 'paused'
                  ? `等待人工选图：${activeRun.active_node_title || '选图确认'}`
                  : `正在执行：${activeRun.active_node_title || '调度中...'}`}
              </div>
              <div className="truncate text-[12.5px] text-slate-500">
                {activeRun.active_message || '正在向 Muse 多账号池派发任务...'}
              </div>
            </div>
          </div>

          {/* Progress bar + fraction */}
          <div className="flex shrink-0 items-center gap-2.5">
            <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-blue-500 transition-all duration-300"
                style={{ width: `${Math.max(8, progressRatio)}%` }}
              />
            </div>
            <span className="whitespace-nowrap text-[12.5px] font-medium tabular-nums text-slate-600">
              {activeRun.completed_nodes}/{activeRun.total_nodes}
            </span>
          </div>

          {/* Controls */}
          <div className="flex shrink-0 items-center gap-2">
            {activeRun.status === 'paused' && activeRun.waiting_approval_node_id ? (
              <button
                type="button"
                onClick={() => setPickModalNodeId(activeRun.waiting_approval_node_id!)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-pink-500 px-3.5 py-1.5 text-[12.5px] font-semibold text-white hover:bg-pink-600"
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" /> 去选图确认
              </button>
            ) : (
              activeRun.active_node_id && (
                <button
                  type="button"
                  onClick={() => locateNode(activeRun.active_node_id!)}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Crosshair className="h-3.5 w-3.5 shrink-0" /> 定位节点
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => stopWorkflowRun()}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12.5px] font-medium text-rose-600 hover:bg-rose-100"
            >
              <Square className="h-3.5 w-3.5 shrink-0 fill-current" /> 停止运行
            </button>
          </div>
        </div>
      )}

      {/* Bottom Floating Dark Quick-Action Dock */}
      <div className="pointer-events-auto absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-2xl border border-slate-700/60 bg-slate-900/90 px-2.5 py-2 text-sm text-slate-100 shadow-xl backdrop-blur-md">
        <button
          type="button"
          onClick={() => addNode('asset', undefined, selectedNodeId)}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-slate-200 transition hover:bg-white/10"
        >
          <Upload className="h-4 w-4 shrink-0 text-indigo-300" /> 素材
        </button>
        <button
          type="button"
          onClick={() => addNode('image', undefined, selectedNodeId)}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-slate-200 transition hover:bg-white/10"
        >
          <ImageIcon className="h-4 w-4 shrink-0 text-amber-300" /> 参考图生图
        </button>
        <button
          type="button"
          onClick={() => addNode('video', undefined, selectedNodeId)}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-1.5 text-[13px] font-medium text-slate-200 transition hover:bg-white/10"
        >
          <Film className="h-4 w-4 shrink-0 text-rose-300" /> 选素材做视频
        </button>
        <div className="mx-1 h-4 w-px shrink-0 bg-slate-700" />
        <button
          type="button"
          disabled={Boolean(isRunningOrPaused)}
          onClick={() => startWorkflowRun(null, false)}
          title="从头到尾重新运行全部节点（不跳过已完成节点）"
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-blue-500 px-3.5 py-1.5 text-[13px] font-semibold text-white transition hover:bg-blue-400 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5 shrink-0 fill-current" /> 运行全画布
        </button>
      </div>
    </div>
  );
}

export function CanvasEditor() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}
