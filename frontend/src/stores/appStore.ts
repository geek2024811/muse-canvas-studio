import { create } from 'zustand';
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import { api } from '../services/api';
import {
  createEcommerceTemplate,
  createStreetDanceTemplate,
  NODE_CATALOG_MAP,
} from '../templates/workflows';
import type {
  ActivePage,
  AssetItem,
  CanvasProject,
  NodeKind,
  PoolConfig,
  TaskRecord,
  WorkflowNodeData,
  WorkflowRunState,
} from '../types/workflow';
import { autoLayoutGraph } from '../utils/layout';

interface HistoryEntry {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
}

export interface ToastItem {
  id: string;
  type: 'info' | 'success' | 'error';
  message: string;
}

interface AppState {
  activePage: ActivePage;
  nodeLibraryOpen: boolean;
  inspectorOpen: boolean;
  pickModalNodeId: string | null;

  // Projects
  projects: CanvasProject[];
  currentProjectId: string | null;
  projectName: string;
  projectVersion: number;
  saveState: 'saved' | 'saving' | 'unsaved';

  // Canvas graph
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
  selectedNodeId: string | null;
  focusRequest: { nodeId: string; ts: number } | null;
  zoomPercent: number;

  // History
  past: HistoryEntry[];
  future: HistoryEntry[];

  // Execution
  activeRun: WorkflowRunState | null;
  eventSource: EventSource | null;

  // Pool / Assets / Tasks
  poolConfig: PoolConfig | null;
  assets: AssetItem[];
  tasks: TaskRecord[];
  toasts: ToastItem[];

  // Actions
  setActivePage: (page: ActivePage) => void;
  toggleNodeLibrary: () => void;
  setInspectorOpen: (open: boolean) => void;
  setPickModalNodeId: (nodeId: string | null) => void;
  setZoomPercent: (pct: number) => void;
  pushToast: (message: string, type?: 'info' | 'success' | 'error') => void;
  dismissToast: (id: string) => void;

  bootstrap: () => Promise<void>;
  refreshPool: () => Promise<void>;
  refreshAssets: () => Promise<void>;
  refreshTasks: () => Promise<void>;
  refreshProjects: () => Promise<void>;

  loadProject: (id: string) => Promise<void>;
  createNewProject: (template?: 'street_dance' | 'ecommerce' | 'blank', name?: string) => Promise<void>;
  renameCurrentProject: (name: string) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  saveCurrentProject: (bumpVersion?: boolean) => Promise<void>;

