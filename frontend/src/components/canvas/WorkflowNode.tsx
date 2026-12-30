import { memo, useState } from 'react';
import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import {
  CheckCircle2,
  ClipboardPaste,
  Download,
  ExternalLink,
  Film,
  Loader2,
  Sparkles,
  AlertCircle,
  Clock,
  Cpu,
  Upload,
} from 'lucide-react';
import { api } from '../../services/api';
import { NODE_CATALOG_MAP } from '../../templates/workflows';
import type { WorkflowNodeData } from '../../types/workflow';
import { useAppStore } from '../../stores/appStore';
import { readClipboardImage } from '../../utils/clipboard';

type WorkflowNodeProps = NodeProps<Node<WorkflowNodeData>>;

function statusBadge(status: WorkflowNodeData['status']) {
  switch (status) {
    case 'completed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[12px] font-medium text-emerald-600">
          已完成
        </span>
      );
    case 'running':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[12px] font-medium text-blue-600">
          <Loader2 className="h-3 w-3 animate-spin" />
          生成中
        </span>
      );
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[12px] font-medium text-blue-600">
          <Clock className="h-3 w-3" />
          排队中
        </span>
      );
    case 'waiting_approval':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-pink-50 px-2.5 py-0.5 text-[12px] font-semibold text-pink-600 animate-pulse">
          待选图
        </span>
      );
    case 'waiting_upstream':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[12px] font-medium text-slate-500">
          等待上游
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-0.5 text-[12px] font-medium text-rose-600">
          <AlertCircle className="h-3 w-3" />
          失败
        </span>
      );
    case 'cancelled':
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[12px] font-medium text-slate-500">
          已停止
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-50 px-2.5 py-0.5 text-[12px] font-medium text-slate-400">
          就绪
        </span>
      );
  }
}

