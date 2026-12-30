import { useRef, useState } from 'react';
import { Download, Film, Image as ImageIcon, Link2, Loader2, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isIntermediateAsset(filename: string) {
  return (
    filename.startsWith('split_') ||
    filename.startsWith('keyframe_') ||
    filename.startsWith('audio_') ||
    filename.startsWith('mock_')
  );
}

export function AssetsPage() {
  const assets = useAppStore((s) => s.assets);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const refreshAssets = useAppStore((s) => s.refreshAssets);
  const addNode = useAppStore((s) => s.addNode);
  const updateNodeData = useAppStore((s) => s.updateNodeData);
  const setActivePage = useAppStore((s) => s.setActivePage);
  const pushToast = useAppStore((s) => s.pushToast);

  const [filter, setFilter] = useState<'all' | 'image' | 'video' | 'export'>('all');
  const [showIntermediate, setShowIntermediate] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [importingLink, setImportingLink] = useState(false);
  const [pageDragOver, setPageDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleImportLink = async () => {
    const raw = linkText.trim();
    if (!raw) return;
    setImportingLink(true);
    try {
      const item = await api.importAssetFromUrl(raw, currentProjectId || undefined);
      setLinkText('');
      await refreshAssets();
      pushToast(`已提取素材「${item.title || item.filename}」到素材库`, 'success');
    } catch (err: any) {
      pushToast(`链接提取失败：${err?.message}`, 'error');
    } finally {
      setImportingLink(false);
    }
  };

  const intermediateCount = assets.filter((a) => isIntermediateAsset(a.filename)).length;
  const filtered = assets.filter((a) => {
    if (!showIntermediate && isIntermediateAsset(a.filename)) return false;
    return filter === 'all' ? true : a.kind === filter;
  });

  const handleCleanup = async (scope: 'temp' | 'generated') => {
    if (
      scope === 'generated' &&
      !window.confirm(
        '确定要清空素材库中「所有 AI 生成的图片、视频与导出成片」吗？\n\n仅保留你本地上传或抖音提取的原素材；画布上已经生成的成片预览也会一起删掉。\n如果只想清拆镜/测试临时文件，请点取消并改点黄色「仅清临时文件」按钮。',
      )
    ) {
      return;
    }
    setCleaning(true);
    try {
      const res = await api.cleanupAssets(scope);
      await refreshAssets();
      pushToast(
        res.deleted_count > 0
          ? `已清理 ${res.deleted_count} 个${scope === 'temp' ? '中间/测试' : '生成'}文件，释放 ${formatBytes(res.freed_bytes)}`
          : '当前没有需要清理的废片素材',
        'success',
      );
    } catch (err: any) {
      pushToast(`批量清理失败：${err?.message}`, 'error');
    } finally {
      setCleaning(false);
    }
  };

  const onUpload = async (file: File) => {
    try {
      await api.uploadAsset(file, currentProjectId || undefined);
      await refreshAssets();
      pushToast(`已上传素材「${file.name}」`, 'success');
    } catch (err: any) {
      pushToast(`上传失败：${err?.message}`, 'error');
    }
  };

  return (
    <div
      className={`relative flex-1 overflow-y-auto bg-[#F6F8FC] p-6 transition ${
        pageDragOver ? 'ring-4 ring-inset ring-blue-400 bg-blue-50/40' : ''
      }`}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types || []).includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setPageDragOver(true);
        }
      }}
      onDragLeave={() => setPageDragOver(false)}
      onDrop={async (e) => {
        e.preventDefault();
        setPageDragOver(false);
        const files = e.dataTransfer.files;
        if (!files || files.length === 0) return;
        for (let i = 0; i < files.length; i++) {
          await onUpload(files[i]);
        }
      }}
    >
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">素材库</h1>
            <p className="mt-1 text-sm text-slate-500">管理所有上传参考图、Muse 生成的候选图/视频以及 FFmpeg 拼接成片</p>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-[13px]">
              {(
                [
                  ['all', '全部'],
                  ['image', '图片'],
                  ['video', '视频'],
                  ['export', '成片/导出'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilter(k)}
                  className={`rounded-lg px-3.5 py-1.5 font-medium ${
                    filter === k ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*,audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUpload(f);
              }}
            />
            <button
              type="button"
              disabled={cleaning}
              onClick={() => handleCleanup('temp')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-[13px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50"
              title="安全清理：只删除拆镜临时切段、抽帧、音轨和演练文件，绝不删你的原素材和真实 Muse 成片"
            >
              <Sparkles className="h-4 w-4" /> 仅清临时文件{intermediateCount > 0 ? ` (${intermediateCount})` : ''}
            </button>
            <button
              type="button"
              disabled={cleaning}
              onClick={() => handleCleanup('generated')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-[13px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
              title="危险操作：删除所有 AI 生成图、生成视频和导出成片，仅保留原始上传素材（需二次确认）"
            >
              <Trash2 className="h-4 w-4" /> 清空全部生成物(含成片)
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-blue-700"
            >
              <Upload className="h-4 w-4" /> 上传素材
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs">
          <Link2 className="h-4 w-4 shrink-0 text-blue-600" />
          <input
            value={linkText}
            onChange={(e) => setLinkText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleImportLink();
            }}
            placeholder="粘贴整段抖音分享口令（如 https://v.douyin.com/...）或视频直链，一键提取无水印 MP4 入库"
            className="min-w-[240px] flex-1 bg-transparent text-[13.5px] text-slate-800 outline-none placeholder:text-slate-400"
          />
          <button
            type="button"
            disabled={importingLink || !linkText.trim()}
            onClick={handleImportLink}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            {importingLink ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {importingLink ? '提取中...' : '提取无水印视频'}
          </button>
        </div>

        {intermediateCount > 0 && (
          <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-white px-4 py-2.5 text-[13px] text-slate-600">
            <span>
              当前已默认折叠 <strong>{intermediateCount}</strong> 个拆镜中间/演练文件，只展示你的上传原素材与成片。
            </span>
            <button
              type="button"
              onClick={() => setShowIntermediate((v) => !v)}
              className="font-semibold text-blue-600 hover:underline"
            >
              {showIntermediate ? '隐藏中间文件' : '显示中间文件'}
            </button>
          </div>
        )}

        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-200 bg-white py-16 text-center text-sm text-slate-400">
            暂无素材，上传参考图或运行一次画布后生成物会自动沉淀到这里
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {filtered.map((item) => (
              <div
                key={item.id}
                className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs transition hover:shadow-md"
              >
                <div className="relative flex h-52 items-center justify-center bg-slate-950">
                  {item.kind === 'video' || (item.kind === 'export' && item.filename.endsWith('.mp4')) ? (
                    <video src={item.url} className="h-full w-full object-contain" controls muted playsInline />
                  ) : item.kind === 'image' ? (
                    <img src={item.url} alt={item.filename} className="h-full w-full object-contain" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-sm text-slate-300">
                      {item.filename}
                    </div>
                  )}
                  <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-slate-900/75 px-2.5 py-0.5 text-[11.5px] font-medium text-white">
                    {item.kind === 'image' ? <ImageIcon className="h-3.5 w-3.5" /> : <Film className="h-3.5 w-3.5" />}
                    {item.kind}
                  </span>
                </div>
                <div className="p-3.5">
                  <div className="truncate text-[13.5px] font-semibold text-slate-800" title={item.filename}>
                    {item.filename}
                  </div>
                  <div className="mt-1 text-[12px] text-slate-400">
                    {formatBytes(item.size_bytes)}
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-1.5">
                    {(item.kind === 'image' || item.kind === 'video') && (
                      <button
                        type="button"
                        onClick={() => {
                          const nid = addNode('asset');
                          updateNodeData(nid, {
                            title: item.filename.replace(/^up_(?:dy_)?[0-9a-f]+_/i, '').replace(/\.[^.]+$/, '').slice(0, 18) || '本地素材',
                            previewUrl: item.kind === 'image' ? item.url : item.thumbnail_url || undefined,
                            outputVideoUrl: item.kind === 'video' ? item.url : undefined,
                            assetId: item.id,
                            status: 'completed',
                          });
                          setActivePage('canvas');
                          pushToast('已添加到当前画布', 'success');
                        }}
                        className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-50 py-1.5 text-[12.5px] font-medium text-blue-600 hover:bg-blue-100"
                      >
                        <Plus className="h-3.5 w-3.5" /> 加入画布
                      </button>
                    )}
                    <a
                      href={item.url}
                      download={item.filename}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
                      title="下载"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteAsset(item.id);
                        await refreshAssets();
                      }}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