  // Graph editing
  pushHistory: () => void;
  undo: () => void;
  redo: () => void;
  onNodesChange: (changes: NodeChange<Node<WorkflowNodeData>>[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  onConnect: (connection: Connection) => void;
  selectNode: (nodeId: string | null, openInspector?: boolean) => void;
  addNode: (kind: NodeKind, position?: { x: number; y: number }, connectFromId?: string | null) => string;
  updateNodeData: (nodeId: string, patch: Partial<WorkflowNodeData>) => void;
  deleteNode: (nodeId: string) => void;
  applyAutoLayout: () => void;
  locateNode: (nodeId: string) => void;

  // Run control
  startWorkflowRun: (targetNodeId?: string | null) => Promise<void>;
  stopWorkflowRun: () => Promise<void>;
  approvePick: (nodeId: string, candidateId: string) => Promise<void>;
  switchRunMode: (mode: 'mock' | 'muse2api', mockAccountCount?: number) => Promise<void>;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

function stripRuntimeFromNodes(nodes: Node<WorkflowNodeData>[]): Node<WorkflowNodeData>[] {
  return nodes.map((n) => ({
    ...n,
    selected: false,
    dragging: false,
    data: { ...n.data },
  }));
}

function nowShortStamp() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

export const useAppStore = create<AppState>((set, get) => ({
  activePage: 'canvas',
  nodeLibraryOpen: true,
  inspectorOpen: false,
  pickModalNodeId: null,

  projects: [],
  currentProjectId: null,
  projectName: '30s 竖屏街舞工作流',
  projectVersion: 1,
  saveState: 'saved',

  nodes: [],
  edges: [],
  selectedNodeId: null,
  focusRequest: null,
  zoomPercent: 96,

  past: [],
  future: [],

  activeRun: null,
  eventSource: null,

  poolConfig: null,
  assets: [],
  tasks: [],
  toasts: [],

  setActivePage: (page) => set({ activePage: page }),
  toggleNodeLibrary: () => set((s) => ({ nodeLibraryOpen: !s.nodeLibraryOpen })),
  setInspectorOpen: (open) => set({ inspectorOpen: open }),
  setPickModalNodeId: (nodeId) => set({ pickModalNodeId: nodeId }),
  setZoomPercent: (pct) => set({ zoomPercent: Math.round(pct) }),

  pushToast: (message, type = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, type }] }));
    setTimeout(() => get().dismissToast(id), 3800);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  bootstrap: async () => {
    try {
      const [projRes, poolRes, assetsRes, tasksRes] = await Promise.all([
        api.listProjects(),
        api.getPoolConfig(),
        api.listAssets(),
        api.listTasks(100),
      ]);
      set({
        projects: projRes.projects,
        poolConfig: poolRes,
        assets: assetsRes.assets,
        tasks: tasksRes.tasks,
      });
      if (projRes.projects.length > 0) {
        const first = projRes.projects[0];
        set({
          currentProjectId: first.id,
          projectName: first.name,
          projectVersion: first.current_version,
          nodes: (first.graph_json?.nodes || []) as Node<WorkflowNodeData>[],
          edges: (first.graph_json?.edges || []) as Edge[],
          saveState: 'saved',
          past: [],
          future: [],
        });
      } else {
        await get().createNewProject('street_dance', `30s 竖屏街舞工作流 ${nowShortStamp()}`);
      }
    } catch (err: any) {
      // Fallback local template if backend is temporarily unreachable
      const tpl = createStreetDanceTemplate();
      set({
        projectName: `30s 竖屏街舞工作流 ${nowShortStamp()}`,
        nodes: tpl.nodes,
        edges: tpl.edges,
      });
      get().pushToast(`连接后端失败：${err?.message || '请确认后端服务已启动'}`, 'error');
    }
  },

  refreshPool: async () => {
    try {
      const pool = await api.getPoolConfig();
      set({ poolConfig: pool });
    } catch (err: any) {
      get().pushToast(`读取能力池失败：${err?.message}`, 'error');
    }
  },

  refreshAssets: async () => {
    try {
      const res = await api.listAssets();
      set({ assets: res.assets });
    } catch {
      // ignore transient error
    }
  },

  refreshTasks: async () => {
    try {
      const res = await api.listTasks(100);
      set({ tasks: res.tasks });
    } catch {
      // ignore transient error
    }
  },

  refreshProjects: async () => {
    try {
      const res = await api.listProjects();
      set({ projects: res.projects });
    } catch {
      // ignore
    }
  },

  loadProject: async (id) => {
    try {
      const proj = await api.getProject(id);
      const oldEs = get().eventSource;
      if (oldEs) oldEs.close();
      set({
        currentProjectId: proj.id,
        projectName: proj.name,
        projectVersion: proj.current_version,
        nodes: (proj.graph_json?.nodes || []) as Node<WorkflowNodeData>[],
        edges: (proj.graph_json?.edges || []) as Edge[],
        selectedNodeId: null,
        inspectorOpen: false,
        activeRun: null,
        eventSource: null,
        activePage: 'canvas',
        saveState: 'saved',
        past: [],
        future: [],
      });
    } catch (err: any) {
      get().pushToast(`打开项目失败：${err?.message}`, 'error');
    }
  },

  createNewProject: async (template = 'street_dance', customName) => {
    const graph =
      template === 'street_dance'
        ? createStreetDanceTemplate()
        : template === 'ecommerce'
          ? createEcommerceTemplate()
          : { nodes: [], edges: [] };
    const defaultTitle =
      template === 'street_dance'
        ? `30s 竖屏街舞工作流 ${nowShortStamp()}`
        : template === 'ecommerce'
          ? `16s 商品广告工作流 ${nowShortStamp()}`
          : `新建短片画布 ${nowShortStamp()}`;
    const name = customName || defaultTitle;
    try {
      const created = await api.createProject({
        name,
        template_type: template,
        graph_json: { nodes: graph.nodes, edges: graph.edges },
      });
      set((s) => ({
        projects: [created, ...s.projects],
        currentProjectId: created.id,
        projectName: created.name,
        projectVersion: created.current_version,
        nodes: graph.nodes,
        edges: graph.edges,
        selectedNodeId: null,
        inspectorOpen: false,
        activeRun: null,
        activePage: 'canvas',
        saveState: 'saved',
        past: [],
        future: [],
      }));
      get().pushToast(`已创建画布「${name}」`, 'success');
    } catch (err: any) {
      get().pushToast(`新建画布失败：${err?.message}`, 'error');
    }
  },

  renameCurrentProject: async (name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    set({ projectName: trimmed });
    const pid = get().currentProjectId;
    if (!pid) return;
    try {
      const updated = await api.updateProject(pid, { name: trimmed, bump_version: false });
      set((s) => ({
        projectVersion: updated.current_version,
        projects: s.projects.map((p) => (p.id === pid ? updated : p)),
      }));
    } catch (err: any) {
      get().pushToast(`重命名失败：${err?.message}`, 'error');
    }
  },

  deleteProject: async (id) => {
    try {
      await api.deleteProject(id);
      const remaining = get().projects.filter((p) => p.id !== id);
      set({ projects: remaining });
      if (get().currentProjectId === id) {
        if (remaining.length > 0) {
          await get().loadProject(remaining[0].id);
        } else {
          await get().createNewProject('street_dance');
        }
      }
      get().pushToast('已删除项目', 'info');
    } catch (err: any) {
      get().pushToast(`删除失败：${err?.message}`, 'error');
    }
  },

  saveCurrentProject: async (bumpVersion = true) => {
    const { currentProjectId, projectName, nodes, edges } = get();
    if (!currentProjectId) return;
    set({ saveState: 'saving' });
    try {
      const updated = await api.updateProject(currentProjectId, {
        name: projectName,
        graph_json: {
          nodes: stripRuntimeFromNodes(nodes),
          edges,
        },
        bump_version: bumpVersion,
      });
      set((s) => ({
        projectVersion: updated.current_version,
        saveState: 'saved',
        projects: s.projects.map((p) => (p.id === currentProjectId ? updated : p)),
      }));
    } catch {
      set({ saveState: 'unsaved' });
    }
  },

  pushHistory: () => {
    const { nodes, edges, past } = get();
    const snapshot: HistoryEntry = {
      nodes: nodes.map((n) => ({ ...n, data: { ...n.data } })),
      edges: edges.map((e) => ({ ...e })),
    };
    set({ past: [...past.slice(-39), snapshot], future: [] });
  },

  undo: () => {
    const { past, future, nodes, edges } = get();
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    set({
      past: past.slice(0, -1),
      future: [{ nodes, edges }, ...future.slice(0, 39)],
      nodes: prev.nodes,
      edges: prev.edges,
      saveState: 'unsaved',
    });
    scheduleAutoSave(get);
  },

  redo: () => {
    const { past, future, nodes, edges } = get();
    if (future.length === 0) return;
    const next = future[0];
    set({
      past: [...past, { nodes, edges }],
      future: future.slice(1),
      nodes: next.nodes,
      edges: next.edges,
      saveState: 'unsaved',
    });
    scheduleAutoSave(get);
  },

  onNodesChange: (changes) => {
    const hasStructural = changes.some((c) => c.type === 'remove');
    if (hasStructural) get().pushHistory();
    const nextNodes = applyNodeChanges(changes, get().nodes);
    set({ nodes: nextNodes });
    if (changes.some((c) => c.type === 'position' && c.dragging === false) || hasStructural) {
      set({ saveState: 'unsaved' });
      scheduleAutoSave(get);
    }
  },

  onEdgesChange: (changes) => {
    if (changes.some((c) => c.type === 'remove')) get().pushHistory();
    const nextEdges = applyEdgeChanges(changes, get().edges);
    set({ edges: nextEdges, saveState: 'unsaved' });
    scheduleAutoSave(get);
  },

  onConnect: (connection) => {
    get().pushHistory();
    const nextEdges = addEdge(
      {
        ...connection,
        type: 'default',
      },
      get().edges,
    );
    set({ edges: nextEdges, saveState: 'unsaved' });
    scheduleAutoSave(get);
  },

  selectNode: (nodeId, openInspector = true) => {
    set({
      selectedNodeId: nodeId,
      inspectorOpen: nodeId ? openInspector : false,
    });
  },

  addNode: (kind, position, connectFromId = null) => {
    get().pushHistory();
    const spec = NODE_CATALOG_MAP[kind];
    const id = `node_${kind}_${Date.now().toString(36).slice(-5)}`;
    const existingCount = get().nodes.length;
    const sourceNode = connectFromId ? get().nodes.find((n) => n.id === connectFromId) : null;
    const pos = position || (
      sourceNode
        ? { x: sourceNode.position.x + 320, y: sourceNode.position.y + ((existingCount % 3) - 1) * 90 }
        : { x: 160 + (existingCount % 4) * 280, y: 120 + Math.floor(existingCount / 4) * 180 }
    );

    const newNode: Node<WorkflowNodeData> = {
      id,
      type: kind === 'group' ? 'groupNode' : 'workflowNode',
      position: pos,
      ...(kind === 'group' ? { style: { width: 420, height: 300 }, zIndex: -1 } : {}),
      data: {
        kind,
        title: spec.defaultData.title || spec.name,
        ...spec.defaultData,
        status: 'idle',
      } as WorkflowNodeData,
    };

    const nextEdges =
      connectFromId && kind !== 'group'
        ? [
            ...get().edges,
            {
              id: `e_${connectFromId}_${id}`,
              source: connectFromId,
              target: id,
              type: 'default',
            },
          ]
        : get().edges;

    set((s) => ({
      nodes: [...s.nodes, newNode],
      edges: nextEdges,
      selectedNodeId: id,
      inspectorOpen: true,
      saveState: 'unsaved',
    }));
    scheduleAutoSave(get);
    return id;
  },

  updateNodeData: (nodeId, patch) => {
    set((s) => ({
      nodes: s.nodes.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n,
      ),
      saveState: 'unsaved',
    }));
    scheduleAutoSave(get);
  },

