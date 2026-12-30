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
  createNovelDramaTemplate,
  createStreetDanceTemplate,
  createViralRemakeI2VTemplate,
  createViralSwapTemplate,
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
  fitViewTs: number;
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
  createNewProject: (
    template?: 'street_dance' | 'ecommerce' | 'viral_swap' | 'viral_remake_i2v' | 'novel_drama' | 'blank',
    name?: string,
  ) => Promise<void>;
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
  expandSplitShots: (splitNodeId: string, route: 'route1_edit' | 'route2_i2v') => void;
  expandScriptShots: (writeNodeId: string) => void;
  locateNode: (nodeId: string) => void;

  // Run control
  attachToRun: (run: WorkflowRunState) => void;
  startWorkflowRun: (targetNodeId?: string | null, reuseCompleted?: boolean) => Promise<void>;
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

function sanitizeEdges(nodes: Node<WorkflowNodeData>[], edges: Edge[]): Edge[] {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  return edges.filter((e) => {
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (!src || !tgt || e.source === e.target) return false;
    if (tgt.data.kind === 'asset' || tgt.data.kind === 'text') return false;
    return true;
  });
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
  fitViewTs: 0,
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
        try {
          const active = await api.getActiveRun(first.id);
          if (active.run) get().attachToRun(active.run);
        } catch {
          // ignore
        }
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
      try {
        const active = await api.getActiveRun(proj.id);
        if (active.run) get().attachToRun(active.run);
      } catch {
        // ignore
      }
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
          : template === 'viral_swap'
            ? createViralSwapTemplate()
            : template === 'viral_remake_i2v'
              ? createViralRemakeI2VTemplate()
              : template === 'novel_drama'
                ? createNovelDramaTemplate()
                : { nodes: [], edges: [] };
    const defaultTitle =
      template === 'street_dance'
        ? `30s 竖屏街舞工作流 ${nowShortStamp()}`
        : template === 'ecommerce'
          ? `16s 商品广告工作流 ${nowShortStamp()}`
          : template === 'viral_swap'
            ? `爆款视频直换主角 ${nowShortStamp()}`
            : template === 'viral_remake_i2v'
              ? `爆款拆镜重绘复刻 ${nowShortStamp()}`
              : template === 'novel_drama'
                ? `小说转短剧剧本 ${nowShortStamp()}`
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
      connectFromId && kind !== 'group' && kind !== 'text' && kind !== 'asset'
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
    const cleanEdges = sanitizeEdges(get().nodes, get().edges);
    const laidOut = autoLayoutGraph(get().nodes, cleanEdges);
    set({ nodes: laidOut, edges: cleanEdges, saveState: 'unsaved', fitViewTs: Date.now() });
    scheduleAutoSave(get);
    get().pushToast('已自动整理画布排版并居中对齐', 'info');
  },

  expandSplitShots: (splitNodeId, route) => {
    const { nodes, edges } = get();
    const splitNode = nodes.find((n) => n.id === splitNodeId);
    const shots = splitNode?.data.shots || [];
    if (!splitNode || shots.length === 0) {
      get().pushToast('请先运行「视频拆镜 / 切段」节点，获取分段后再一键展开', 'error');
      return;
    }

    get().pushHistory();
    const aspect = (splitNode.data.detectedAspectRatio as WorkflowNodeData['aspectRatio']) || '9:16';
    // Automatically remove existing downstream nodes after this split node so user doesn't have to manually delete placeholders
    const downstreamIds = new Set<string>();
    const queue = [splitNodeId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const e of edges) {
        if (e.source === cur && !downstreamIds.has(e.target) && e.target !== splitNodeId) {
          downstreamIds.add(e.target);
          queue.push(e.target);
        }
      }
    }
    const baseNodes = nodes.filter((n) => !downstreamIds.has(n.id));
    const baseEdges = edges.filter((e) => !downstreamIds.has(e.source) && !downstreamIds.has(e.target));

    // Locate ALL existing image reference asset/pick nodes on the canvas (e.g., face closeup @Image1 + full-body @Image2)
    const rankRefNode = (n: Node<WorkflowNodeData>) => {
      const cat = String(n.data.assetCategory || '').toLowerCase();
      const ttl = String(n.data.title || '');
      if (cat === 'character' || /(?:人物|主角|角色|定妆|三视图)/.test(ttl)) return 0;
      if (cat === 'scene' || /(?:场景|背景|环境)/.test(ttl)) return 2;
      return 1;
    };
    const refImageNodes = baseNodes
      .filter(
        (n) =>
          n.id !== splitNodeId &&
          (n.data.kind === 'pick' ||
            (n.data.kind === 'asset' && Boolean(n.data.previewUrl) && !n.data.outputVideoUrl)),
      )
      .sort((a, b) => rankRefNode(a) - rankRefNode(b) || (a.position?.y ?? 0) - (b.position?.y ?? 0));

    const newNodes: Node<WorkflowNodeData>[] = [];
    const newEdges: Edge[] = [];
    const ts = Date.now().toString(36).slice(-4);
    const baseX = splitNode.position.x + 360;
    const baseY = splitNode.position.y - Math.max(0, (shots.length - 1) * 90);
    const exportId = `exp_remake_${ts}`;

    if (route === 'route1_edit') {
      const chainTail = Boolean(splitNode.data.chainTailFrames);
      const vidIds: string[] = [];
      const defaultMultiPrompt =
        refImageNodes.length >= 2
          ? '@Video1 是输入视频。将 @Video1 中出镜人物完整替换为同一位新主角：五官脸型、妆容与发型严格取自 @Image1，全身身材比例与服装穿搭严格取自 @Image2（仅提取参考图中的单个人物形象融入视频，严禁出现分屏、拼图或多个人影，严禁保留原脸型与旧衣服）；彻底清除手机状态栏与水印，严格保留 @Video1 的运镜轨迹、镜头角度、肢体动作与场景环境。'
          : '@Video1 是输入视频。将 @Video1 中出镜人物完整替换为 @Image1 的新主角（严格换成 @Image1 的五官、发型与服装，彻底清除原脸型、旧衣服与手机状态栏）；保留 @Video1 的运镜轨迹、镜头角度、肢体动作与场景环境。';
      shots.forEach((shot, i) => {
        const vidId = `vid_edit_${ts}_${shot.index}`;
        vidIds.push(vidId);
        newNodes.push({
          id: vidId,
          type: 'workflowNode',
          position: { x: baseX, y: baseY + i * 230 },
          data: {
            kind: 'video',
            title: `换角镜头 ${shot.index} (${(shot.duration_ms / 1000).toFixed(1)}s)`,
            prompt: defaultMultiPrompt,
            aspectRatio: 'auto',
            autoDuration: true,
            autoPrompt: true,
            duration: Math.max(4, Math.min(15, Math.ceil(shot.duration_ms / 1000))),
            sourceDurationMs: shot.duration_ms,
            videoMode: 'edit',
            segmentIndex: shot.index,
            model: 'muse-video-2.0',
            accountId: 'auto',
            status: 'idle',
          },
        });
        newEdges.push({ id: `e_sp_${vidId}`, source: splitNodeId, target: vidId, type: 'default' });
        refImageNodes.forEach((rn, rIdx) => {
          newEdges.push({ id: `e_ref${rIdx}_${vidId}`, source: rn.id, target: vidId, type: 'default' });
        });
        // Optional tail-frame continuity chaining: Shot N -> Shot N+1
        if (chainTail && i > 0) {
          newEdges.push({ id: `e_tail_${vidIds[i - 1]}_${vidId}`, source: vidIds[i - 1], target: vidId, type: 'default' });
        }
        newEdges.push({ id: `e_ex_${vidId}`, source: vidId, target: exportId, type: 'default' });
      });

      newNodes.push({
        id: exportId,
        type: 'workflowNode',
        position: { x: baseX + 370, y: splitNode.position.y },
        data: {
          kind: 'export',
          title: `复刻成片 (${shots.length}段拼接+原声)`,
          prompt: '按原片时长卡拍拼接全部换角片段，并自动回填原爆款音频 / BGM',
          aspectRatio: aspect,
          stitchMode: 'concat_normalize',
          trimToSourceDuration: true,
          restoreOriginalAudio: true,
          seamBlendSec: 0.15,
          status: 'idle',
        },
      });
    } else {
      shots.forEach((shot, i) => {
        const y = baseY + i * 250;
        const imgId = `img_rp_${ts}_${shot.index}`;
        const pickId = `pick_rp_${ts}_${shot.index}`;
        const vidId = `vid_rp_${ts}_${shot.index}`;

        newNodes.push(
          {
            id: imgId,
            type: 'workflowNode',
            position: { x: baseX, y },
            data: {
              kind: 'image',
              title: `重绘首帧 · 镜 ${shot.index}`,
              prompt:
                '严格保持 @Image1 的镜头构图、景别与人物动作姿态，将人物完整替换为 @Image2 的新主角（完全采用 @Image2 的人脸五官、发型与服装，严禁保留原人物脸和旧衣服），升级电影质感并彻底清除手机状态栏、水印与字幕。',
              aspectRatio: 'auto',
              autoPrompt: true,
              candidateCount: 2,
              segmentIndex: shot.index,
              previewUrl: shot.keyframe_url || undefined,
              model: 'muse-image-2.0',
              accountId: 'auto',
              status: 'idle',
            },
          },
          {
            id: pickId,
            type: 'workflowNode',
            position: { x: baseX + 350, y },
            data: {
              kind: 'pick',
              title: `选图把关 · 镜 ${shot.index}`,
              prompt: '确认重绘首帧无穿帮后放行生成视频',
              status: 'idle',
            },
          },
          {
            id: vidId,
            type: 'workflowNode',
            position: { x: baseX + 700, y },
            data: {
              kind: 'video',
              title: `图生视频 · 镜 ${shot.index} (${(shot.duration_ms / 1000).toFixed(1)}s)`,
              prompt: '以 @Image1 为起始首帧自然连贯运动，保持主角五官与服装稳定一致。',
              aspectRatio: 'auto',
              autoDuration: true,
              duration: Math.max(4, Math.min(15, Math.ceil(shot.duration_ms / 1000))),
              sourceDurationMs: shot.duration_ms,
              videoMode: 'auto',
              segmentIndex: shot.index,
              model: 'muse-video-2.0',
              accountId: 'auto',
              status: 'idle',
            },
          },
        );

        newEdges.push(
          { id: `e_s_${imgId}`, source: splitNodeId, target: imgId, type: 'default' },
          { id: `e_ip_${imgId}`, source: imgId, target: pickId, type: 'default' },
          { id: `e_pv_${vidId}`, source: pickId, target: vidId, type: 'default' },
          { id: `e_ve_${vidId}`, source: vidId, target: exportId, type: 'default' },
        );
        refImageNodes.forEach((rn, rIdx) => {
          newEdges.push({ id: `e_ref${rIdx}_${imgId}`, source: rn.id, target: imgId, type: 'default' });
        });
      });

      newNodes.push({
        id: exportId,
        type: 'workflowNode',
        position: { x: baseX + 1060, y: splitNode.position.y },
        data: {
          kind: 'export',
          title: `拆镜重绘成片 (${shots.length}镜+原声)`,
          prompt: '按原片时长卡拍裁切拼接，并回填原爆款音频 / BGM',
          aspectRatio: aspect,
          stitchMode: 'concat_normalize',
          trimToSourceDuration: true,
          restoreOriginalAudio: true,
          seamBlendSec: 0.15,
          status: 'idle',
        },
      });
    }

    const mergedNodes = autoLayoutGraph([...baseNodes, ...newNodes], [...baseEdges, ...newEdges]);
    set({
      nodes: mergedNodes,
      edges: [...baseEdges, ...newEdges],
      saveState: 'unsaved',
      fitViewTs: Date.now(),
    });
    scheduleAutoSave(get);
    get().pushToast(
      route === 'route1_edit'
        ? `已按路线一展开 ${shots.length} 路并行视频换角节点与拼接导出`
        : `已按路线二展开 ${shots.length} 组「重绘首帧 → 选图 → 图生视频」流水线`,
      'success',
    );
  },

  expandScriptShots: (writeNodeId) => {
    const state = get();
    const writeNode = state.nodes.find((n) => n.id === writeNodeId);
    const shots = writeNode?.data.scriptShots || [];
    if (!writeNode || shots.length === 0) {
      get().pushToast('请先运行「AI 编剧润色与拆镜」节点生成结构化分镜', 'info');
      return;
    }

    get().pushHistory();
    const uid = Date.now().toString(36).slice(-4);
    const chainTail = Boolean(writeNode.data.chainTailFrames);
    const epTitle = writeNode.data.episodeTitle || '小说短剧成片';

    // Remove previously expanded script video/export nodes cleanly so re-expanding never duplicates
    const staleIds = new Set(
      state.nodes
        .filter((n) => n.id.startsWith('sc_vid_') || n.id.startsWith('sc_exp_'))
        .map((n) => n.id),
    );
    const baseNodes = state.nodes.filter((n) => !staleIds.has(n.id));
    const baseEdges = state.edges.filter((e) => !staleIds.has(e.source) && !staleIds.has(e.target));

    const newNodes: Node<WorkflowNodeData>[] = [];
    const newEdges: Edge[] = [];

    // Locate or create Character (@Image1) and Scene (@Image2) reference nodes
    let charNode = baseNodes.find(
      (n) =>
        n.data.kind === 'asset' &&
        !n.data.outputVideoUrl &&
        (n.data.assetCategory === 'character' || /(?:人物|主角|角色|定妆|三视图)/.test(n.data.title || '')),
    );
    let sceneNode = baseNodes.find(
      (n) =>
        n.data.kind === 'asset' &&
        !n.data.outputVideoUrl &&
        (n.data.assetCategory === 'scene' || /(?:场景|背景|环境)/.test(n.data.title || '')),
    );

    if (!charNode) {
      const charId = `sc_char_${uid}`;
      const firstChar = writeNode.data.scriptCharacters?.[0];
      charNode = {
        id: charId,
        type: 'workflowNode',
        position: { x: writeNode.position.x, y: writeNode.position.y + 260 },
        data: {
          kind: 'asset',
          assetCategory: 'character',
          title: firstChar ? `人物卡 · ${firstChar.name} (@Image1)` : '主角人物卡 (@Image1 · 人物库选)',
          prompt: firstChar?.visual || '从人物库选取主角定妆照或标准三视图作为 @Image1',
          status: 'idle',
        },
      };
      newNodes.push(charNode);
    }

    if (!sceneNode) {
      const sceneId = `sc_scene_${uid}`;
      const firstScene = writeNode.data.scriptScenes?.[0];
      sceneNode = {
        id: sceneId,
        type: 'workflowNode',
        position: { x: writeNode.position.x, y: writeNode.position.y + 520 },
        data: {
          kind: 'asset',
          assetCategory: 'scene',
          title: firstScene ? `场景底图 · ${firstScene.name} (@Image2)` : '主场景底图 (@Image2 · 场景库选)',
          prompt: firstScene?.visual || '从场景库选取或用 Muse 生成无人物纯场景底图作为 @Image2',
          status: 'idle',
        },
      };
      newNodes.push(sceneNode);
    }

    const exportId = `sc_exp_${uid}`;
    let prevVidId: string | null = null;

    shots.forEach((sh, idx) => {
      const vidId = `sc_vid_${sh.index}_${uid}`;
      const dur = Math.max(4, Math.min(15, Number(sh.duration) || 6));
      const fullPrompt = sh.dialogue
        ? `${sh.visual_prompt} 人物情绪与口型契合台词氛围：「${sh.dialogue}」`
        : sh.visual_prompt;

      newNodes.push({
        id: vidId,
        type: 'workflowNode',
        position: { x: writeNode.position.x + 420, y: writeNode.position.y + idx * 240 },
        data: {
          kind: 'video',
          title: `${sh.title || `镜头 ${sh.index}`} (${dur}s)`,
          prompt: fullPrompt,
          aspectRatio: '9:16',
          duration: dur,
          autoDuration: false,
          autoPrompt: false,
          videoMode: 'auto',
          segmentIndex: sh.index,
          model: 'muse-video-2.0',
          accountId: 'auto',
          status: 'idle',
        },
      });

      // Wire Script -> Shot, Character (@Image1) -> Shot, Scene (@Image2) -> Shot, Shot -> Export
      newEdges.push(
        { id: `e_w_${vidId}`, source: writeNodeId, target: vidId, type: 'default' },
        { id: `e_ch_${vidId}`, source: charNode!.id, target: vidId, type: 'default' },
        { id: `e_sc_${vidId}`, source: sceneNode!.id, target: vidId, type: 'default' },
        { id: `e_ex_${vidId}`, source: vidId, target: exportId, type: 'default' },
      );
      if (chainTail && prevVidId) {
        newEdges.push({
          id: `e_tail_${prevVidId}_${vidId}`,
          source: prevVidId,
          target: vidId,
          type: 'default',
        });
      }
      prevVidId = vidId;
    });

    newNodes.push({
      id: exportId,
      type: 'workflowNode',
      position: { x: writeNode.position.x + 840, y: writeNode.position.y + 120 },
      data: {
        kind: 'export',
        title: `${epTitle} (${shots.length}镜拼接)`,
        prompt: '自动拼接全部短剧分镜，并启用 0.15s 微溶合平滑衔接',
        aspectRatio: '9:16',
        stitchMode: 'concat_normalize',
        trimToSourceDuration: false,
        restoreOriginalAudio: false,
        seamBlendSec: 0.15,
        status: 'idle',
      },
    });

    const mergedNodes = autoLayoutGraph([...baseNodes, ...newNodes], [...baseEdges, ...newEdges]);
    set({
      nodes: mergedNodes,
      edges: [...baseEdges, ...newEdges],
      saveState: 'unsaved',
      fitViewTs: Date.now(),
    });
    scheduleAutoSave(get);
    get().pushToast(
      `已按剧本展开 ${shots.length} 个分镜视频节点（已自动连接人物与场景参考${chainTail ? ' + 尾帧接力' : ''}）`,
      'success',
    );
  },

  locateNode: (nodeId) => {
    set({
      activePage: 'canvas',
      selectedNodeId: nodeId,
      focusRequest: { nodeId, ts: Date.now() },
    });
  },

  attachToRun: (run) => {
    const oldEs = get().eventSource;
    if (oldEs) oldEs.close();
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
            if (ev.output.episode_title) patch.episodeTitle = ev.output.episode_title;
            if (ev.output.style_note) patch.styleNote = ev.output.style_note;
            if (ev.output.script_characters) patch.scriptCharacters = ev.output.script_characters;
            if (ev.output.script_scenes) patch.scriptScenes = ev.output.script_scenes;
            if (ev.output.script_shots) patch.scriptShots = ev.output.script_shots;
            if (ev.output.video_url) patch.outputVideoUrl = ev.output.video_url;
            if (ev.output.export_video_url) patch.exportVideoUrl = ev.output.export_video_url;
            if (ev.output.export_zip_url) patch.exportZipUrl = ev.output.export_zip_url;
            if (ev.output.space_html) patch.spaceHtml = ev.output.space_html;
            if (ev.output.shots) patch.shots = ev.output.shots;
            if (ev.output.extracted_audio_url) patch.extractedAudioUrl = ev.output.extracted_audio_url;
            if (ev.output.detected_aspect_ratio) patch.detectedAspectRatio = ev.output.detected_aspect_ratio;
            if (ev.output.total_duration_ms) patch.totalDurationMs = ev.output.total_duration_ms;
            if (ev.output.source_duration_ms) patch.sourceDurationMs = ev.output.source_duration_ms;
            if (ev.output.resolved_duration) patch.duration = ev.output.resolved_duration;
            if (ev.output.resolved_prompt) patch.prompt = ev.output.resolved_prompt;
            if (ev.output.auto_prompt_sig) patch.autoPromptSignature = ev.output.auto_prompt_sig;
            if (ev.output.slices) patch.slices = ev.output.slices;
            if (ev.output.full_image_url) patch.fullImageUrl = ev.output.full_image_url;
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
      () => {},
    );
    set({ eventSource: es });
  },

  startWorkflowRun: async (targetNodeId = null, reuseCompleted = false) => {
    const { currentProjectId, nodes, edges, poolConfig, eventSource } = get();
    if (!currentProjectId) return;
    if (eventSource) {
      eventSource.close();
      set({ eventSource: null });
    }
    await get().saveCurrentProject(false);

    // Only reset statuses visually when running full canvas from scratch;
    // in reuseCompleted mode keep already-completed cards green & intact!
    if (!targetNodeId && !reuseCompleted) {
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
    } else if (!targetNodeId && reuseCompleted) {
      set((s) => ({
        nodes: s.nodes.map((n) =>
          n.data.kind === 'group' || (n.data.status === 'completed' && n.data.kind !== 'export')
            ? n
            : {
                ...n,
                data: {
                  ...n.data,
                  status: 'waiting_upstream',
                  progress: 0,
                  error: undefined,
                  queueReason: undefined,
                },
              },
        ),
      }));
    }

    try {
      const run = await api.startRun(currentProjectId, {
        mode: poolConfig?.mode || 'mock',
        target_node_id: targetNodeId,
        reuse_completed: reuseCompleted,
        graph_json: { nodes: stripRuntimeFromNodes(nodes), edges },
      });
      get().attachToRun(run);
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
