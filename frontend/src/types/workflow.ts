export type NodeKind =
  | 'text'
  | 'asset'
  | 'split'
  | 'write'
  | 'image'
  | 'pick'
  | 'slice'
  | 'video'
  | 'space'
  | 'export'
  | 'group';

export type NodeRuntimeStatus =
  | 'idle'
  | 'waiting_upstream'
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface MediaCandidate {
  id: string;
  url: string;
  thumbnail_url?: string;
  kind: 'image' | 'video' | 'audio' | 'text';
  label?: string;
  account_label?: string;
  duration?: number;
  width?: number;
  height?: number;
  asset_id?: string;
}

export interface VideoShotItem {
  index: number;
  start_ms: number;
  duration_ms: number;
  duration_sec: number;
  video_url: string;
  keyframe_url?: string | null;
}

export type AssetCategory = 'character' | 'scene' | 'source_video' | 'export' | 'general';

export interface NovelChapterMeta {
  index: number;
  title: string;
  char_count: number;
  preview?: string;
}

export interface ScriptShotItem {
  index: number;
  title: string;
  duration: number;
  camera?: string;
  visual_prompt: string;
  dialogue?: string;
}

export interface ScriptCharacterItem {
  name: string;
  visual: string;
}

export interface ScriptSceneItem {
  name: string;
  visual: string;
}

export interface ArtSliceItem {
  index: number;
  url: string;
  filename: string;
  width: number;
  height: number;
  asset_id?: string;
}

export interface WorkflowNodeData extends Record<string, unknown> {
  kind: NodeKind;
  title: string;
  prompt?: string;
  textContent?: string;
  // Novel import & chapter selection (for 'text' node)
  novelId?: string;
  novelTitle?: string;
  novelChapters?: NovelChapterMeta[];
  selectedChapterIndex?: number;
  // AI Screenwriter / Storyboard (for 'write' node)
  writeMode?: 'script_storyboard' | 'free_write';
  scriptShotCount?: number;
  scriptShotDuration?: number;
  visualStyle?: string;
  episodeTitle?: string;
  styleNote?: string;
  scriptCharacters?: ScriptCharacterItem[];
  scriptScenes?: ScriptSceneItem[];
  scriptShots?: ScriptShotItem[];
  // Asset semantic role (for 'asset' node: keeps @Image1=character, @Image2=scene)
  assetCategory?: AssetCategory;
  model?: string;          // e.g. 'auto', 'muse-spark', 'muse-image-2.0', 'muse-video-2.0', or provider id
  accountId?: string;      // 'auto' or specific muse account id
  accountLabel?: string;
  aspectRatio?: 'auto' | '9:16' | '16:9' | '1:1' | '3:4' | '4:3' | '21:9';
  duration?: number;       // 4-30 seconds for video
  autoDuration?: boolean;  // automatically match upstream source/split duration (4-15s)
  autoPrompt?: boolean;    // automatically inspect source video + character photo before running
  autoPromptSignature?: string; // media fingerprint of the last auto-matched prompt (prevents redundant LLM calls on retry)
  swapScope?: 'full' | 'face_only'; // 'full' replaces face+outfit; 'face_only' swaps face only & keeps original video outfit/body
  candidateCount?: number; // 1-4 candidates for image node
  videoMode?: 'auto' | 'edit' | 'extend';
  stitchMode?: 'concat_normalize' | 'zip_only';
  // Split & Viral Remake parameters
  splitMode?: 'segment' | 'scene';
  segmentSeconds?: number;
  sceneThreshold?: number;
  stripAudio?: boolean;
  chainTailFrames?: boolean; // when expanding split shots, chain shot N tail frame -> shot N+1 for smooth continuity
  stripRefAudio?: boolean;
  segmentIndex?: number;
  trimToSourceDuration?: boolean;
  restoreOriginalAudio?: boolean;
  seamBlendSec?: number;   // subtle xfade transition duration at seams (e.g. 0, 0.15, 0.25)
  tailFrameUrl?: string;
  shots?: VideoShotItem[];
  extractedAudioUrl?: string;
  detectedAspectRatio?: string;
  totalDurationMs?: number;
  sourceDurationMs?: number;
  audioUrl?: string;
  spaceHtml?: string;
  spaceUrl?: string;
  // Panoramic Art Slicer parameters (for 'slice' node)
  sliceMode?: 'local_only' | 'muse_panorama';
  sliceLayout?: 'horizontal_2' | 'horizontal_3' | 'horizontal_4' | 'horizontal_5' | 'grid_3x3';
  panelAspect?: 'auto' | '9:19' | '9:16' | '3:4' | '4:5' | '1:1';
  gutterPct?: number;
  hdUpscale?: boolean;
  artStyle?: 'dark_fantasy' | 'outpaint_keep' | 'cinema_film' | 'guofeng_scroll' | 'cyber_mural' | 'custom';
  slices?: ArtSliceItem[];
  fullImageUrl?: string;
  // Runtime visual state
  status: NodeRuntimeStatus;
  progress?: number;
  statusMessage?: string;
  queueReason?: string;
  error?: string;
  previewUrl?: string;
  candidates?: MediaCandidate[];
  selectedCandidateId?: string;
  outputText?: string;
  outputVideoUrl?: string;
  exportZipUrl?: string;
  exportVideoUrl?: string;
  assetId?: string;
  groupColor?: string;
}

