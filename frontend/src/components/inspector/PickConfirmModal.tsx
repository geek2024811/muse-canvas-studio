import { useEffect, useState } from 'react';
import { CheckCircle2, Sparkles, X } from 'lucide-react';
import { useAppStore } from '../../stores/appStore';

export function PickConfirmModal() {
  const pickModalNodeId = useAppStore((s) => s.pickModalNodeId);
  const setPickModalNodeId = useAppStore((s) => s.setPickModalNodeId);
  const nodes = useAppStore((s) => s.nodes);
  const approvePick = useAppStore((s) => s.approvePick);

  const node = pickModalNodeId ? nodes.find((n) => n.id === pickModalNodeId) : null;
  const candidates = node?.data.candidates || [];
  const [chosenId, setChosenId] = useState<string>('');

  useEffect(() => {
    setChosenId('');
  }, [pickModalNodeId, candidates.length]);

  if (!pickModalNodeId || !node || candidates.length === 0) return null;

  const validChosen = candidates.some((c) => c.id === chosenId) ? chosenId : '';
  const validStored = candidates.some((c) => c.id === node.data.selectedCandidateId)
    ? node.data.selectedCandidateId || ''
    : '';
  const activeId = validChosen || validStored || candidates[0].id;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
      <div className="w-full max-w-3xl overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-pink-50 text-pink-600">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-[17px] font-bold text-slate-900">
                选图确认 · {node.data.title}
              </h3>
              <p className="text-[13.5px] text-slate-500">
                并排对比上游生成的 {candidates.length} 张候选参考图，锁定 1 张后将自动放行下游全部视频镜头
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPickModalNodeId(null)}
            className="rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid max-h-[62vh] grid-cols-1 gap-4 overflow-y-auto p-6 sm:grid-cols-2">
          {candidates.map((cand, index) => {
            const selected = activeId === cand.id;
            return (
              <button
                key={cand.id}
                type="button"
                onClick={() => setChosenId(cand.id)}
                className={`group relative overflow-hidden rounded-2xl border-2 text-left transition ${
                  selected
                    ? 'border-pink-500 ring-4 ring-pink-100'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div className="aspect-[9/12] max-h-[340px] w-full overflow-hidden bg-slate-900">
                  <img
                    src={cand.url}
                    alt={cand.label || `候选 ${index + 1}`}
                    className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
                  />
                </div>
                <div className="flex items-center justify-between bg-white px-4 py-3">
                  <div>
                    <div className="text-[14px] font-semibold text-slate-800">
                      {cand.label || `候选方案 ${index + 1}`}
                    </div>
                    {cand.account_label && (
                      <div className="text-[12.5px] text-slate-400">
                        生成账号：{cand.account_label}
                      </div>
                    )}
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12.5px] font-semibold ${
                      selected
                        ? 'bg-pink-500 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {selected ? '已选中' : '选用此图'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-6 py-4">
          <span className="text-[13.5px] text-slate-500">
            确认后将自动以该图作为{' '}
            <code className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-[12.5px] text-slate-700">
              @Image1
            </code>{' '}
            下发至下游视频分镜节点
          </span>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setPickModalNodeId(null)}
              className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-medium text-slate-600 hover:bg-slate-50"
            >
              稍后决定
            </button>
            <button
              type="button"
              onClick={() => approvePick(node.id, activeId)}
              className="rounded-xl bg-pink-500 px-5 py-2 text-[13.5px] font-semibold text-white shadow-sm hover:bg-pink-600"
            >
              锁定参考图并放行下游
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