export const WorkflowNode = memo(function WorkflowNode({ id, data, selected }: WorkflowNodeProps) {
  const setPickModalNodeId = useAppStore((s) => s.setPickModalNodeId);
  const selectNode = useAppStore((s) => s.selectNode);
  const expandSplitShots = useAppStore((s) => s.expandSplitShots);
  const expandScriptShots = useAppStore((s) => s.expandScriptShots);
  const updateNodeData = useAppStore((s) => s.updateNodeData);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const refreshAssets = useAppStore((s) => s.refreshAssets);
  const pushToast = useAppStore((s) => s.pushToast);
  const [dragOverFile, setDragOverFile] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [cardContextMenu, setCardContextMenu] = useState(false);
  const spec = NODE_CATALOG_MAP[data.kind] || NODE_CATALOG_MAP.text;

  const isAssetNode = data.kind === 'asset';

  const handlePasteIntoAssetCard = async () => {
    setCardContextMenu(false);
    const res = await readClipboardImage();
    if (res.error) {
      pushToast(res.error, 'info');
      return;
    }
    setUploadingFile(true);
    try {
      if (res.file) {
        const uploaded = await api.uploadAsset(
          res.file,
          currentProjectId || undefined,
          id,
          data.assetCategory,
        );
        updateNodeData(id, {
          previewUrl: uploaded.kind === 'image' ? uploaded.url : uploaded.thumbnail_url || undefined,
          outputVideoUrl: uploaded.kind === 'video' ? uploaded.url : undefined,
          audioUrl: uploaded.kind === 'audio' ? uploaded.url : undefined,
          assetId: uploaded.id,
          detectedAspectRatio: uploaded.aspect_ratio || undefined,
          totalDurationMs: uploaded.duration_ms || undefined,
          status: 'completed',
          statusMessage: `已粘贴素材：${uploaded.filename}`,
        });
        await refreshAssets();
        pushToast(`已粘贴图片到「${data.title}」`, 'success');
      } else if (res.imageUrl) {
        const imported = await api.importAssetFromUrl(res.imageUrl, currentProjectId || undefined, id);
        updateNodeData(id, {
          previewUrl: imported.kind === 'image' ? imported.url : imported.thumbnail_url || undefined,
          outputVideoUrl: imported.kind === 'video' ? imported.url : undefined,
          assetId: imported.id,
          detectedAspectRatio: imported.aspect_ratio || undefined,
          totalDurationMs: imported.duration_ms || undefined,
          status: 'completed',
          statusMessage: `已粘贴拉取素材：${imported.title || imported.filename}`,
        });
        await refreshAssets();
        pushToast(`已从剪贴板链接拉取到「${data.title}」`, 'success');
      }
    } catch (err: any) {
      pushToast(`粘贴上传失败：${err?.message}`, 'error');
    } finally {
      setUploadingFile(false);
    }
  };

  const handleCardDragOver = (e: React.DragEvent) => {
    if (!isAssetNode) return;
    if (Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
      if (!dragOverFile) setDragOverFile(true);
    }
  };

  const handleCardDragLeave = (e: React.DragEvent) => {
    if (!isAssetNode) return;
    e.stopPropagation();
    setDragOverFile(false);
  };

  const handleCardDrop = async (e: React.DragEvent) => {
    if (!isAssetNode) return;
    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverFile(false);
    const file = files[0];
    setUploadingFile(true);
    try {
      const uploaded = await api.uploadAsset(file, currentProjectId || undefined, id);
      updateNodeData(id, {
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
      pushToast(`已拖入上传「${file.name}」`, 'success');
    } catch (err: any) {
      pushToast(`拖拽上传失败：${err?.message}`, 'error');
    } finally {
      setUploadingFile(false);
    }
  };

  const isCompleted = data.status === 'completed';
  const isActive = data.status === 'running' || data.status === 'queued';
  const isApproval = data.status === 'waiting_approval';
  const isFailed = data.status === 'failed';

  const cardBorder = selected
    ? 'border-blue-400 ring-2 ring-blue-500/35 shadow-[0_8px_28px_rgba(59,130,246,0.18)]'
    : isApproval
      ? 'border-pink-400 ring-2 ring-pink-400/30 shadow-[0_8px_24px_rgba(236,72,153,0.16)]'
      : isCompleted
        ? 'border-[#86EFAC] shadow-[0_2px_12px_rgba(34,197,94,0.09)]'
        : isActive
          ? 'border-[#93C5FD] shadow-[0_6px_20px_rgba(59,130,246,0.12)]'
          : isFailed
            ? 'border-rose-300 shadow-[0_4px_14px_rgba(244,63,94,0.12)]'
            : 'border-slate-200/90 shadow-[0_2px_8px_rgba(15,23,42,0.04)] hover:border-slate-300';

  const handleColor = isCompleted
    ? '!border-emerald-500'
    : isActive || selected
      ? '!border-blue-500'
      : isApproval
        ? '!border-pink-500'
        : '!border-slate-300';

  const showTargetHandle = data.kind !== 'text' && data.kind !== 'asset';
  const showSourceHandle = data.kind !== 'export';

  const footerLabel = (() => {
    if (data.accountLabel) return `已分配：${data.accountLabel}`;
    if (data.accountId && data.accountId !== 'auto') return `指定账号 · ${data.accountId.slice(0, 8)}`;
    if (data.model && data.model !== 'auto') return `模型 · ${data.model}`;
    return '自动分配模型';
  })();

  return (
    <div
      className={`relative w-[288px] rounded-2xl border bg-white p-3.5 transition-all duration-200 ${
        dragOverFile
          ? 'border-blue-500 ring-4 ring-blue-200 bg-blue-50/40'
          : cardBorder
      }`}
      onDoubleClick={() => selectNode(id, true)}
      onClick={() => {
        if (cardContextMenu) setCardContextMenu(false);
      }}
      onContextMenu={(e) => {
        if (!isAssetNode) return;
        e.preventDefault();
        e.stopPropagation();
        selectNode(id, true);
        setCardContextMenu((v) => !v);
      }}
      onDragOver={handleCardDragOver}
      onDragLeave={handleCardDragLeave}
      onDrop={handleCardDrop}
    >
      {cardContextMenu && isAssetNode && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-2 top-11 z-30 min-w-[186px] overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl"
        >
          <button
            type="button"
            onClick={handlePasteIntoAssetCard}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-semibold text-blue-700 hover:bg-blue-50"
          >
            <ClipboardPaste className="h-4 w-4 shrink-0" />
            <span>粘贴剪贴板图片替换</span>
          </button>
          <button
            type="button"
            onClick={() => setCardContextMenu(false)}
            className="mt-0.5 flex w-full items-center justify-center rounded-lg px-2 py-1 text-[11.5px] text-slate-400 hover:bg-slate-50"
          >
            取消
          </button>
        </div>
      )}
      {dragOverFile && isAssetNode && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-50/90 text-blue-700 backdrop-blur-[1px]">
          <Upload className="mb-1.5 h-6 w-6" />
          <span className="text-[13px] font-bold">松开鼠标上传替换素材</span>
        </div>
      )}
      {uploadingFile && isAssetNode && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-2xl bg-white/85 text-[13px] font-semibold text-blue-600">
          <Loader2 className="h-4 w-4 animate-spin" /> 上传处理中...
        </div>
      )}
      {showTargetHandle && (
        <Handle type="target" position={Position.Left} className={handleColor} />
      )}
      {showSourceHandle && (
        <Handle type="source" position={Position.Right} className={handleColor} />
      )}

      {/* Header */}
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`shrink-0 rounded-md px-2 py-0.5 text-[12px] font-semibold leading-none ${spec.tagClass}`}
          >
            {spec.shortTag}
          </span>
          <span className="truncate text-[14px] font-semibold text-slate-800">{data.title}</span>
        </div>
        <div className="shrink-0">{statusBadge(data.status)}</div>
      </div>

      {/* Body by node kind */}
      {data.kind === 'text' && (
        <div className="space-y-2">
          {data.novelTitle && (
            <div className="flex items-center justify-between gap-1.5 rounded-lg bg-blue-50 px-2.5 py-1 text-[11.5px] font-semibold text-blue-700">
              <span className="truncate">《{data.novelTitle}》</span>
              <span className="shrink-0 rounded bg-white/80 px-1.5 py-0.5 text-[10.5px]">
                第 {data.selectedChapterIndex || 1} 章 / 共 {data.novelChapters?.length || 1} 章
              </span>
            </div>
          )}
          <div className="line-clamp-4 whitespace-pre-wrap text-[13px] leading-[1.6] text-slate-600">
            {data.textContent || '点击右侧抽屉输入剧本梗概，或直接上传整本小说 (.txt/.md/.docx) 自动选章...'}
          </div>
        </div>
      )}

      {data.kind === 'write' && (
        <div className="space-y-2">
          {data.scriptShots && data.scriptShots.length > 0 ? (
            <>
              <div className="flex items-center justify-between gap-1.5 text-[12px] font-semibold text-violet-700">
                <span className="truncate">《{data.episodeTitle || '改编分镜剧本'}》</span>
                <span className="shrink-0 rounded-full bg-violet-50 px-2 py-0.5 text-[11px]">
                  共 {data.scriptShots.length} 镜
                </span>
              </div>
              <div className="space-y-1 rounded-xl bg-slate-50/90 p-2 text-[11.5px] text-slate-600">
                {data.scriptShots.slice(0, 3).map((sh) => (
                  <div key={sh.index} className="truncate">
                    <span className="font-semibold text-violet-600">镜{sh.index}</span> ({sh.duration}s) ·{' '}
                    {sh.title}
                  </div>
                ))}
                {data.scriptShots.length > 3 && (
                  <div className="text-[11px] text-slate-400">
                    ... 另有 {data.scriptShots.length - 3} 个镜头（点右侧可逐镜微调）
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  expandScriptShots(id);
                }}
                className="w-full rounded-lg bg-violet-600 px-2.5 py-1.5 text-[12px] font-semibold text-white hover:bg-violet-700"
              >
                一键展开 {data.scriptShots.length} 镜到画布
              </button>
            </>
          ) : (
            <div className="line-clamp-4 rounded-xl bg-slate-50/90 p-2.5 text-[13px] leading-[1.6] text-slate-600">
              {data.outputText || data.prompt || '点击「运行此路」用小米 V2.6 将小说章节润色成结构化分镜剧本...'}
            </div>
          )}
          {isActive && data.statusMessage && (
            <div className="rounded-lg bg-[#EFF6FF] px-3 py-2 text-[12px] text-blue-700">
              {data.statusMessage}
            </div>
          )}
        </div>
      )}

      {data.kind === 'split' && (
        <div className="space-y-2.5">
          {data.shots && data.shots.length > 0 ? (
            <>
              <div className="grid grid-cols-3 gap-1.5">
                {data.shots.slice(0, 3).map((sh) => (
                  <div
                    key={sh.index}
                    className="relative h-[68px] overflow-hidden rounded-lg border border-teal-200 bg-slate-900"
                  >
                    {sh.keyframe_url ? (
                      <img src={sh.keyframe_url} alt={`镜${sh.index}`} className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full items-center justify-center text-[11px] text-slate-300">
                        镜{sh.index}
                      </div>
                    )}
                    <span className="absolute bottom-1 left-1 rounded bg-slate-900/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                      {(sh.duration_ms / 1000).toFixed(1)}s
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between text-[12px] text-teal-700">
                <span className="font-medium">
                  共 {data.shots.length} 段 · {data.detectedAspectRatio || '9:16'}
                </span>
                {data.extractedAudioUrl && (
                  <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-medium text-teal-600">
                    已提取原声轨
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    expandSplitShots(id, 'route1_edit');
                  }}
                  className="rounded-lg bg-teal-600 px-2 py-1.5 text-[11.5px] font-semibold text-white hover:bg-teal-700"
                >
                  展开路线一(换角)
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    expandSplitShots(id, 'route2_i2v');
                  }}
                  className="rounded-lg border border-teal-200 bg-teal-50 px-2 py-1.5 text-[11.5px] font-semibold text-teal-700 hover:bg-teal-100"
                >
                  展开路线二(重绘)
                </button>
              </div>
            </>
          ) : (
            <div className="rounded-xl border border-teal-100 bg-teal-50/50 px-3 py-2.5 text-[12.5px] leading-relaxed text-teal-800">
              {isActive
                ? data.statusMessage || '本地 FFmpeg 正在拆镜并抽离原声轨...'
                : data.splitMode === 'scene'
                  ? '按场景转场自动拆镜抽首帧 + 提取原声轨（本地 0 消耗）'
                  : `按 ${data.segmentSeconds || 10}s 切段 + 静音防串音 + 提取原声轨（本地 0 消耗）`}
            </div>
          )}
        </div>
      )}

      {data.kind === 'slice' && (
        <div className="space-y-2.5">
          {data.previewUrl ? (
            <div className="relative flex h-[138px] items-center justify-center overflow-hidden rounded-xl border border-fuchsia-100 bg-slate-100">
              <img
                src={data.previewUrl}
                alt={data.title}
                className="h-full w-full object-contain"
              />
              <span className="absolute left-2 top-2 rounded-full bg-fuchsia-600/90 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                {data.slices?.length || 5} 连屏预览
              </span>
            </div>
          ) : (
            <div className="rounded-xl border border-fuchsia-100 bg-fuchsia-50/50 px-3 py-2.5 text-[12.5px] leading-relaxed text-fuchsia-900">
              {isActive
                ? data.statusMessage || '正在生成全景艺术大图并高清切分...'
                : data.sliceMode === 'local_only'
                  ? `本地 0 消耗无损切分 · ${
                      data.sliceLayout === 'grid_3x3'
                        ? '3×3 九宫格'
                        : `横向 ${(data.sliceLayout || 'horizontal_5').replace('horizontal_', '')} 连屏`
                    }`
                  : `Muse 21:9 全景艺术扩图 → ${
                      data.sliceLayout === 'grid_3x3'
                        ? '3×3 九宫格'
                        : `横向 ${(data.sliceLayout || 'horizontal_5').replace('horizontal_', '')} 连屏`
                    }`}
            </div>
          )}
          {data.slices && data.slices.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    try {
                      const r = await api.copyFilesToClipboard(data.slices!.map((s) => s.url));
                      pushToast(
                        `已将 ${r.count} 张切片复制到系统剪贴板，去 X 发帖框按 Ctrl+V 试试！`,
                        'success',
                      );
                    } catch (err: any) {
                      pushToast(`复制失败：${err?.message}`, 'error');
                    }
                  }}
                  className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-fuchsia-600 py-1.5 text-[11.5px] font-semibold text-white hover:bg-fuchsia-700"
                  title="把全部切片文件直接写入 Windows 剪贴板，去 X 或微信按 Ctrl+V 粘贴"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" /> 复制{data.slices.length}张图
                </button>
                <button
                  type="button"
                  onClick={async (e) => {
                    e.stopPropagation();
                    try {
                      await api.openAssetsFolder(data.slices!.map((s) => s.url));
                      pushToast('已打开专属切片文件夹，直接 Ctrl+A 拖进 X 发帖框即可', 'info');
                    } catch (err: any) {
                      pushToast(`打开文件夹失败：${err?.message}`, 'error');
                    }
                  }}
                  className="rounded-lg border border-fuchsia-200 bg-fuchsia-50 px-2 py-1.5 text-[11.5px] font-semibold text-fuchsia-700 hover:bg-fuchsia-100"
                  title="在资源管理器打开只含这几张有序切片的文件夹，免解压直接拖进 X"
                >
                  打开目录
                </button>
                {data.exportZipUrl && (
                  <a
                    href={data.exportZipUrl}
                    download
                    onClick={(e) => e.stopPropagation()}
                    className="rounded-lg border border-slate-200 px-2 py-1.5 text-[11.5px] font-medium text-slate-600 hover:bg-slate-50"
                    title="下载全套图 + Full 原图 ZIP 包"
                  >
                    ZIP
                  </a>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {(data.kind === 'asset' || data.kind === 'image' || data.kind === 'pick') && (
        <div className="space-y-2.5">
          {data.kind === 'pick' && data.candidates && data.candidates.length > 1 && isApproval ? (
            <div className="grid grid-cols-2 gap-2">
              {data.candidates.slice(0, 2).map((cand, idx) => (
                <div
                  key={cand.id}
                  className="relative h-[104px] overflow-hidden rounded-xl border border-pink-200 bg-slate-900"
                >
                  <img
                    src={cand.url}
                    alt={cand.label || `候选 ${idx + 1}`}
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute bottom-1.5 left-1.5 rounded bg-slate-900/75 px-2 py-0.5 text-[11px] font-medium text-white">
                    方案 {idx + 1}
                  </span>
                </div>
              ))}
            </div>
          ) : data.previewUrl ? (
            <div className="relative flex h-[142px] items-center justify-center overflow-hidden rounded-xl border border-slate-100 bg-slate-950">
              <img
                src={data.previewUrl}
                alt={data.title}
                className={`h-full w-full ${data.kind === 'asset' ? 'object-contain' : 'object-cover'}`}
              />
              {data.kind === 'asset' && data.outputVideoUrl && (
                <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-indigo-600/90 px-2.5 py-0.5 text-[11px] font-medium text-white">
                  <Film className="h-3 w-3" /> 参考视频
                  {data.detectedAspectRatio ? ` · ${data.detectedAspectRatio}` : ''}
                  {data.totalDurationMs ? ` · ${(data.totalDurationMs / 1000).toFixed(1)}s` : ''}
                </span>
              )}
              {data.kind === 'asset' && !data.outputVideoUrl && data.detectedAspectRatio && (
                <span className="absolute left-2 top-2 rounded-full bg-slate-900/75 px-2.5 py-0.5 text-[11px] font-medium text-white">
                  参考图 · {data.detectedAspectRatio}
                </span>
              )}
              {data.candidates && data.candidates.length > 1 && (
                <span className="absolute right-2 top-2 rounded-full bg-slate-900/75 px-2.5 py-0.5 text-[11.5px] font-medium text-white">
                  {data.candidates.length} 张候选
                </span>
              )}
              {data.kind === 'pick' && isCompleted && (
                <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-full bg-emerald-500/95 px-2.5 py-0.5 text-[11.5px] font-medium text-white">
                  <CheckCircle2 className="h-3 w-3" /> 已锁定
                </span>
              )}
            </div>
          ) : (
            <div className="flex h-[96px] items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-3 text-center text-[12.5px] text-slate-400">
              {data.kind === 'asset' ? '拖入、右键粘贴，或选中后按 Ctrl+V 粘贴图片' : '等待上游或生成预览图'}
            </div>
          )}

          {data.kind === 'pick' && isApproval && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPickModalNodeId(id);
              }}
              className="w-full rounded-xl bg-pink-500 py-2 text-[13px] font-semibold text-white shadow-sm transition hover:bg-pink-600"
            >
              并排对比候选图并确认放行 →
            </button>
          )}

          {isActive && (
            <div className="max-h-28 overflow-y-auto break-words rounded-xl border border-[#DBEAFE] bg-[#EFF6FF] px-3 py-2.5 text-[12.5px] leading-relaxed text-[#1D4ED8]">
              {(data.queueReason || data.statusMessage || 'Muse 正在生成候选参考图...').slice(0, 260)}
            </div>
          )}

          {!isActive && (
            <p className="line-clamp-2 text-[12.5px] leading-relaxed text-slate-500">
              {data.prompt || '点击节点配置提示词与参考比例'}
            </p>
          )}
        </div>
      )}

      {data.kind === 'video' && (
        <div className="space-y-2">
          {data.outputVideoUrl && isCompleted ? (
            <div
              className="nodrag nopan relative flex items-center justify-center overflow-hidden rounded-xl border border-slate-100 bg-slate-950"
              onMouseDown={(e) => e.stopPropagation()}
            >
              <video
                src={data.outputVideoUrl}
                className="nodrag nopan max-h-[210px] min-h-[130px] w-full object-contain bg-slate-950"
                muted
                playsInline
                controls
              />
              <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-slate-900/75 px-2.5 py-0.5 text-[11.5px] font-medium text-white">
                <Film className="h-3 w-3" /> {data.duration || 6}s ·{' '}
                {data.aspectRatio === 'auto'
                  ? data.detectedAspectRatio || '自动画幅'
                  : data.aspectRatio || data.detectedAspectRatio || '9:16'}
              </span>
            </div>
          ) : (
            <div
              className={`max-h-36 min-h-[86px] overflow-y-auto break-words rounded-xl border px-3 py-2.5 text-[13px] leading-[1.6] ${
                isActive
                  ? 'border-[#DBEAFE] bg-[#EFF6FF] text-[#1D4ED8]'
                  : isFailed
                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                    : 'border-slate-100 bg-slate-50/90 text-slate-500'
              }`}
            >
              {(isFailed
                ? data.error || '视频生成失败'
                : data.status === 'queued'
                  ? data.queueReason || '等待空闲账号（同账号有前序任务正在生成中）'
                  : data.statusMessage || data.prompt || '等待上游参考图锁定后生成短视频...'
              ).slice(0, 320)}
              {data.status === 'running' && typeof data.progress === 'number' && data.progress > 0 && (
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-blue-100">
                  <div
                    className="h-full rounded-full bg-blue-500 transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.max(8, data.progress))}%` }}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {data.kind === 'space' && (
        <div className="space-y-2">
          <div className="rounded-xl border border-purple-100 bg-purple-50/60 px-3 py-2.5 text-[13px] leading-relaxed text-purple-800">
            <div className="mb-1 flex items-center gap-1.5 font-semibold">
              <Sparkles className="h-3.5 w-3.5" /> 静态沙箱预览（一期本地版）
            </div>
            <p className="line-clamp-2 text-[12px] text-purple-700/80">
              {data.spaceHtml ? '已生成交互预览页，点击右侧抽屉可沙箱预览或新窗打开' : data.prompt}
            </p>
          </div>
          {data.spaceHtml && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                selectNode(id, true);
              }}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-purple-200 bg-white py-1.5 text-[12.5px] font-medium text-purple-700 hover:bg-purple-50"
            >
              <ExternalLink className="h-3.5 w-3.5" /> 打开沙箱预览
            </button>
          )}
        </div>
      )}

      {data.kind === 'export' && (
        <div className="space-y-2.5">
          {data.exportVideoUrl && isCompleted ? (
            <div className="space-y-2">
              <div
                className="nodrag nopan flex items-center justify-center overflow-hidden rounded-xl border border-emerald-200 bg-slate-950"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <video
                  src={data.exportVideoUrl}
                  className="nodrag nopan max-h-[210px] min-h-[130px] w-full object-contain bg-slate-950"
                  controls
                  playsInline
                />
              </div>
              <div className="flex gap-2">
                <a
                  href={data.exportVideoUrl}
                  download
                  onClick={(e) => e.stopPropagation()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-500 py-2 text-[12.5px] font-semibold text-white hover:bg-emerald-600"
                >
                  <Download className="h-3.5 w-3.5" /> 下载成片
                </a>
                {data.exportZipUrl && (
                  <a
                    href={data.exportZipUrl}
                    download
                    onClick={(e) => e.stopPropagation()}
                    className="flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-200 bg-slate-50 py-2 text-[12.5px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    原件包
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="text-[13px] leading-relaxed text-slate-500">
              {isActive
                ? data.statusMessage || 'FFmpeg 正在自动拼接成片并打包原件...'
                : data.prompt || '汇总选中的图片、视频或文稿并批量导出原件'}
            </div>
          )}
        </div>
      )}

      {isFailed && data.kind !== 'video' && data.error && (
        <div className="mt-2 max-h-24 overflow-y-auto break-words rounded-lg bg-rose-50 px-2.5 py-1.5 text-[12px] text-rose-600 line-clamp-3">
          {data.error.slice(0, 260)}
        </div>
      )}

      {(data.kind === 'write' || data.kind === 'image' || data.kind === 'video') && (
        <div className="mt-3 flex items-center justify-between rounded-lg border border-slate-200/70 bg-slate-50/90 px-3 py-1.5 text-[12px] text-slate-600">
          <span className="inline-flex items-center gap-1.5 truncate">
            <Cpu className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <span className="truncate">{footerLabel}</span>
          </span>
          {data.kind === 'image' && (
            <span className="shrink-0 text-slate-400">
              {data.segmentIndex ? `镜${data.segmentIndex} · ` : ''}
              {data.candidateCount || 2}张 ·{' '}
              {data.aspectRatio === 'auto' ? `自动(${data.detectedAspectRatio || '原素材'})` : data.aspectRatio || '9:16'}
            </span>
          )}
          {data.kind === 'video' && (
            <span className="shrink-0 text-slate-400">
              {data.videoMode === 'edit' ? '编辑 · ' : ''}
              {data.segmentIndex ? `镜${data.segmentIndex} · ` : ''}
              {data.autoDuration ? `自适应${data.duration ? `(${data.duration}s)` : ''}` : `${data.duration || 6}s`} ·{' '}
              {data.aspectRatio === 'auto' ? data.detectedAspectRatio || '自动画幅' : data.aspectRatio || '9:16'}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
