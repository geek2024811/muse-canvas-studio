import { useEffect, useRef, useState } from 'react';
import {
  Archive,
  ClipboardPaste,
  Download,
  Film,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  Mountain,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';
import type { AssetCategory, AssetItem } from '../../types/workflow';
import {
  extractClipboardPayload,
  isEditableElement,
  readClipboardImage,
} from '../../utils/clipboard';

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
    filename.startsWith('mock_') ||
    filename.startsWith('tail_')
  );
}

const CATEGORY_META: Record<
  AssetCategory,
  { label: string; badgeClass: string; short: string }
> = {
  character: {
    label: '人物库',
    short: '人物',
    badgeClass: 'bg-violet-600/90 text-white',
  },
  scene: {
    label: '场景库',
    short: '场景',
    badgeClass: 'bg-emerald-600/90 text-white',
  },
  source_video: {
    label: '原片库',
    short: '原片',
    badgeClass: 'bg-blue-600/90 text-white',
  },
  export: {
    label: '成品库',
    short: '成品',
    badgeClass: 'bg-amber-600/90 text-white',
  },
  general: {
    label: '通用',
    short: '通用',
    badgeClass: 'bg-slate-800/80 text-white',
  },
};

function getDisplayName(item: AssetItem) {
  if (item.label) return item.label;
  return (
    item.filename
      .replace(/^up_(?:dy_)?[0-9a-f]+_/i, '')
      .replace(/\.[^.]+$/, '') || item.filename
  );
}

type AssetTabFilter = 'all' | 'character' | 'scene' | 'source_video' | 'export' | 'general';

