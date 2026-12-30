import { BookOpen, Clapperboard, FilePlus2, FolderOpen, Repeat, Scissors, Sparkles, Trash2 } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';

export function ProjectsPage({ mode }: { mode: 'apps' | 'projects' }) {
  const projects = useAppStore((s) => s.projects);
  const currentProjectId = useAppStore((s) => s.currentProjectId);
  const createNewProject = useAppStore((s) => s.createNewProject);
  const loadProject = useAppStore((s) => s.loadProject);
  const deleteProject = useAppStore((s) => s.deleteProject);

  return (
    <div className="flex-1 overflow-y-auto bg-[#F6F8FC] p-6">
      <div className="mx-auto max-w-5xl space-y-6">
        {mode === 'apps' && (
          <section className="space-y-3.5">
            <div>
              <h1 className="text-xl font-bold text-slate-900">我的应用 · 官方创作工作流模板</h1>
              <p className="mt-1 text-sm text-slate-500">
                一键创建开箱即用的多账号 Muse 创作画布，自动编排生图选图与多镜头并行出片
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <button
                type="button"
                onClick={() => createNewProject('novel_drama')}
                className="group rounded-2xl border border-violet-200/90 bg-white p-5 text-left shadow-xs transition hover:border-violet-500 hover:shadow-md"
              >
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
                  <BookOpen className="h-5 w-5" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[15px] font-bold text-slate-900 group-hover:text-violet-700">
                    小说选章 → AI 剧本短剧
                  </span>
                  <span className="rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700">
                    小米 V2.6 + Muse
                  </span>
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500">
                  上传整本小说自动切章 → 小米 V2.6 润色成结构化分镜剧本 → 绑定人物三视图 + 场景底图 → 一键展开多镜并拼接
                </p>
              </button>

              <button
                type="button"
                onClick={() => createNewProject('street_dance')}
                className="group rounded-2xl border border-slate-200/90 bg-white p-5 text-left shadow-xs transition hover:border-blue-400 hover:shadow-md"
              >
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
                  <Clapperboard className="h-5 w-5" />
                </div>
                <div className="text-[15px] font-bold text-slate-900 group-hover:text-blue-700">
                  30s 竖屏街舞工作流
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500">
                  人设设定 → 双候选定妆图 → 选图确认锁定 → 3 路 10s 分镜视频并行生成 → FFmpeg 自动拼接 30s 成片
                </p>
              </button>

              <button
                type="button"
                onClick={() => createNewProject('ecommerce')}
                className="group rounded-2xl border border-slate-200/90 bg-white p-5 text-left shadow-xs transition hover:border-amber-400 hover:shadow-md"
              >
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-600">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div className="text-[15px] font-bold text-slate-900 group-hover:text-amber-700">
                  16s 商品广告双镜头工作流
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500">
                  产品卖点 → AI 分镜拆解 → 商业主视觉生图 → 选图锁定 → 双路 8s 特写视频 → 广告成片导出
                </p>
              </button>

              <button
                type="button"
                onClick={() => createNewProject('viral_swap')}
                className="group rounded-2xl border border-teal-200/90 bg-white p-5 text-left shadow-xs transition hover:border-teal-500 hover:shadow-md"
              >
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-teal-50 text-teal-600">
                  <Repeat className="h-5 w-5" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[15px] font-bold text-slate-900 group-hover:text-teal-700">
                    爆款视频直换主角 · 路线一
                  </span>
                  <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700">
                    动作/舞蹈首选
                  </span>
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500">
                  原爆款视频 (@Video1) + 新主角参考图 (@Image1) → FFmpeg 10s 静音切段 → 多账号并行 edit 换人 → 拼接并回填原片 BGM
                </p>
              </button>

              <button
                type="button"
                onClick={() => createNewProject('viral_remake_i2v')}
                className="group rounded-2xl border border-pink-200/90 bg-white p-5 text-left shadow-xs transition hover:border-pink-500 hover:shadow-md"
              >
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-pink-50 text-pink-600">
                  <Scissors className="h-5 w-5" />
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[15px] font-bold text-slate-900 group-hover:text-pink-700">
                    爆款拆镜重绘复刻 · 路线二
                  </span>
                  <span className="rounded-full bg-pink-50 px-2 py-0.5 text-[11px] font-semibold text-pink-700">
                    换人+换景首选
                  </span>
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500">
                  FFmpeg 按转场拆镜抽首帧 → 锁机位重绘新首帧 → 选图确认防穿帮 → 多账号图生视频 → 卡拍拼接并回填原声
                </p>
              </button>

              <button
                type="button"
                onClick={() => createNewProject('blank')}
                className="group rounded-2xl border border-dashed border-slate-300 bg-white/70 p-5 text-left transition hover:border-blue-400 hover:bg-white"
              >
                <div className="mb-3 inline-flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
                  <FilePlus2 className="h-5 w-5" />
                </div>
                <div className="text-[15px] font-bold text-slate-900 group-hover:text-blue-700">
                  空白短片画布
                </div>
                <p className="mt-1.5 text-[13px] leading-relaxed text-slate-500">
                  从空白点阵画布开始，自由拖拽左侧 10 类创作节点或直接把本地图片/视频拖入画布组合流水线
                </p>
              </button>
            </div>
          </section>
        )}

        <section className="space-y-3.5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-bold text-slate-900">最近项目（{projects.length}）</h2>
              <p className="mt-0.5 text-sm text-slate-500">全部画布均自动保存至本地 SQLite 数据库并记录版本号</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => {
              const isCurrent = p.id === currentProjectId;
              const nodeCount = p.graph_json?.nodes?.length || 0;
              return (
                <div
                  key={p.id}
                  className={`flex flex-col justify-between rounded-2xl border bg-white p-5 shadow-xs transition hover:shadow-md ${
                    isCurrent ? 'border-blue-400 ring-2 ring-blue-100' : 'border-slate-200/80'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[15px] font-bold text-slate-900">{p.name}</span>
                      <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[12px] font-semibold text-emerald-600">
                        v{p.current_version}
                      </span>
                    </div>
                    <div className="mt-2 text-[12.5px] text-slate-400">
                      {nodeCount} 个节点 · 更新于 {new Date(p.updated_at).toLocaleString('zh-CN')}
                    </div>
                  </div>
                  <div className="mt-4 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => loadProject(p.id)}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-50 py-2 text-[13px] font-semibold text-blue-600 hover:bg-blue-100"
                    >
                      <FolderOpen className="h-4 w-4" /> {isCurrent ? '继续编辑' : '打开画布'}
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteProject(p.id)}
                      className="rounded-xl border border-slate-200 p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除项目"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