  deleteNode: (nodeId) => {
    get().pushHistory();
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== nodeId),
      edges: s.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
      selectedNodeId: s.selectedNodeId === nodeId ? null : s.selectedNodeId,
      inspectorOpen: s.selectedNodeId === nodeId ? false : s.inspectorOpen,
      saveState: 'unsaved',
    }));
    scheduleAutoSave(get);
  },

  applyAutoLayout: () => {
    get().pushHistory();
    const laidOut = autoLayoutGraph(get().nodes, get().edges);
    set({ nodes: laidOut, saveState: 'unsaved' });
    scheduleAutoSave(get);
    get().pushToast('已自动整理画布排版', 'info');
  },

  locateNode: (nodeId) => {
    set({
      activePage: 'canvas',
      selectedNodeId: nodeId,
      focusRequest: { nodeId, ts: Date.now() },
    });
  },

  startWorkflowRun: async (targetNodeId = null) => {
    const { currentProjectId, nodes, edges, poolConfig, eventSource } = get();
    if (!currentProjectId) return;
    if (eventSource) {
      eventSource.close();
      set({ eventSource: null });
    }
    await get().saveCurrentProject(false);

    // Only reset statuses visually when running full canvas; subgraph runs rely on SSE node_update
    if (!targetNodeId) {
      set((s) => ({
        nodes: s.nodes.map((n) =>
          n.data.kind === 'group'
            ? n
            : {
                ...n,
                data: {
                  ...n.data,
                  status: 'waiting_upstream',
                  progress: 0,
                  error: undefined,
                  queueReason: undefined,
                  ...(n.data.kind === 'video' ? { outputVideoUrl: undefined } : {}),
                  ...(n.data.kind === 'export'
                    ? { exportVideoUrl: undefined, exportZipUrl: undefined }
                    : {}),
                },
              },
        ),
      }));
    }

    try {
      const run = await api.startRun(currentProjectId, {
        mode: poolConfig?.mode || 'mock',
        target_node_id: targetNodeId,
        graph_json: { nodes: stripRuntimeFromNodes(nodes), edges },
      });
      set({ activeRun: run });

      const es = api.subscribeRunEvents(
        run.id,
        (ev) => {
          if (ev.type === 'run_update' && ev.run) {
            set({ activeRun: ev.run });
            if (['completed', 'failed', 'cancelled'].includes(ev.run.status)) {
              es.close();
              set({ eventSource: null });
              get().refreshAssets();
              get().refreshTasks();
              if (ev.run.status === 'completed') {
                get().pushToast('工作流执行完成，成品已就绪', 'success');
              } else if (ev.run.status === 'cancelled') {
                get().pushToast('已停止工作流运行', 'info');
              } else if (ev.run.status === 'failed') {
                get().pushToast('工作流中有节点执行失败，请查看节点详情', 'error');
              }
            }
          } else if (ev.type === 'node_update' && ev.node_id) {
            const patch: Partial<WorkflowNodeData> = {
              status: ev.status,
              progress: ev.progress,
              statusMessage: ev.status_message,
              queueReason: ev.queue_reason,
              accountLabel: ev.account_label || undefined,
              error: ev.error || undefined,
            };
            if (ev.output) {
              if (ev.output.preview_url) patch.previewUrl = ev.output.preview_url;
              if (ev.output.candidates) patch.candidates = ev.output.candidates;
              if (ev.output.selected_candidate_id)
                patch.selectedCandidateId = ev.output.selected_candidate_id;
              if (ev.output.text) patch.outputText = ev.output.text;
              if (ev.output.video_url) patch.outputVideoUrl = ev.output.video_url;
              if (ev.output.export_video_url) patch.exportVideoUrl = ev.output.export_video_url;
              if (ev.output.export_zip_url) patch.exportZipUrl = ev.output.export_zip_url;
              if (ev.output.space_html) patch.spaceHtml = ev.output.space_html;
            }
            set((s) => ({
              nodes: s.nodes.map((n) =>
                n.id === ev.node_id ? { ...n, data: { ...n.data, ...patch } } : n,
              ),
            }));
            if (ev.status === 'waiting_approval') {
              set({ pickModalNodeId: ev.node_id });
              get().pushToast('候选图已生成，请在「选图确认」节点锁定版本以放行下游', 'info');
            }
            get().refreshTasks();
          }
        },
        () => {
          // SSE closed or interrupted
        },
      );
      set({ eventSource: es });
    } catch (err: any) {
      get().pushToast(`启动运行失败：${err?.message}`, 'error');
    }
  },

  stopWorkflowRun: async () => {
    const run = get().activeRun;
    if (!run) return;
    try {
      await api.stopRun(run.id);
    } catch (err: any) {
      get().pushToast(`停止失败：${err?.message}`, 'error');
    }
  },

  approvePick: async (nodeId, candidateId) => {
    const run = get().activeRun;
    const node = get().nodes.find((n) => n.id === nodeId);
    const chosen = node?.data.candidates?.find((c) => c.id === candidateId);
    if (chosen) {
      get().updateNodeData(nodeId, {
        selectedCandidateId: candidateId,
        previewUrl: chosen.url,
      });
    }
    set({ pickModalNodeId: null });
    if (run && (run.status === 'paused' || run.status === 'running')) {
      try {
        await api.approvePickNode(run.id, nodeId, candidateId);
        get().pushToast('已锁定参考图，下游分镜开始派发', 'success');
      } catch (err: any) {
        get().pushToast(`放行下游失败：${err?.message}`, 'error');
      }
    }
  },

  switchRunMode: async (mode, mockAccountCount) => {
    try {
      const updated = await api.updatePoolConfig({
        mode,
        ...(mockAccountCount !== undefined ? { mock_account_count: mockAccountCount } : {}),
      });
      set({ poolConfig: updated });
      get().pushToast(
        mode === 'mock'
          ? `已切换为演练模式（模拟 ${updated.mock_account_count} 个 Muse 账号）`
          : '已切换为真实 muse2api 多账号模式',
        'success',
      );
    } catch (err: any) {
      get().pushToast(`切换模式失败：${err?.message}`, 'error');
    }
  },
}));

function scheduleAutoSave(get: () => AppState) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    get().saveCurrentProject(true);
  }, 900);
}