export function AssetsPage() {
  const assets = useAppStore((s) => s.assets);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const refreshAssets = useAppStore((s) => s.refreshAssets);
  const addNode = useAppStore((s) => s.addNode);
  const updateNodeData = useAppStore((s) => s.updateNodeData);
  const setActivePage = useAppStore((s) => s.setActivePage);
  const pushToast = useAppStore((s) => s.pushToast);

  const [filter, setFilter] = useState<AssetTabFilter>('all');
  const [showIntermediate, setShowIntermediate] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [importingLink, setImportingLink] = useState(false);
  const [pageDragOver, setPageDragOver] = useState(false);
  const [busyThreeViewId, setBusyThreeViewId] = useState<string | null>(null);
  const [showSceneGen, setShowSceneGen] = useState(false);
  const [scenePrompt, setScenePrompt] = useState('');
  const [sceneLabel, setSceneLabel] = useState('');
  const [sceneRatio, setSceneRatio] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [generatingScene, setGeneratingScene] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleImportLink = async () => {
    const raw = linkText.trim();
    if (!raw) return;
    setImportingLink(true);
    try {
      const item = await api.importAssetFromUrl(raw, currentProjectId || undefined);
      setLinkText('');
      await refreshAssets();
      pushToast(`已提取素材「${item.title || item.filename}」到原片库`, 'success');
    } catch (err: any) {
      pushToast(`链接提取失败：${err?.message}`, 'error');
    } finally {
      setImportingLink(false);
    }
  };

  const handleGenerateScene = async () => {
    if (!scenePrompt.trim()) {
      pushToast('请输入场景环境描述（如：雨夜霓虹咖啡馆室内）', 'error');
      return;
    }
    setGeneratingScene(true);
    try {
      const created = await api.generateSceneAsset({
        prompt: scenePrompt.trim(),
        aspect_ratio: sceneRatio,
        label: sceneLabel.trim() || undefined,
        project_id: currentProjectId || undefined,
      });
      await refreshAssets();
      setScenePrompt('');
      setSceneLabel('');
      setShowSceneGen(false);
      setFilter('scene');
      pushToast(`Muse AI 已生成场景底图「${getDisplayName(created)}」并收入场景库`, 'success');
    } catch (err: any) {
      pushToast(`场景图生成失败：${err?.message}`, 'error');
    } finally {
      setGeneratingScene(false);
    }
  };

  const handleThreeView = async (item: AssetItem) => {
    setBusyThreeViewId(item.id);
    try {
      const created = await api.generateThreeView(item.id, {
        aspect_ratio: '16:9',
        label: getDisplayName(item).replace(/\s*·\s*(三视图|定妆照)$/g, ''),
      });
      await refreshAssets();
      setFilter('character');
      pushToast(`已用 Muse Image 2.0 生成标准三视图「${getDisplayName(created)}」并存入人物库`, 'success');
    } catch (err: any) {
      pushToast(`生成三视图失败：${err?.message}`, 'error');
    } finally {
      setBusyThreeViewId(null);
    }
  };

  const handleChangeCategory = async (item: AssetItem, nextCat: AssetCategory) => {
    try {
      await api.updateAsset(item.id, { category: nextCat });
      await refreshAssets();
      pushToast(`已将「${getDisplayName(item)}」归入${CATEGORY_META[nextCat].label}`, 'success');
    } catch (err: any) {
      pushToast(`分类更新失败：${err?.message}`, 'error');
    }
  };

  const nonIntermediate = assets.filter((a) => !isIntermediateAsset(a.filename));
  const intermediateCount = assets.length - nonIntermediate.length;
  const countByCat = (cat: AssetCategory) =>
    nonIntermediate.filter((a) => (a.category || 'general') === cat).length;

  const filtered = assets.filter((a) => {
    if (!showIntermediate && isIntermediateAsset(a.filename)) return false;
    if (filter === 'all') return true;
    const cat = a.category || 'general';
    if (filter === 'export') return cat === 'export' || a.kind === 'export';
    return cat === filter;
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
    const uploadCat: AssetCategory | undefined =
      filter === 'character'
        ? 'character'
        : filter === 'scene'
          ? 'scene'
          : filter === 'source_video'
            ? 'source_video'
            : undefined;
    try {
      await api.uploadAsset(file, currentProjectId || undefined, undefined, uploadCat);
      await refreshAssets();
      pushToast(
        `已上传素材「${file.name}」${uploadCat ? `（归入${CATEGORY_META[uploadCat].label}）` : ''}`,
        'success',
      );
    } catch (err: any) {
      pushToast(`上传失败：${err?.message}`, 'error');
    }
  };

  const handlePasteAssetButton = async () => {
    const res = await readClipboardImage();
    if (res.error) {
      pushToast(res.error, 'info');
      return;
    }
    if (res.file) {
      await onUpload(res.file);
    } else if (res.imageUrl) {
      setImportingLink(true);
      try {
        const item = await api.importAssetFromUrl(res.imageUrl, currentProjectId || undefined);
        await refreshAssets();
        pushToast(`已从剪贴板链接入库「${item.title || item.filename}」`, 'success');
      } catch (err: any) {
        pushToast(`剪贴板链接拉取失败：${err?.message}`, 'error');
      } finally {
        setImportingLink(false);
      }
    }
  };

  // Global Ctrl+V paste on Asset Library page
  useEffect(() => {
    const onPaste = async (ev: ClipboardEvent) => {
      if (isEditableElement(ev.target)) return;
      const payload = extractClipboardPayload(ev);
      if (payload.files.length === 0 && !payload.imageUrl) return;
      ev.preventDefault();
      for (const f of payload.files) {
        await onUpload(f);
      }
      if (payload.files.length === 0 && payload.imageUrl) {
        try {
          const item = await api.importAssetFromUrl(payload.imageUrl, currentProjectId || undefined);
          await refreshAssets();
          pushToast(`已粘贴入库「${item.title || item.filename}」`, 'success');
        } catch (err: any) {
          pushToast(`剪贴板链接拉取失败：${err?.message}`, 'error');
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  const tabItems: Array<{ key: AssetTabFilter; label: string; count?: number }> = [
    { key: 'all', label: '全部', count: nonIntermediate.length },
    { key: 'character', label: '人物库', count: countByCat('character') },
    { key: 'scene', label: '场景库', count: countByCat('scene') },
    { key: 'source_video', label: '原片库', count: countByCat('source_video') },
    { key: 'export', label: '成品库', count: countByCat('export') },
    { key: 'general', label: '未分类/其它', count: countByCat('general') },
  ];

  return (
    <div
      className={`relative flex-1 overflow-y-auto bg-[#F6F8FC] p-6 transition ${
        pageDragOver ? 'bg-blue-50/40 ring-4 ring-inset ring-blue-400' : ''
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
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">分类资产库</h1>
            <p className="mt-1 text-sm text-slate-500">
              按「人物库（支持一键三视图）/ 场景库（支持 AI 生场景底图）/ 原片库 / 成品库」分类沉淀，创作短剧时直接拖上画布复用
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*,audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onUpload(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => setShowSceneGen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-[13px] font-semibold text-emerald-700 hover:bg-emerald-100"
            >
              <Mountain className="h-4 w-4" /> AI 生成场景图
            </button>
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
              onClick={handlePasteAssetButton}
              className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-[13px] font-semibold text-blue-700 hover:bg-blue-100"
              title="在网页右键复制图片或截图后，点这里或直接按 Ctrl+V 入库"
            >
              <ClipboardPaste className="h-4 w-4" /> 粘贴图片 (Ctrl+V)
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-blue-700"
            >
              <Upload className="h-4 w-4" />
              {filter === 'character'
                ? '上传到人物库'
                : filter === 'scene'
                  ? '上传到场景库'
                  : '上传素材'}
            </button>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap rounded-2xl border border-slate-200 bg-white p-1 text-[13px] shadow-2xs">
            {tabItems.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 font-semibold transition ${
                  filter === tab.key
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                {tab.key === 'character' && <User className="h-3.5 w-3.5" />}
                {tab.key === 'scene' && <Mountain className="h-3.5 w-3.5" />}
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[11px] ${
                      filter === tab.key
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            ))}
          </div>
          {filter === 'character' && (
            <span className="text-[12.5px] text-violet-700">
              提示：点任意人物卡的「三视图」可用 Muse Image 2.0 一键生成正/侧/背标准角色设定表
            </span>
          )}
        </div>

        {/* Muse AI Scene Generator Drawer */}
        {(showSceneGen || (filter === 'scene' && countByCat('scene') === 0)) && (
          <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 shadow-2xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13.5px] font-bold text-emerald-900">
                <Mountain className="h-4 w-4 text-emerald-600" />
                Muse Image 2.0 一键生成无人物纯场景底图（自动存入场景库，供短剧作 @Image2）
              </div>
              {showSceneGen && (
                <button
                  type="button"
                  onClick={() => setShowSceneGen(false)}
                  className="text-[12px] text-emerald-700 hover:underline"
                >
                  收起
                </button>
              )}
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
              <input
                value={sceneLabel}
                onChange={(e) => setSceneLabel(e.target.value)}
                placeholder="场景简称（如：雨夜霓虹咖啡馆）"
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-[13px] outline-none focus:border-emerald-500 md:col-span-3"
              />
              <input
                value={scenePrompt}
                onChange={(e) => setScenePrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleGenerateScene();
                }}
                placeholder="描述场景地点、时间、光线与陈设（自动禁止出现人物）..."
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-[13px] outline-none focus:border-emerald-500 md:col-span-6"
              />
              <select
                value={sceneRatio}
                onChange={(e) => setSceneRatio(e.target.value as any)}
                className="rounded-xl border border-emerald-200 bg-white px-2.5 py-2 text-[13px] md:col-span-1"
              >
                <option value="9:16">9:16</option>
                <option value="16:9">16:9</option>
                <option value="1:1">1:1</option>
              </select>
              <button
                type="button"
                disabled={generatingScene || !scenePrompt.trim()}
                onClick={handleGenerateScene}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-[13px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 md:col-span-2"
              >
                {generatingScene ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {generatingScene ? '生成中...' : '生成场景图'}
              </button>
            </div>
          </div>
        )}

        {/* Douyin / Direct URL Video Importer */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-xs">
          <Link2 className="h-4 w-4 shrink-0 text-blue-600" />
          <input
            value={linkText}
            onChange={(e) => setLinkText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleImportLink();
            }}
            placeholder="粘贴整段抖音分享口令（如 https://v.douyin.com/...）或视频直链，一键提取无水印 MP4 入原片库"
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
              当前已默认折叠 <strong>{intermediateCount}</strong> 个拆镜中间/演练文件，只展示你的资产与成片。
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
            当前分类暂无素材：你可以直接拖入文件上传、点下方任意图片切换归类，或用 Muse 生成三视图 / 场景底图
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {filtered.map((item) => {
              const cat: AssetCategory = item.category || 'general';
              const meta = CATEGORY_META[cat] || CATEGORY_META.general;
              const isBusy3v = busyThreeViewId === item.id;
              return (
                <div
                  key={item.id}
                  className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs transition hover:shadow-md"
                >
                  <div className="relative flex h-52 items-center justify-center bg-slate-950">
                    {item.kind === 'video' || (item.kind === 'export' && item.filename.endsWith('.mp4')) ? (
                      <video src={item.url} className="h-full w-full object-contain" controls muted playsInline />
                    ) : item.kind === 'image' ? (
                      <img src={item.url} alt={item.filename} className="h-full w-full object-contain" />
                    ) : item.filename.endsWith('.zip') ? (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-amber-50 to-blue-50 px-4 text-center">
                        <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 text-amber-700 shadow-2xs">
                          <Archive className="h-6 w-6" />
                        </span>
                        <div className="text-[13px] font-bold text-slate-800">导出原件素材包 (ZIP)</div>
                        <div className="text-[11.5px] leading-relaxed text-slate-500">
                          内含拼接成片 + 各分镜原片 + 原声轨，方便导入剪映二次精剪
                        </div>
                      </div>
                    ) : (
                      <div className="flex h-full items-center justify-center text-sm text-slate-300">
                        {item.filename}
                      </div>
                    )}
                    <span
                      className={`absolute left-2 top-2 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                    >
                      {item.kind === 'image' ? <ImageIcon className="h-3 w-3" /> : <Film className="h-3 w-3" />}
                      {meta.short}
                    </span>
                  </div>
                  <div className="space-y-2.5 p-3.5">
                    <div>
                      <div
                        className="truncate text-[13.5px] font-semibold text-slate-800"
                        title={item.filename}
                      >
                        {getDisplayName(item)}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between text-[11.5px] text-slate-400">
                        <span>{formatBytes(item.size_bytes)}</span>
                        {item.kind === 'image' && (
                          <div className="flex items-center gap-1">
                            {(
                              [
                                ['character', '人物'],
                                ['scene', '场景'],
                                ['general', '通用'],
                              ] as const
                            ).map(([k, lbl]) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => handleChangeCategory(item, k)}
                                className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium transition ${
                                  cat === k
                                    ? k === 'character'
                                      ? 'bg-violet-100 text-violet-700'
                                      : k === 'scene'
                                        ? 'bg-emerald-100 text-emerald-700'
                                        : 'bg-slate-200 text-slate-700'
                                    : 'text-slate-400 hover:bg-slate-100 hover:text-slate-600'
                                }`}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1.5">
                      {(item.kind === 'image' || item.kind === 'video') && (
                        <button
                          type="button"
                          onClick={() => {
                            const nid = addNode('asset');
                            updateNodeData(nid, {
                              title:
                                cat === 'character'
                                  ? `人物 · ${getDisplayName(item).slice(0, 14)}`
                                  : cat === 'scene'
                                    ? `场景 · ${getDisplayName(item).slice(0, 14)}`
                                    : getDisplayName(item).slice(0, 18),
                              assetCategory: cat,
                              previewUrl: item.kind === 'image' ? item.url : item.thumbnail_url || undefined,
                              outputVideoUrl: item.kind === 'video' ? item.url : undefined,
                              assetId: item.id,
                              status: 'completed',
                            });
                            setActivePage('canvas');
                            pushToast(`已将「${getDisplayName(item)}」添加到当前画布`, 'success');
                          }}
                          className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-50 py-1.5 text-[12px] font-semibold text-blue-600 hover:bg-blue-100"
                        >
                          <Plus className="h-3.5 w-3.5" /> 上画布
                        </button>
                      )}
                      {item.kind === 'image' && (
                        <button
                          type="button"
                          disabled={Boolean(busyThreeViewId)}
                          onClick={() => handleThreeView(item)}
                          title="调用 Muse Image 2.0 基于此图一键生成正/侧/背标准人物三视图，自动收入人物库"
                          className="inline-flex items-center justify-center gap-1 rounded-lg border border-violet-200 bg-violet-50 px-2 py-1.5 text-[12px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50"
                        >
                          {isBusy3v ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Layers className="h-3.5 w-3.5" />
                          )}
                          {isBusy3v ? '生成中' : '三视图'}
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
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