export interface CanvasProject {
  id: string;
  name: string;
  template_type: string;
  current_version: number;
  graph_json: {
    nodes: any[];
    edges: any[];
    viewport?: { x: number; y: number; zoom: number };
  };
  updated_at: string;
  created_at: string;
}

export interface WorkflowRunState {
  id: string;
  project_id: string;
  status: 'idle' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  mode: 'mock' | 'muse2api';
  completed_nodes: number;
  total_nodes: number;
  active_node_id?: string | null;
  active_node_title?: string | null;
  active_message?: string | null;
  waiting_approval_node_id?: string | null;
  started_at?: string;
  finished_at?: string | null;
}

export interface MuseAccount {
  id: string;
  label: string;
  enabled: boolean;
  ok: boolean | null;
  note?: string;
  expires_at?: number;
  session_expires_at?: number;
  one_tap_ready?: boolean;
  video_24h_count?: number;
  video_cooldown_until?: number;
  busy?: boolean;
  proxy?: {
    server?: string;
    username?: string;
    has_password?: boolean;
  } | null;
  proxy_status?: {
    proxy_reachable?: boolean;
    exit_ip?: string;
    session_ok?: boolean;
  } | null;
  quota?: Record<string, any> | null;
}

export interface ExternalProvider {
  id: string;
  name: string;
  kind: 'openai_compat';
  base_url: string;
  api_key_masked: string;
  models: string[];
  enabled: boolean;
}

export interface PoolConfig {
  mode: 'mock' | 'muse2api';
  mock_account_count: number;
  muse2api_base_url: string;
  muse2api_api_key_set: boolean;
  muse2api_connected: boolean;
  muse2api_concurrency: number;
  vision_model?: string;
  muse2api_version?: string;
  muse2api_error?: string | null;
  ffmpeg_available: boolean;
  ffmpeg_path?: string | null;
  app_version?: string;
  app_commit?: string;
  accounts: MuseAccount[];
  external_providers: ExternalProvider[];
}

export interface AssetItem {
  id: string;
  project_id?: string | null;
  kind: 'image' | 'video' | 'audio' | 'export' | 'text';
  category?: AssetCategory;
  label?: string | null;
  filename: string;
  url: string;
  thumbnail_url?: string | null;
  source_node_id?: string | null;
  size_bytes: number;
  created_at: string;
  aspect_ratio?: string | null;
  duration_ms?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface TaskRecord {
  id: string;
  run_id: string;
  project_id: string;
  project_name?: string;
  node_id: string;
  node_title: string;
  node_kind: NodeKind;
  status: NodeRuntimeStatus;
  account_id?: string | null;
  account_label?: string | null;
  status_message?: string | null;
  queue_reason?: string | null;
  error?: string | null;
  progress: number;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at: string;
}

export type ActivePage = 'canvas' | 'apps' | 'projects' | 'pool' | 'assets' | 'tasks';
