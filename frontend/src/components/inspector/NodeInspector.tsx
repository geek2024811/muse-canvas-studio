import { useRef, useState } from 'react';
import {
  CheckCircle2,
  Crop,
  Download,
  ExternalLink,
  FolderOpen,
  Link2,
  Loader2,
  Play,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { NODE_CATALOG_MAP } from '../../templates/workflows';
import { useAppStore } from '../../stores/appStore';

const ASPECT_RATIOS = ['auto', '9:16', '16:9', '1:1', '3:4', '4:3', '21:9'] as const;
const PROMPT_PRESETS_KEY = 'muse_canvas_custom_prompt_presets_v1';

interface PromptPreset {
  id: string;
  label: string;
  text: string;
}

function loadPromptPresets(): PromptPreset[] {
  try {
    const raw = localStorage.getItem(PROMPT_PRESETS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function NodeInspector() {
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const nodes = useAppStore((s) => s.nodes);
  const edges = useAppStore((s) => s.edges);
  const setInspectorOpen = useAppStore((s) => s.setInspectorOpen);
  const updateNodeData = useAppStore((s) => s.updateNodeData);
  const deleteNode = useAppStore((s) => s.deleteNode);
  const startWorkflowRun = useAppStore((s) => s.startWorkflowRun);
  const approvePick = useAppStore((s) => s.approvePick);
  const expandSplitShots = useAppStore((s) => s.expandSplitShots);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const poolConfig = useAppStore((s) => s.poolConfig);
  const assets = useAppStore((s) => s.assets);
  const pushToast = useAppStore((s) => s.pushToast);
  const refreshAssets = useAppStore((s) => s.refreshAssets);

  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [matchingPrompt, setMatchingPrompt] = useState(false);
  const [croppingFace, setCroppingFace] = useState(false);
  const [enhancingPortrait, setEnhancingPortrait] = useState(false);
  const [shareLinkInput, setShareLinkInput] = useState('');
  const [importingLink, setImportingLink] = useState(false);
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<'image' | 'video' | 'all'>('image');
  const [presets, setPresets] = useState<PromptPreset[]>(() => loadPromptPresets());
  const [showAddPreset, setShowAddPreset] = useState(false);
  const [presetLabel, setPresetLabel] = useState('');
  const [presetText, setPresetText] = useState('');

  const persistPresets = (next: PromptPreset[]) => {
    setPresets(next);
    try {
      localStorage.setItem(PROMPT_PRESETS_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
  };

  if (!inspectorOpen || !selectedNodeId) return null;
  const node = nodes.find((n) => n.id === selectedNodeId);
  if (!node) return null;

  const data = node.data;
  const spec = NODE_CATALOG_MAP[data.kind] || NODE_CATALOG_MAP.text;
  const museAccounts = poolConfig?.accounts || [];
  const externalProviders = poolConfig?.external_providers || [];

  const handleUpload = async (file: File) => {
    setUploading(true);
    try {
      const uploaded = await api.uploadAsset(file, currentProjectId || undefined, node.id);
      updateNodeData(node.id, {
        previewUrl: uploaded.kind === 'image' ? uploaded.url : uploaded.thumbnail_url || undefined,
        outputVideoUrl: uploaded.kind === 'video' ? uploaded.url : undefined,
        audioUrl: uploaded.kind === 'audio' ? uploaded.url : undefined,
        assetId: uploaded.id,
        detectedAspectRatio: uploaded.aspect_ratio || undefined,
        totalDurationMs: uploaded.duration_ms || undefined,
        status: 'completed',
        statusMessage: `已上传素材：${uploaded.filename}${uploaded.aspect_ratio ? ` (${uploaded.aspect_ratio}${uploaded.duration_ms ? ` · ${(uploaded.duration_ms / 1000).toFixed(1)}s` : ''})` : ''}`,
      });
      await refreshAssets();
      pushToast(`已上传素材「${uploaded.filename}」`, 'success');
    } catch (err: any) {
      pushToast(`上传失败：${err?.message}`, 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleImportLink = async () => {
    const raw = shareLinkInput.trim();
    if (!raw) return;
    setImportingLink(true);
    try {
      const imported = await api.importAssetFromUrl(raw, currentProjectId || undefined, node.id);
      const durLabel = imported.duration_ms ? ` · ${(imported.duration_ms / 1000).toFixed(1)}s` : '';
      const arLabel = imported.aspect_ratio ? ` · ${imported.aspect_ratio}` : '';
      updateNodeData(node.id, {
        previewUrl: imported.kind === 'image' ? imported.url : imported.thumbnail_url || undefined,
        outputVideoUrl: imported.kind === 'video' ? imported.url : undefined,
        audioUrl: imported.kind === 'audio' ? imported.url : undefined,
        assetId: imported.id,
        detectedAspectRatio: imported.aspect_ratio || undefined,
        totalDurationMs: imported.duration_ms || undefined,
        status: 'completed',
        statusMessage: `已提取${imported.platform === 'douyin' ? '抖音无水印' : '链接'}素材：${imported.title || imported.filename}${arLabel}${durLabel}`,
      });
      setShareLinkInput('');
      await refreshAssets();
      pushToast(
        `已成功提取「${imported.title || imported.filename}」${arLabel}${durLabel}`,
        'success',
      );
    } catch (err: any) {
      pushToast(`链接提取失败：${err?.message}`, 'error');
    } finally {
      setImportingLink(false);
    }
  };

  const openSpaceIsolated = () => {
    if (!data.spaceHtml) return;
    const blob = new Blob([data.spaceHtml], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-slate-200/90 bg-white shadow-xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <span className={`rounded-md px-2 py-0.5 text-[12px] font-semibold ${spec.tagClass}`}>
            {spec.shortTag}
          </span>
          <span className="text-[15px] font-bold text-slate-800">节点属性</span>
        </div>
        <div className="flex items-center gap-1.5">
          {data.kind !== 'group' && (
            <button
              type="button"
              onClick={() => startWorkflowRun(node.id, true)}
              title="仅重跑当前节点（自动复用已完成的上游素材与镜头，不重跑已成功节点）"
              className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-[12.5px] font-semibold text-blue-600 hover:bg-blue-100"
            >
              <Play className="h-3.5 w-3.5 fill-current" /> 运行此路
            </button>
          )}
          <button
            type="button"
            onClick={() => deleteNode(node.id)}
            title="删除节点"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setInspectorOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[13.5px]">
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">节点标题</label>
          <input
            value={data.title}
            onChange={(e) => updateNodeData(node.id, { title: e.target.value })}
            className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-[13.5px] text-slate-800 outline-none focus:border-blue-400"
          />
        </div>

        {/* Text node */}
        {data.kind === 'text' && (
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
              脚本 / 人设与场景内容
            </label>
            <textarea
              rows={7}
              value={data.textContent || ''}
              onChange={(e) => updateNodeData(node.id, { textContent: e.target.value })}
              placeholder="输入创意脚本、人物设定、服装与镜头要求..."
              className="w-full rounded-xl border border-slate-200 p-3.5 text-[13.5px] leading-relaxed text-slate-800 outline-none focus:border-blue-400"
            />
          </div>
        )}

        {/* Asset upload node */}
        {data.kind === 'asset' && (
          <div className="space-y-2.5">
            <label className="block text-[13px] font-semibold text-slate-600">上传本地参考素材</label>
            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*,audio/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleUpload(file);
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                setDropActive(true);
              }}
              onDragLeave={() => setDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDropActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) handleUpload(file);
              }}
              className={`flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed py-6 text-[13.5px] font-medium transition ${
                dropActive
                  ? 'border-blue-500 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-blue-400 hover:bg-blue-50/40 hover:text-blue-700'
              }`}
            >
              <Upload className="h-5 w-5" />
              <span>
                {uploading
                  ? '上传处理中...'
                  : dropActive
                    ? '松开鼠标立即上传'
                    : '点击选择 或 直接拖入图片 / 视频 / 音频'}
              </span>
            </button>

            {/* Pick directly from existing Asset Library */}
            {(() => {
              const isPortraitNode =
                (Boolean(data.previewUrl) && !data.outputVideoUrl) ||
                (!data.outputVideoUrl &&
                  /(?:定妆|锚点图|主角图|人像|参考图(?!\s*\/\s*素材))/.test(data.title || ''));
              const cleanLib = assets.filter(
                (a) =>
                  (a.kind === 'image' || a.kind === 'video') &&
                  !a.filename.startsWith('split_') &&
                  !a.filename.startsWith('keyframe_') &&
                  !a.filename.startsWith('mock_'),
              );
              const visibleLib = cleanLib.filter((a) =>
                libraryFilter === 'all' ? true : a.kind === libraryFilter,
              );
              return (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      const next = !showLibraryPicker;
                      setShowLibraryPicker(next);
                      if (next) {
                        setLibraryFilter(isPortraitNode ? 'image' : 'video');
                        refreshAssets();
                      }
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2 text-[13px] font-semibold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50/40 hover:text-blue-700"
                  >
                    <FolderOpen className="h-4 w-4 text-blue-600" />
                    {showLibraryPicker ? '收起素材库选择' : `从素材库直接选择 (${cleanLib.length})`}
                  </button>

                  {showLibraryPicker && (
                    <div className="space-y-2.5 rounded-xl border border-blue-200/80 bg-slate-50/80 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold text-slate-600">点击缩略图直接选用</span>
                        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11.5px]">
                          {(
                            [
                              ['image', '图片'],
                              ['video', '视频'],
                              ['all', '全部'],
                            ] as const
                          ).map(([k, lbl]) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setLibraryFilter(k)}
                              className={`rounded-md px-2 py-0.5 font-medium ${
                                libraryFilter === k
                                  ? 'bg-blue-600 text-white'
                                  : 'text-slate-500 hover:text-slate-800'
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                      {visibleLib.length === 0 ? (
                        <div className="py-5 text-center text-[12px] text-slate-400">
                          素材库暂无此类型素材，可切换上方「全部」或上传新文件
                        </div>
                      ) : (
                        <div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto pr-0.5">
                          {visibleLib.map((item) => {
                            const selected = data.assetId === item.id;
                            const thumb = item.kind === 'image' ? item.url : item.thumbnail_url;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => {
                                  updateNodeData(node.id, {
                                    previewUrl:
                                      item.kind === 'image' ? item.url : item.thumbnail_url || undefined,
                                    outputVideoUrl: item.kind === 'video' ? item.url : undefined,
                                    audioUrl: undefined,
                                    assetId: item.id,
                                    detectedAspectRatio: item.aspect_ratio || undefined,
                                    totalDurationMs: item.duration_ms || undefined,
                                    status: 'completed',
                                    statusMessage: `已从素材库选用：${item.filename}`,
                                  });
                                  setShowLibraryPicker(false);
                                  pushToast(`已从素材库选用「${item.filename}」`, 'success');
                                }}
                                title={item.filename}
                                className={`group relative overflow-hidden rounded-lg border-2 bg-slate-950 text-left transition ${
                                  selected
                                    ? 'border-blue-500 ring-2 ring-blue-200'
                                    : 'border-slate-200 hover:border-blue-400'
                                }`}
                              >
                                <div className="flex h-20 w-full items-center justify-center bg-slate-950">
                                  {thumb ? (
                                    <img
                                      src={thumb}
                                      alt={item.filename}
                                      className="h-full w-full object-contain"
                                    />
                                  ) : (
                                    <span className="text-[11px] text-slate-400">
                                      {item.kind === 'video' ? '视频' : '图片'}
                                    </span>
                                  )}
                                </div>
                                <span className="absolute left-1 top-1 rounded bg-slate-900/80 px-1 py-0.5 text-[10px] font-medium text-white">
                                  {item.kind === 'video' ? '视频' : '图'}
                                </span>
                                <div className="truncate bg-white px-1.5 py-1 text-[10.5px] font-medium text-slate-600">
                                  {item.filename.replace(/^up_(?:dy_)?[0-9a-f]+_/i, '')}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Douyin share text / Direct URL extractor (only shown for video / generic empty asset nodes, not portrait image nodes) */}
            {!(
              (data.previewUrl && !data.outputVideoUrl) ||
              (!data.outputVideoUrl && /(?:定妆|锚点图|主角图|人像|参考图(?!\s*\/\s*素材))/.test(data.title || ''))
            ) && (
              <div className="space-y-1.5 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3">
                <label className="flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-700">
                  <Link2 className="h-3.5 w-3.5 text-blue-600" /> 或直接粘贴抖音分享口令 / 视频链接
                </label>
                <div className="flex gap-1.5">
                  <input
                    value={shareLinkInput}
                    onChange={(e) => setShareLinkInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleImportLink();
                    }}
                    placeholder="粘贴整段抖音分享文字或 https://v.douyin.com/..."
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] text-slate-800 outline-none focus:border-blue-400"
                  />
                  <button
                    type="button"
                    disabled={importingLink || !shareLinkInput.trim()}
                    onClick={handleImportLink}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-[12.5px] font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
                  >
                    {importingLink ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {importingLink ? '提取中' : '提取'}
                  </button>
                </div>
                <p className="text-[11.5px] text-slate-400">
                  自动去除抖音分享文案中的杂字并拉取无水印 MP4（免手机录屏、无状态栏）
                </p>
              </div>
            )}
            {data.outputVideoUrl ? (
              <video
                src={data.outputVideoUrl}
                controls
                className="max-h-56 w-full rounded-xl border border-slate-200 bg-slate-950"
              />
            ) : (
              data.previewUrl && (
                <div className="space-y-2">
                  <img
                    src={data.previewUrl}
                    alt="参考图"
                    className="max-h-56 w-full rounded-xl border border-slate-200 bg-slate-950 object-contain"
                  />
                  {data.assetId && (
                    <div className="space-y-1.5">
                      <button
                        type="button"
                        disabled={enhancingPortrait || croppingFace}
                        onClick={async () => {
                          setEnhancingPortrait(true);
                          try {
                            const hs = await api.enhancePortraitWithMuse(data.assetId!, '9:16');
                            updateNodeData(node.id, {
                              previewUrl: hs.url,
                              assetId: hs.id,
                              detectedAspectRatio: hs.aspect_ratio || '9:16',
                              statusMessage: `已由 Muse AI 精修为标准竖屏正脸定妆照 (${hs.width || 0}×${hs.height || 0})`,
                            });
                            await refreshAssets();
                            pushToast('Muse AI 已生成高清竖屏标准正脸定妆照（原图仍保留在素材库）', 'success');
                          } catch (err: any) {
                            pushToast(`Muse 定妆精修失败：${err?.message}`, 'error');
                          } finally {
                            setEnhancingPortrait(false);
                          }
                        }}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2 text-[13px] font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
                        title="把横屏、侧脸、模糊或构图不佳的照片发给 Muse Image 2.0，精修出一张干净的竖屏正面定妆特写照"
                      >
                        {enhancingPortrait ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Sparkles className="h-4 w-4" />
                        )}
                        {enhancingPortrait ? 'Muse 正在精修标准定妆照 (~30s)...' : 'Muse AI 精修竖屏标准正脸照'}
                      </button>
                      <button
                        type="button"
                        disabled={croppingFace || enhancingPortrait}
                        onClick={async () => {
                          setCroppingFace(true);
                          try {
                            const hs = await api.extractHeadshot(data.assetId!);
                            updateNodeData(node.id, {
                              previewUrl: hs.url,
                              assetId: hs.id,
                              detectedAspectRatio: hs.aspect_ratio || '3:4',
                              statusMessage: `已本地居中裁切竖屏特写 (${hs.width}×${hs.height})`,
                            });
                            await refreshAssets();
                            pushToast('已本地无损裁出竖屏特写（0 消耗，原图保留在素材库）', 'success');
                          } catch (err: any) {
                            pushToast(`裁切失败：${err?.message}`, 'error');
                          } finally {
                            setCroppingFace(false);
                          }
                        }}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 py-1.5 text-[12.5px] font-medium text-slate-600 transition hover:bg-slate-100 disabled:opacity-50"
                      >
                        {croppingFace ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Crop className="h-3.5 w-3.5" />
                        )}
                        {croppingFace ? '裁切中...' : '本地快速居中裁竖屏（0 消耗 · 纯原图像素）'}
                      </button>
                    </div>
                  )}
                </div>
              )
            )}
          </div>
        )}

        {/* Split node settings */}
        {data.kind === 'split' && (
          <div className="space-y-3.5 rounded-xl border border-teal-100 bg-teal-50/40 p-3.5">
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-700">拆镜 / 切段策略</label>
              <select
                value={data.splitMode || 'segment'}
                onChange={(e) => updateNodeData(node.id, { splitMode: e.target.value as any })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] outline-none focus:border-teal-400"
              >
                <option value="segment">路线一：按黄金时长切段（10–15s，≤单段则整片直出）</option>
                <option value="scene">路线二：按场景转场自动拆镜抽首帧（锁机位重绘）</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-[12.5px] font-semibold text-slate-600">
                  单段目标秒数 (4-28s)
                </label>
                <input
                  type="number"
                  min={4}
                  max={28}
                  value={data.segmentSeconds || 10}
                  onChange={(e) =>
                    updateNodeData(node.id, {
                      segmentSeconds: Math.max(4, Math.min(28, Number(e.target.value) || 10)),
                    })
                  }
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px]"
                />
              </div>
              {data.splitMode === 'scene' && (
                <div>
                  <label className="mb-1 block text-[12.5px] font-semibold text-slate-600">
                    切镜灵敏度 (0.1-0.5)
                  </label>
                  <input
                    type="number"
                    step={0.05}
                    min={0.1}
                    max={0.5}
                    value={data.sceneThreshold ?? 0.25}
                    onChange={(e) =>
                      updateNodeData(node.id, { sceneThreshold: Number(e.target.value) || 0.25 })
                    }
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px]"
                  />
                </div>
              )}
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-700">
              <input
                type="checkbox"
                checked={data.stripAudio ?? true}
                onChange={(e) => updateNodeData(node.id, { stripAudio: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-teal-600"
              />
              <span>输出静音参考片段（防串音，同时保留原声轨供导出回填）</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-teal-800">
              <input
                type="checkbox"
                checked={Boolean(data.chainTailFrames)}
                onChange={(e) => updateNodeData(node.id, { chainTailFrames: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-teal-600"
              />
              <span>展开时启用「尾帧接力」（上一段尾帧作为下一段衔接锚点，画面更连贯但需顺序生成）</span>
            </label>

            {data.shots && data.shots.length > 0 && (
              <div className="space-y-2 border-t border-teal-100 pt-3">
                <div className="text-[12.5px] font-semibold text-teal-800">
                  已拆出 {data.shots.length} 段（一键在画布生成多账号并行下游节点）：
                </div>
                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    onClick={() => expandSplitShots(node.id, 'route1_edit')}
                    className="rounded-xl bg-teal-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-teal-700"
                  >
                    一键展开路线一（{data.shots.length} 路并行视频直换主角）
                  </button>
                  <button
                    type="button"
                    onClick={() => expandSplitShots(node.id, 'route2_i2v')}
                    className="rounded-xl border border-teal-300 bg-white px-3 py-2 text-[13px] font-semibold text-teal-700 hover:bg-teal-50"
                  >
                    一键展开路线二（{data.shots.length} 组重绘首帧 → 选图 → 图生视频）
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Prompt editor */}
        {['write', 'image', 'video', 'space', 'export'].includes(data.kind) && (
          <div className="space-y-2.5">
            {(data.kind === 'video' || data.kind === 'image') && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[12.5px] font-semibold text-slate-600">人物替换范围</label>
                  {nodes.filter((n) => n.data.kind === data.kind).length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        const scope = data.swapScope || 'full';
                        nodes
                          .filter((n) => n.data.kind === data.kind && n.id !== node.id)
                          .forEach((other) => {
                            updateNodeData(other.id, {
                              swapScope: scope,
                              prompt: data.prompt,
                              autoPrompt: data.autoPrompt,
                            });
                          });
                        pushToast('已将当前替换模式与提示词同步到全部同类型镜头', 'success');
                      }}
                      className="text-[11.5px] font-semibold text-blue-600 hover:underline"
                    >
                      同步到全部镜头
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['face_only', '仅换脸 (留原穿搭身材)'],
                      ['full', '整人替换 (连衣服一起换)'],
                    ] as const
                  ).map(([val, lbl]) => {
                    const active = (data.swapScope || 'full') === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => {
                          const nextPrompt =
                            data.kind === 'video'
                              ? val === 'face_only'
                                ? '@Video1 是输入视频。仅将 @Video1 中出镜人物的人脸五官、妆容与神态完整替换为 @Image1 中的新主角（严格还原 @Image1 的五官脸型，严禁把 @Image1 里的衣服带入画面）；完整保留 @Video1 原有的服装穿搭、身材轮廓、手部动作、镜头角度与背景环境不变；彻底清除手机状态栏、水印和字幕。'
                                : '@Video1 是输入视频。将 @Video1 中出镜人物完整替换为 @Image1 中的新主角（严格换成 @Image1 的五官脸型、发型与服装款式，严禁保留原人物的脸和旧衣服）；保留 @Video1 的镜头角度、动作节奏与背景环境；彻底清除手机状态栏、水印和字幕。'
                              : val === 'face_only'
                                ? '@Image1 是原视频分镜首帧，@Image2 是新主角参考照。仅将 @Image1 中人物的人脸五官与妆容替换为 @Image2 新主角（严禁把 @Image2 的衣服带入画面），完整保留 @Image1 原有服装穿搭、身材姿态、构图与背景不变，升级高清电影质感。'
                                : '@Image1 是原视频分镜首帧，@Image2 是新主角参考照。严格保持 @Image1 的镜头构图、景别与人物动作姿态，将人物完整替换为 @Image2 的新主角（采用 @Image2 的五官、发型与服装），升级高清电影质感并去除水印。';
                          updateNodeData(node.id, {
                            swapScope: val,
                            prompt: nextPrompt,
                            autoPrompt: true,
                          });
                        }}
                        className={`rounded-xl border px-2.5 py-2 text-[12px] font-semibold transition ${
                          active
                            ? 'border-blue-500 bg-blue-50 text-blue-700 shadow-2xs'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <label className="block text-[13px] font-semibold text-slate-600">
                {data.kind === 'export' ? '导出备注' : '生成提示词（支持 @Video1 / @Image1）'}
              </label>
              {(data.kind === 'video' || data.kind === 'image') && currentProjectId && (
                <button
                  type="button"
                  disabled={matchingPrompt}
                  onClick={async () => {
                    setMatchingPrompt(true);
                    try {
                      const res = await api.autoMatchPrompt(currentProjectId, node.id, { nodes, edges });
                      updateNodeData(node.id, {
                        prompt: res.prompt,
                        autoPrompt: false,
                      });
                      pushToast(
                        res.auto_matched
                          ? `已由 ${res.source} 看图生成专属提示词！不合适可直接在下方修改`
                          : res.error
                            ? `视觉分析暂不可用（${res.error}），已填入通用换角模板`
                            : '已填入通用换角模板提示词，可直接按需修改',
                        res.auto_matched ? 'success' : 'info',
                      );
                    } catch (err: any) {
                      pushToast(`自动匹配提示词失败：${err?.message}`, 'error');
                    } finally {
                      setMatchingPrompt(false);
                    }
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1 text-[12px] font-semibold text-violet-700 transition hover:bg-violet-100 disabled:opacity-50"
                  title="用 Muse Spark 自动看原视频截图和新主角照，生成专属提示词供你先看一眼再决定改不改"
                >
                  {matchingPrompt ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {matchingPrompt ? '看图分析中...' : 'AI 看图自动匹配'}
                </button>
              )}
            </div>
            <textarea
              rows={5}
              value={data.prompt || ''}
              onChange={(e) =>
                updateNodeData(node.id, {
                  prompt: e.target.value,
                  ...(data.autoPrompt ? { autoPrompt: false } : {}),
                })
              }
              className="w-full rounded-xl border border-slate-200 p-3.5 text-[13.5px] leading-relaxed text-slate-800 outline-none focus:border-blue-400"
            />
            {(data.kind === 'video' || data.kind === 'image') && (
              <>
                <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-violet-100 bg-violet-50/50 px-3 py-2 text-[12.5px] text-violet-800">
                  <span className="flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      checked={Boolean(data.autoPrompt)}
                      onChange={(e) => updateNodeData(node.id, { autoPrompt: e.target.checked })}
                      className="h-4 w-4 rounded border-slate-300 text-violet-600"
                    />
                    <span>运行时自动看图匹配专属提示词</span>
                  </span>
                  <span className="shrink-0 text-[11.5px] text-violet-500">
                    {data.autoPrompt ? '换素材自动更新' : '已锁定手改内容'}
                  </span>
                </label>

                {/* User-managed custom prompt snippet presets */}
                <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/60 p-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-slate-600">
                      我的常用提示词预设（点击一键追加）
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddPreset((v) => !v)}
                      className="inline-flex items-center gap-0.5 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11.5px] font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-600"
                    >
                      <Plus className="h-3 w-3" /> {showAddPreset ? '收起' : '新增预设'}
                    </button>
                  </div>

                  {showAddPreset && (
                    <div className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5">
                      <input
                        value={presetLabel}
                        onChange={(e) => setPresetLabel(e.target.value)}
                        placeholder="预设简称（如：棚拍质感 / 胶片暖光）"
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-blue-400"
                      />
                      <textarea
                        rows={2}
                        value={presetText}
                        onChange={(e) => setPresetText(e.target.value)}
                        placeholder="输入你常用的风格、光影或场景补充词..."
                        className="w-full rounded-lg border border-slate-200 p-2 text-[12px] outline-none focus:border-blue-400"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowAddPreset(false)}
                          className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11.5px] text-slate-500 hover:bg-slate-50"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const lbl = presetLabel.trim();
                            const txt = presetText.trim();
                            if (!lbl || !txt) {
                              pushToast('请填写预设简称和提示词内容', 'error');
                              return;
                            }
                            const next: PromptPreset[] = [
                              ...presets,
                              { id: `pr_${Date.now().toString(36)}`, label: lbl, text: txt },
                            ];
                            persistPresets(next);
                            setPresetLabel('');
                            setPresetText('');
                            setShowAddPreset(false);
                            pushToast(`已保存预设「${lbl}」`, 'success');
                          }}
                          className="rounded-lg bg-blue-600 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-blue-700"
                        >
                          保存预设
                        </button>
                      </div>
                    </div>
                  )}

                  {presets.length === 0 ? (
                    <div className="text-[11.5px] text-slate-400">
                      暂无自定义预设，点右上角「新增预设」保存你的常用风格短语后可一键点选追加。
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {presets.map((pr) => (
                        <span
                          key={pr.id}
                          className="inline-flex items-center overflow-hidden rounded-lg border border-slate-200 bg-white text-[12px] shadow-2xs"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const cur = (data.prompt || '').trim();
                              if (cur.includes(pr.text)) {
                                pushToast(`当前提示词已包含「${pr.label}」`, 'info');
                                return;
                              }
                              const sep = cur && !/[。；;.!?]$/.test(cur) ? '；' : cur ? ' ' : '';
                              updateNodeData(node.id, {
                                prompt: `${cur}${sep}${pr.text}`,
                                autoPrompt: false,
                              });
                              pushToast(`已追加预设「${pr.label}」`, 'success');
                            }}
                            title={pr.text}
                            className="px-2.5 py-1 font-medium text-slate-700 hover:bg-blue-50 hover:text-blue-700"
                          >
                            + {pr.label}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              persistPresets(presets.filter((x) => x.id !== pr.id));
                            }}
                            title="删除该预设"
                            className="border-l border-slate-100 px-1.5 py-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Image params */}
        {data.kind === 'image' && (
          <div className="grid grid-cols-3 gap-2.5">
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">输出画幅</label>
              <select
                value={data.aspectRatio || 'auto'}
                onChange={(e) => updateNodeData(node.id, { aspectRatio: e.target.value as any })}
                className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] outline-none focus:border-blue-400"
              >
                {ASPECT_RATIOS.map((r) => (
                  <option key={r} value={r}>
                    {r === 'auto' ? '自动匹配原素材' : r}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">候选数</label>
              <select
                value={data.candidateCount || 2}
                onChange={(e) =>
                  updateNodeData(node.id, { candidateCount: Number(e.target.value) })
                }
                className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] outline-none focus:border-blue-400"
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} 张
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">取拆镜帧</label>
              <select
                value={data.segmentIndex || 0}
                onChange={(e) => updateNodeData(node.id, { segmentIndex: Number(e.target.value) })}
                className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] outline-none focus:border-blue-400"
              >
                <option value={0}>不指定</option>
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    第 {n} 镜
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Video params */}
        {data.kind === 'video' && (
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">画幅</label>
                <select
                  value={data.aspectRatio || 'auto'}
                  onChange={(e) => updateNodeData(node.id, { aspectRatio: e.target.value as any })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] outline-none focus:border-blue-400"
                >
                  {ASPECT_RATIOS.map((r) => (
                    <option key={r} value={r}>
                      {r === 'auto' ? '自动匹配' : r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">时长 (秒)</label>
                <input
                  type="number"
                  min={4}
                  max={30}
                  disabled={Boolean(data.autoDuration)}
                  value={data.duration || 6}
                  onChange={(e) =>
                    updateNodeData(node.id, {
                      duration: Math.max(4, Math.min(30, Number(e.target.value) || 6)),
                    })
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-[13px] outline-none focus:border-blue-400 disabled:bg-slate-100 disabled:text-slate-400"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">模式</label>
                <select
                  value={data.videoMode || 'auto'}
                  onChange={(e) => updateNodeData(node.id, { videoMode: e.target.value as any })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-[13px] outline-none focus:border-blue-400"
                >
                  <option value="auto">智能生成</option>
                  <option value="edit">编辑换角 (edit)</option>
                  <option value="extend">续拍结尾 (extend)</option>
                </select>
              </div>
            </div>
            <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/50 px-3 py-2 text-[12.5px] font-medium text-blue-800">
              <input
                type="checkbox"
                checked={Boolean(data.autoDuration)}
                onChange={(e) => updateNodeData(node.id, { autoDuration: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span>自适应原素材 / 拆镜片段时长（推荐，自动对齐 4–15 秒，避免短片硬拉长）</span>
            </label>
            <div className="grid grid-cols-2 items-center gap-2.5">
              <div>
                <label className="mb-1 block text-[12.5px] font-semibold text-slate-600">
                  绑定拆镜段号 (@Video1)
                </label>
                <select
                  value={data.segmentIndex || 0}
                  onChange={(e) => updateNodeData(node.id, { segmentIndex: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[13px]"
                >
                  <option value={0}>自动 / 整条原视频</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      拆镜第 {n} 段
                    </option>
                  ))}
                </select>
              </div>
              <label className="mt-4 flex cursor-pointer items-center gap-2 text-[12.5px] text-slate-600">
                <input
                  type="checkbox"
                  checked={Boolean(data.stripRefAudio)}
                  onChange={(e) => updateNodeData(node.id, { stripRefAudio: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                <span>直发原片时自动静音</span>
              </label>
            </div>
          </div>
        )}

        {/* Model & Muse Account Selector */}
        {['write', 'image', 'video'].includes(data.kind) && (
          <div className="space-y-3.5 rounded-xl border border-slate-100 bg-slate-50/70 p-3.5">
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                模型路由（能力池）
              </label>
              <select
                value={data.model || 'auto'}
                onChange={(e) => updateNodeData(node.id, { model: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] outline-none focus:border-blue-400"
              >
                <option value="auto">自动分配模型（默认 Muse 通道）</option>
                {data.kind === 'write' && <option value="muse-spark">Muse Spark（muse2api）</option>}
                {data.kind === 'image' && (
                  <option value="muse-image-2.0">Muse Image 2.0（muse2api）</option>
                )}
                {data.kind === 'video' && (
                  <option value="muse-video-2.0">Muse Video 2.0（muse2api）</option>
                )}
                {data.kind === 'write' &&
                  externalProviders.map((p) =>
                    p.models.map((m) => (
                      <option key={`${p.id}:${m}`} value={`provider:${p.id}:${m}`}>
                        {p.name} · {m}
                      </option>
                    )),
                  )}
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                Muse 多账号分配策略
              </label>
              <select
                value={data.accountId || 'auto'}
                onChange={(e) => updateNodeData(node.id, { accountId: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] outline-none focus:border-blue-400"
              >
                <option value="auto">自动池轮转（多账号并行 + 冷却换号）</option>
                {museAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    固定账号：{acc.label || acc.id} {acc.ok === false ? '(异常)' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Pick Confirmation inline candidates */}
        {data.kind === 'pick' && data.candidates && data.candidates.length > 0 && (
          <div className="space-y-2.5">
            <div className="text-[13px] font-semibold text-slate-600">
              上游候选图（点击锁定并放行下游）
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {data.candidates.map((cand, idx) => {
                const isChosen = data.selectedCandidateId === cand.id;
                return (
                  <button
                    key={cand.id}
                    type="button"
                    onClick={() => approvePick(node.id, cand.id)}
                    className={`group relative overflow-hidden rounded-xl border-2 text-left transition ${
                      isChosen
                        ? 'border-emerald-500 ring-2 ring-emerald-200'
                        : 'border-slate-200 hover:border-pink-400'
                    }`}
                  >
                    <img
                      src={cand.url}
                      alt={cand.label || `候选 ${idx + 1}`}
                      className="h-36 w-full object-cover"
                    />
                    <div className="flex items-center justify-between bg-white px-2.5 py-1.5 text-[12px]">
                      <span className="font-medium text-slate-700">
                        {cand.label || `候选图 ${idx + 1}`}
                      </span>
                      {isChosen && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Write node output */}
        {data.kind === 'write' && data.outputText && (
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">生成结果</label>
            <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-[13.5px] leading-relaxed text-slate-700">
              {data.outputText}
            </div>
          </div>
        )}

        {/* Video node preview */}
        {data.kind === 'video' && data.outputVideoUrl && (
          <div className="space-y-2.5">
            <label className="block text-[13px] font-semibold text-slate-600">视频片段预览</label>
            <video
              src={data.outputVideoUrl}
              controls
              className="max-h-64 w-full rounded-xl bg-slate-950"
            />
            <a
              href={data.outputVideoUrl}
              download
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 py-2.5 text-[13.5px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" /> 下载该分镜 MP4
            </a>
          </div>
        )}

        {/* Muse Space Sandbox */}
        {data.kind === 'space' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <label className="text-[13px] font-semibold text-slate-600">静态沙箱预览</label>
              {data.spaceHtml && (
                <button
                  type="button"
                  onClick={openSpaceIsolated}
                  className="inline-flex items-center gap-1 text-[12.5px] font-medium text-purple-600 hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 隔离新标签打开
                </button>
              )}
            </div>
            {data.spaceHtml ? (
              <iframe
                title="Muse Space Sandbox"
                sandbox="allow-scripts"
                srcDoc={data.spaceHtml}
                className="h-60 w-full rounded-xl border border-purple-200 bg-white"
              />
            ) : (
              <div className="rounded-xl border border-dashed border-purple-200 bg-purple-50/40 p-4 text-[13px] leading-relaxed text-purple-700">
                运行画布后，节点会汇总上游文本与参考图生成静态 HTML 交互预览板（二期可接入账号原生 Muse Space CDP 同步）。
              </div>
            )}
          </div>
        )}

        {/* Export node output */}
        {data.kind === 'export' && (
          <div className="space-y-3">
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">导出方式</label>
              <select
                value={data.stitchMode || 'concat_normalize'}
                onChange={(e) => updateNodeData(node.id, { stitchMode: e.target.value as any })}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] outline-none focus:border-blue-400"
              >
                <option value="concat_normalize">FFmpeg 自动拼接成片 + 打包原件 ZIP</option>
                <option value="zip_only">仅打包全部原件（图片/视频/文稿）</option>
              </select>
            </div>
            <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50/70 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-700">
                <input
                  type="checkbox"
                  checked={Boolean(data.trimToSourceDuration)}
                  onChange={(e) =>
                    updateNodeData(node.id, { trimToSourceDuration: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                <span>卡拍裁切对齐原片每镜时长</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-700">
                <input
                  type="checkbox"
                  checked={Boolean(data.restoreOriginalAudio)}
                  onChange={(e) =>
                    updateNodeData(node.id, { restoreOriginalAudio: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-slate-300 text-emerald-600"
                />
                <span>回填原爆款音频 / BGM 音轨</span>
              </label>
              <div className="pt-1">
                <label className="mb-1 block text-[12.5px] font-semibold text-slate-600">
                  分段接缝平滑过渡（消除切段微跳变）
                </label>
                <select
                  value={String(data.seamBlendSec ?? 0.15)}
                  onChange={(e) => updateNodeData(node.id, { seamBlendSec: Number(e.target.value) })}
                  className="w-full rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-[13px] outline-none focus:border-emerald-400"
                >
                  <option value="0">直接卡拍硬切（0s）</option>
                  <option value="0.15">0.15s 轻柔微溶合（推荐 · 保持原声节奏）</option>
                  <option value="0.25">0.25s 平滑过渡</option>
                </select>
              </div>
            </div>
            {data.exportVideoUrl && (
              <div className="space-y-2.5">
                <video
                  src={data.exportVideoUrl}
                  controls
                  className="max-h-64 w-full rounded-xl bg-slate-950"
                />
                <div className="flex gap-2">
                  <a
                    href={data.exportVideoUrl}
                    download
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 py-2.5 text-[13.5px] font-semibold text-white hover:bg-emerald-600"
                  >
                    <Download className="h-4 w-4" /> 下载成片
                  </a>
                  {data.exportZipUrl && (
                    <a
                      href={data.exportZipUrl}
                      download
                      className="flex flex-1 items-center justify-center gap-1 rounded-xl border border-slate-200 py-2.5 text-[13.5px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      下载原件包
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
