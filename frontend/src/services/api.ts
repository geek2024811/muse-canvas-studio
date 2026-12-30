import type {
  AssetCategory,
  AssetItem,
  CanvasProject,
  NovelChapterMeta,
  PoolConfig,
  TaskRecord,
  WorkflowRunState,
} from '../types/workflow';

const API_BASE = '/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      msg = data.detail || data.error || msg;
    } catch {
      const text = await res.text();
      if (text) msg = text.slice(0, 200);
    }
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  health: () =>
    request<{ status: string; version?: string; commit?: string; ffmpeg_available: boolean }>('/health'),

  // Projects
  listProjects: () => request<{ projects: CanvasProject[] }>('/projects'),
  getProject: (id: string) => request<CanvasProject>(`/projects/${id}`),
  createProject: (payload: {
    name: string;
    template_type?: string;
    graph_json: CanvasProject['graph_json'];
  }) =>
    request<CanvasProject>('/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProject: (
    id: string,
    payload: {
      name?: string;
      graph_json?: CanvasProject['graph_json'];
      bump_version?: boolean;
    },
  ) =>
    request<CanvasProject>(`/projects/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteProject: (id: string) =>
    request<{ ok: boolean }>(`/projects/${id}`, { method: 'DELETE' }),

  // Workflow runs
  startRun: (
    projectId: string,
    payload: {
      mode?: 'mock' | 'muse2api';
      target_node_id?: string | null;
      reuse_completed?: boolean;
      graph_json?: CanvasProject['graph_json'];
    },
  ) =>
    request<WorkflowRunState>(`/projects/${projectId}/runs`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getRun: (runId: string) => request<{ run: WorkflowRunState; nodes: Record<string, any> }>(`/runs/${runId}`),
  getActiveRun: (projectId: string) =>
    request<{ run: WorkflowRunState | null }>(`/projects/${projectId}/active-run`),
  stopRun: (runId: string) =>
    request<{ ok: boolean }>(`/runs/${runId}/stop`, { method: 'POST' }),
  approvePickNode: (runId: string, nodeId: string, selectedCandidateId: string) =>
    request<{ ok: boolean }>(`/runs/${runId}/nodes/${nodeId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ selected_candidate_id: selectedCandidateId }),
    }),
  autoMatchPrompt: (projectId: string, nodeId: string, graphJson?: CanvasProject['graph_json']) =>
    request<{ prompt: string; auto_matched: boolean; source: string; error?: string }>(
      `/projects/${projectId}/nodes/${nodeId}/auto-prompt`,
      {
        method: 'POST',
        body: JSON.stringify({ graph_json: graphJson }),
      },
    ),
  subscribeRunEvents: (runId: string, onEvent: (ev: any) => void, onError?: () => void) => {
    const es = new EventSource(`${API_BASE}/runs/${runId}/events`);
    es.onmessage = (e) => {
      try {
        onEvent(JSON.parse(e.data));
      } catch {
        // ignore malformed heartbeat
      }
    };
    es.onerror = () => {
      if (onError) onError();
    };
    return es;
  },

  // Pool & Muse2API multi-account management
  getPoolConfig: () => request<PoolConfig>('/pool/config'),
  updatePoolConfig: (payload: {
    mode?: 'mock' | 'muse2api';
    mock_account_count?: number;
    muse2api_base_url?: string;
    muse2api_api_key?: string;
    muse2api_concurrency?: number;
    vision_model?: string;
  }) =>
    request<PoolConfig>('/pool/config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testMuseConnection: (payload?: { base_url?: string; api_key?: string }) =>
    request<{ ok: boolean; version?: string; accounts_count?: number; error?: string }>(
      '/pool/muse2api/test',
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      },
    ),
  addMuseAccount: (payload: {
    label?: string;
    cookie_header?: string;
    batch?: string;
    proxy_server?: string;
  }) =>
    request<any>('/pool/muse2api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  patchMuseAccount: (aid: string, payload: { label?: string; enabled?: boolean; proxy_server?: string | null }) =>
    request<any>(`/pool/muse2api/accounts/${aid}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteMuseAccount: (aid: string) =>
    request<any>(`/pool/muse2api/accounts/${aid}`, { method: 'DELETE' }),
  accountAction: (aid: string, action: 'test' | 'quota' | 'keepalive' | 'clear-cooldown' | 'proxy-test') =>
    request<any>(`/pool/muse2api/accounts/${aid}/${action}`, { method: 'POST' }),
  keepaliveAll: () => request<any>('/pool/muse2api/keepalive-all', { method: 'POST' }),
  addExternalProvider: (payload: {
    name: string;
    base_url: string;
    api_key: string;
    models: string[];
  }) =>
    request<any>('/pool/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  testExternalProvider: (pid: string) =>
    request<{ ok: boolean; model?: string; latency_ms?: number; reply?: string; error?: string }>(
      `/pool/providers/${pid}/test`,
      { method: 'POST' },
    ),
  deleteExternalProvider: (pid: string) =>
    request<any>(`/pool/providers/${pid}`, { method: 'DELETE' }),

  // Assets
  listAssets: (projectId?: string) =>
    request<{ assets: AssetItem[] }>(projectId ? `/assets?project_id=${projectId}` : '/assets'),
  uploadAsset: (
    file: File,
    projectId?: string,
    sourceNodeId?: string,
    category?: AssetCategory,
    label?: string,
  ) => {
    const form = new FormData();
    form.append('file', file);
    if (projectId) form.append('project_id', projectId);
    if (sourceNodeId) form.append('source_node_id', sourceNodeId);
    if (category) form.append('category', category);
    if (label) form.append('label', label);
    return request<AssetItem>('/assets/upload', {
      method: 'POST',
      body: form,
    });
  },
  updateAsset: (id: string, payload: { category?: AssetCategory; label?: string }) =>
    request<AssetItem>(`/assets/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  importAssetFromUrl: (urlText: string, projectId?: string, sourceNodeId?: string) =>
    request<AssetItem & { title?: string; author?: string; platform?: string }>('/assets/import-url', {
      method: 'POST',
      body: JSON.stringify({
        url_text: urlText,
        project_id: projectId,
        source_node_id: sourceNodeId,
      }),
    }),
  deleteAsset: (id: string) =>
    request<{ ok: boolean }>(`/assets/${id}`, { method: 'DELETE' }),
  extractHeadshot: (assetId: string) =>
    request<AssetItem>(`/assets/${assetId}/extract-headshot`, {
      method: 'POST',
    }),
  enhancePortraitWithMuse: (assetId: string, aspectRatio = '9:16') =>
    request<AssetItem & { enhanced_by?: string }>(`/assets/${assetId}/enhance-portrait`, {
      method: 'POST',
      body: JSON.stringify({ aspect_ratio: aspectRatio }),
    }),
  generateThreeView: (assetId: string, payload?: { aspect_ratio?: string; label?: string }) =>
    request<AssetItem & { enhanced_by?: string }>(`/assets/${assetId}/generate-three-view`, {
      method: 'POST',
      body: JSON.stringify(payload || { aspect_ratio: '16:9' }),
    }),
  generateSceneAsset: (payload: {
    prompt: string;
    aspect_ratio?: string;
    label?: string;
    project_id?: string;
  }) =>
    request<AssetItem & { generated_by?: string }>('/assets/generate-scene', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cleanupAssets: (scope: 'temp' | 'generated' = 'temp') =>
    request<{ ok: boolean; deleted_count: number; freed_bytes: number; scope: string }>('/assets/cleanup', {
      method: 'POST',
      body: JSON.stringify({ scope }),
    }),
  copyFilesToClipboard: (urls: string[]) =>
    request<{ ok: boolean; count: number; files: string[] }>('/assets/copy-files-clipboard', {
      method: 'POST',
      body: JSON.stringify({ urls }),
    }),
  openAssetsFolder: (urls: string[]) =>
    request<{ ok: boolean; count: number; folder: string }>('/assets/open-folder', {
      method: 'POST',
      body: JSON.stringify({ urls }),
    }),

  // Novels (upload + chapter split)
  parseNovel: (payload: { file?: File; raw_text?: string; title?: string }) => {
    const form = new FormData();
    if (payload.file) form.append('file', payload.file);
    if (payload.raw_text) form.append('raw_text', payload.raw_text);
    if (payload.title) form.append('title', payload.title);
    return request<{
      novel_id: string;
      title: string;
      total_chars: number;
      chapter_count: number;
      chapters: NovelChapterMeta[];
      first_chapter: { index: number; title: string; content: string; char_count: number };
    }>('/novels/parse', {
      method: 'POST',
      body: form,
    });
  },
  getNovelChapter: (novelId: string, chapterIndex: number) =>
    request<{
      novel_id: string;
      novel_title: string;
      index: number;
      title: string;
      content: string;
      char_count: number;
    }>(`/novels/${novelId}/chapters/${chapterIndex}`),

  // Tasks
  listTasks: (limit = 100) => request<{ tasks: TaskRecord[] }>(`/tasks?limit=${limit}`),

  // System control & logs
  getSystemLogs: (limit = 200, level = 'ALL', includeNoisy = false) =>
    request<{
      version: string;
      commit: string;
      log_file: string;
      logs: Array<{ ts: string; iso: string; level: string; logger: string; message: string }>;
    }>(
      `/system/logs?limit=${limit}&level=${encodeURIComponent(level)}&include_noisy=${includeNoisy ? 'true' : 'false'}`,
    ),
  clearSystemLogs: () => request<{ ok: boolean }>('/system/logs/clear', { method: 'POST' }),
  shutdownSystem: (stopMuse2api = true) =>
    request<{ ok: boolean; stop_muse2api: boolean }>('/system/shutdown', {
      method: 'POST',
      body: JSON.stringify({ stop_muse2api: stopMuse2api }),
    }),
};
