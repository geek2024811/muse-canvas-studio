import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
  AlertTriangle,
  Clock,
  Activity,
} from 'lucide-react';
import { api } from '../../services/api';
import { useAppStore } from '../../stores/appStore';

function formatCountdown(until?: number) {
  if (!until) return null;
  const diff = Math.floor(until - Date.now() / 1000);
  if (diff <= 0) return null;
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatExpiry(ts?: number) {
  if (!ts) return '未知';
  const diffDays = (ts - Date.now() / 1000) / 86400;
  if (diffDays <= 0) return '已过期';
  if (diffDays < 2) return `${Math.max(1, Math.round(diffDays * 24))}h`;
  return `${Math.round(diffDays)}天`;
}

export function PoolPage() {
  const poolConfig = useAppStore((s) => s.poolConfig);
  const refreshPool = useAppStore((s) => s.refreshPool);
  const pushToast = useAppStore((s) => s.pushToast);

  const [baseUrl, setBaseUrl] = useState(poolConfig?.muse2api_base_url || 'http://127.0.0.1:18610');
  const [apiKey, setApiKey] = useState('');
  const [concurrency, setConcurrency] = useState(poolConfig?.muse2api_concurrency || 3);
  const [mockCount, setMockCount] = useState(poolConfig?.mock_account_count || 1);

  useEffect(() => {
    if (!poolConfig) return;
    setBaseUrl(poolConfig.muse2api_base_url || 'http://127.0.0.1:18610');
    setConcurrency(poolConfig.muse2api_concurrency || 3);
    setMockCount(poolConfig.mock_account_count || 1);
  }, [poolConfig?.muse2api_base_url, poolConfig?.muse2api_concurrency, poolConfig?.mock_account_count]);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [showAddAcc, setShowAddAcc] = useState(false);
  const [accLabel, setAccLabel] = useState('');
  const [accCookie, setAccCookie] = useState('');
  const [accProxy, setAccProxy] = useState('');

  const [showAddProv, setShowAddProv] = useState(false);
  const [provName, setProvName] = useState('小米 MiMo');
  const [provUrl, setProvUrl] = useState('https://api.xiaomimimo.com/v1');
  const [provKey, setProvKey] = useState('');
  const [provModels, setProvModels] = useState('mimo-v2.6-flash, mimo-v2.6-pro, mimo-v2.6-pro-ultraspeed');
  const [testingProvId, setTestingProvId] = useState<string | null>(null);

  const applyProviderPreset = (preset: 'xiaomi' | 'deepseek' | 'openai') => {
    if (preset === 'xiaomi') {
      setProvName('小米 MiMo');
      setProvUrl('https://api.xiaomimimo.com/v1');
      setProvModels('mimo-v2.6-flash, mimo-v2.6-pro, mimo-v2.6-pro-ultraspeed');
    } else if (preset === 'deepseek') {
      setProvName('DeepSeek');
      setProvUrl('https://api.deepseek.com/v1');
      setProvModels('deepseek-chat, deepseek-reasoner');
    } else {
      setProvName('OpenAI / 兼容中转');
      setProvUrl('https://api.openai.com/v1');
      setProvModels('gpt-4o-mini, gpt-4o');
    }
    setShowAddProv(true);
  };

  const mode = poolConfig?.mode || 'mock';
  const accounts = poolConfig?.accounts || [];
  const providers = poolConfig?.external_providers || [];

  const handleSaveConfig = async (nextMode?: 'mock' | 'muse2api') => {
    setSaving(true);
    try {
      await api.updatePoolConfig({
        mode: nextMode ?? mode,
        mock_account_count: mockCount,
        muse2api_base_url: baseUrl.trim(),
        ...(apiKey.trim() ? { muse2api_api_key: apiKey.trim() } : {}),
        muse2api_concurrency: concurrency,
      });
      setApiKey('');
      await refreshPool();
      pushToast('能力池配置已保存', 'success');
    } catch (err: any) {
      pushToast(`保存失败：${err?.message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConn = async () => {
    setTesting(true);
    try {
      const res = await api.testMuseConnection({
        base_url: baseUrl.trim(),
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
      });
      if (res.ok) {
        pushToast(`连接成功！账号池共有 ${res.accounts_count ?? 0} 个 Muse 账号`, 'success');
        await refreshPool();
      } else {
        pushToast(`连接失败：${res.error || '请检查地址与密钥'}`, 'error');
      }
    } catch (err: any) {
      pushToast(`连接测试失败：${err?.message}`, 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleAddAccount = async () => {
    if (!accCookie.trim()) {
      pushToast('请粘贴 Cookie 字符串（至少包含 hatch_sess）', 'error');
      return;
    }
    setBusyAction('add_acc');
    try {
      const isBatch = accCookie.includes('\n');
      await api.addMuseAccount({
        label: accLabel.trim() || undefined,
        ...(isBatch ? { batch: accCookie.trim() } : { cookie_header: accCookie.trim() }),
        proxy_server: accProxy.trim() || undefined,
      });
      setAccLabel('');
      setAccCookie('');
      setAccProxy('');
      setShowAddAcc(false);
      await refreshPool();
      pushToast('已导入 Muse 账号，建议点击「测试」验证可用性', 'success');
    } catch (err: any) {
      pushToast(`导入账号失败：${err?.message}`, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAccountAction = async (
    aid: string,
    action: 'test' | 'quota' | 'keepalive' | 'clear-cooldown' | 'proxy-test',
  ) => {
    setBusyAction(`${aid}:${action}`);
    try {
      await api.accountAction(aid, action);
      await refreshPool();
      pushToast(`操作完成 (${action})`, 'success');
    } catch (err: any) {
      pushToast(`操作失败：${err?.message}`, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddProvider = async () => {
    if (!provName.trim() || !provUrl.trim() || !provKey.trim()) {
      pushToast('请填写供应商名称、Base URL 与 API Key', 'error');
      return;
    }
    try {
      await api.addExternalProvider({
        name: provName.trim(),
        base_url: provUrl.trim(),
        api_key: provKey.trim(),
        models: provModels
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setProvKey('');
      setShowAddProv(false);
      await refreshPool();
      pushToast('已添加外部模型供应商', 'success');
    } catch (err: any) {
      pushToast(`添加失败：${err?.message}`, 'error');
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#F6F8FC] p-7">
      <div className="mx-auto max-w-5xl space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">能力池 · Muse 多账号矩阵与模型路由</h1>
            <p className="mt-1 text-sm text-slate-500">
              对接 czg86389-hub/muse2api 实现多账号并行出图/出视频、独立代理隔离、48h/30d 自动保活与冷却无感换号
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px] font-medium ${
                poolConfig?.ffmpeg_available
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-amber-200 bg-amber-50 text-amber-700'
              }`}
            >
              <Activity className="h-4 w-4" />
              FFmpeg 拼接：{poolConfig?.ffmpeg_available ? '已就绪' : '未检测到'}
            </span>
            <button
              type="button"
              onClick={() => refreshPool()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className="h-4 w-4" /> 刷新状态
            </button>
          </div>
        </div>

        {/* Mode Switch Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div
            className={`rounded-2xl border-2 bg-white p-5 transition ${
              mode === 'mock' ? 'border-blue-500 shadow-sm' : 'border-slate-200/80'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="h-4 w-4 text-amber-500" />
                <span className="text-[15px] font-bold text-slate-900">本地演练模式（0 配额消耗）</span>
              </div>
              <button
                type="button"
                onClick={() => handleSaveConfig('mock')}
                className={`rounded-xl px-3.5 py-1.5 text-[13px] font-semibold ${
                  mode === 'mock'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {mode === 'mock' ? '当前启用' : '切换启用'}
              </button>
            </div>
            <p className="mt-2.5 text-[13.5px] leading-relaxed text-slate-500">
              用于调试画布编排、体验「选图确认」与 FFmpeg 拼接，并直观对比 1 账号排队 vs 3 账号并行加速效果。
            </p>
            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              <span className="whitespace-nowrap text-[13px] font-medium text-slate-600">模拟 Muse 账号数：</span>
              {[1, 3, 5].map((cnt) => (
                <button
                  key={cnt}
                  type="button"
                  onClick={async () => {
                    setMockCount(cnt);
                    await api.updatePoolConfig({ mode: 'mock', mock_account_count: cnt });
                    await refreshPool();
                    pushToast(`演练模式已设为模拟 ${cnt} 个账号`, 'info');
                  }}
                  className={`whitespace-nowrap rounded-lg border px-3 py-1.5 text-[12.5px] font-semibold ${
                    mockCount === cnt && mode === 'mock'
                      ? 'border-blue-500 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {cnt} 个账号 {cnt === 1 ? '(排队演示)' : '(并行加速)'}
                </button>
              ))}
            </div>
          </div>

          <div
            className={`rounded-2xl border-2 bg-white p-5 transition ${
              mode === 'muse2api' ? 'border-emerald-500 shadow-sm' : 'border-slate-200/80'
            }`}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-emerald-600" />
                <span className="text-[15px] font-bold text-slate-900">真实 muse2api 多账号模式</span>
              </div>
              <button
                type="button"
                onClick={() => handleSaveConfig('muse2api')}
                className={`rounded-xl px-3.5 py-1.5 text-[13px] font-semibold ${
                  mode === 'muse2api'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {mode === 'muse2api' ? '当前启用' : '切换启用'}
              </button>
            </div>
            <p className="mt-2.5 text-[13.5px] leading-relaxed text-slate-500">
              直连本机或服务器上的 <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[12.5px]">muse2api</code> 网关，自动把画布中的候选图和多镜头视频并发分发到多个真实 Muse 账号。
            </p>
            <div className="mt-3.5 flex items-center gap-2 text-[13.5px]">
              {poolConfig?.muse2api_connected ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-600">
                  <CheckCircle2 className="h-4 w-4" /> 已连接（{accounts.length} 个账号）
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-medium text-amber-600">
                  <AlertTriangle className="h-4 w-4" />
                  {poolConfig?.muse2api_error || '尚未连接 muse2api，请在下方填写地址与密钥'}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* muse2api Gateway Connection Settings */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-800">
              <KeyRound className="h-4 w-4 text-blue-600" /> muse2api 服务连接配置
            </h2>
            {poolConfig?.muse2api_connected && (
              <button
                type="button"
                onClick={async () => {
                  setBusyAction('keepalive_all');
                  try {
                    await api.keepaliveAll();
                    await refreshPool();
                    pushToast('已触发全池保活检查', 'success');
                  } catch (err: any) {
                    pushToast(`保活失败：${err?.message}`, 'error');
                  } finally {
                    setBusyAction(null);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-[13px] font-semibold text-emerald-700 hover:bg-emerald-100"
              >
                <ShieldCheck className="h-4 w-4" />
                {busyAction === 'keepalive_all' ? '保活中...' : '全池一键保活'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-12">
            <div className="md:col-span-5">
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                muse2api 服务地址（Base URL）
              </label>
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:18610"
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-[13.5px] outline-none focus:border-blue-400"
              />
            </div>
            <div className="md:col-span-4">
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                MUSE2API_KEY {poolConfig?.muse2api_api_key_set ? '（已保存）' : ''}
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="m2a_..."
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-[13.5px] outline-none focus:border-blue-400"
              />
            </div>
            <div className="md:col-span-3">
              <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                画布派发并发上限
              </label>
              <input
                type="number"
                min={1}
                max={16}
                value={concurrency}
                onChange={(e) => setConcurrency(Math.max(1, Math.min(16, Number(e.target.value) || 2)))}
                className="w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-[13.5px] outline-none focus:border-blue-400"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12.5px] text-slate-400">
              提示：账号导号推荐使用 muse2api 自带的 Chrome/Edge 扩展或油猴脚本一键推送至同一实例
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={testing}
                onClick={handleTestConn}
                className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-100"
              >
                {testing ? '测试中...' : '测试连接'}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSaveConfig()}
                className="rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-blue-700"
              >
                {saving ? '保存中...' : '保存配置'}
              </button>
            </div>
          </div>
        </section>

        {/* Muse Multi-Account Matrix */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-[15px] font-bold text-slate-800">
                Muse 多账号池（{accounts.length} 个账号）
              </h2>
              <p className="mt-0.5 text-[13px] text-slate-500">
                多镜头并行生成时，每个空闲健康账号同时承接 1 个任务；视频限额冷却后自动换号续跑
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddAcc((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-[13px] font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-4 w-4" /> 导入 Muse 账号
            </button>
          </div>

          {showAddAcc && (
            <div className="mb-4 space-y-3.5 rounded-2xl border border-blue-100 bg-blue-50/40 p-4">
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                    账号备注名（单号导入时可选）
                  </label>
                  <input
                    value={accLabel}
                    onChange={(e) => setAccLabel(e.target.value)}
                    placeholder="如：主号-美区代理1"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13.5px] outline-none focus:border-blue-400"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                    账号独立代理（可选 HTTP / SOCKS5）
                  </label>
                  <input
                    value={accProxy}
                    onChange={(e) => setAccProxy(e.target.value)}
                    placeholder="socks5://user:pass@host:1080 或留空走默认网络"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13.5px] outline-none focus:border-blue-400"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-[13px] font-semibold text-slate-600">
                  Cookie 内容（单行 Cookie Header，或多行批量导入每行一个账号）
                </label>
                <textarea
                  rows={3}
                  value={accCookie}
                  onChange={(e) => setAccCookie(e.target.value)}
                  placeholder="hatch_sess=...; hatch_vml=...; __Host-hatch_one_tap=..."
                  className="w-full rounded-xl border border-slate-200 bg-white p-3.5 font-mono text-[13px] outline-none focus:border-blue-400"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddAcc(false)}
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[13px] text-slate-600"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busyAction === 'add_acc'}
                  onClick={handleAddAccount}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-blue-700"
                >
                  {busyAction === 'add_acc' ? '导入中...' : '确认导入到 muse2api'}
                </button>
              </div>
            </div>
          )}

          {accounts.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 py-12 text-center text-[13.5px] text-slate-400">
              {poolConfig?.muse2api_connected
                ? '账号池暂无 Muse 账号，点击右上角「导入 Muse 账号」或使用 muse2api Chrome 扩展一键导号'
                : '尚未连接 muse2api 服务；你可以先在上方使用「演练·3号并行」体验画布，或启动 muse2api 后填入连接信息'}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13.5px]">
                <thead>
                  <tr className="border-b border-slate-100 text-[13px] text-slate-400">
                    <th className="py-3 font-medium">账号</th>
                    <th className="py-3 font-medium">状态 / 冷却</th>
                    <th className="py-3 font-medium">24h 视频</th>
                    <th className="py-3 font-medium">会话有效期</th>
                    <th className="py-3 font-medium">独立代理</th>
                    <th className="py-3 text-right font-medium">运维操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {accounts.map((acc) => {
                    const cooling = formatCountdown(acc.video_cooldown_until);
                    return (
                      <tr key={acc.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 pr-3">
                          <div className="font-semibold text-slate-800">{acc.label || acc.id}</div>
                          <div className="text-[12px] text-slate-400">{acc.id}</div>
                        </td>
                        <td className="py-3.5 pr-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {!acc.enabled ? (
                              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[12px] text-slate-500">
                                已禁用
                              </span>
                            ) : acc.ok === false ? (
                              <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-[12px] font-medium text-rose-600">
                                异常
                              </span>
                            ) : (
                              <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[12px] font-medium text-emerald-600">
                                可用
                              </span>
                            )}
                            {cooling && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[12px] font-medium text-amber-700">
                                <Clock className="h-3 w-3" /> 冷却 {cooling}
                              </span>
                            )}
                          </div>
                          {acc.note && (
                            <div className="mt-1 max-w-[200px] truncate text-[12px] text-slate-400" title={acc.note}>
                              {acc.note}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 pr-3 tabular-nums text-slate-700">
                          {acc.video_24h_count ?? 0} 条
                        </td>
                        <td className="py-3.5 pr-3 text-slate-600">
                          {formatExpiry(acc.expires_at)}
                          {acc.one_tap_ready && (
                            <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[11.5px] font-medium text-blue-600">
                              免密✓
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 pr-3 text-[13px] text-slate-500">
                          {acc.proxy?.server ? (
                            <span className="inline-flex items-center gap-1">
                              <Globe className="h-3.5 w-3.5 text-slate-400" />
                              {acc.proxy_status?.exit_ip || acc.proxy.server}
                            </span>
                          ) : (
                            '默认网络'
                          )}
                        </td>
                        <td className="py-3.5 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleAccountAction(acc.id, 'test')}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] text-slate-700 hover:bg-slate-50"
                            >
                              测试
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAccountAction(acc.id, 'keepalive')}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] text-slate-700 hover:bg-slate-50"
                            >
                              保活
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAccountAction(acc.id, 'quota')}
                              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] text-slate-700 hover:bg-slate-50"
                            >
                              查额度
                            </button>
                            {cooling && (
                              <button
                                type="button"
                                onClick={() => handleAccountAction(acc.id, 'clear-cooldown')}
                                className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[12.5px] text-amber-700 hover:bg-amber-100"
                              >
                                解冷却
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                await api.deleteMuseAccount(acc.id);
                                await refreshPool();
                                pushToast('已移除账号', 'info');
                              }}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              title="删除账号"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* External OpenAI-compatible Providers */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h2 className="text-[15px] font-bold text-slate-800">外部 OpenAI 兼容模型（支持小米 MiMo · 极速看图提示词 & AI 写作）</h2>
              <p className="mt-0.5 text-[13px] text-slate-500">
                接入后「AI 看图自动匹配提示词」和「AI 写作」将直接走外部高速 API（2–4 秒返回），不再占用 Muse 账号对话通道
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => applyProviderPreset('xiaomi')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-orange-200 bg-orange-50 px-3.5 py-2 text-[13px] font-semibold text-orange-700 hover:bg-orange-100"
              >
                <Zap className="h-4 w-4" /> 一键接入小米 MiMo
              </button>
              <button
                type="button"
                onClick={() => setShowAddProv((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-4 w-4" /> 添加外部模型
              </button>
            </div>
          </div>

          {/* Default auto-prompt vision model selector */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-100 bg-violet-50/50 px-4 py-3">
            <div>
              <div className="text-[13px] font-semibold text-violet-900">
                AI 看图自动匹配提示词默认引擎
              </div>
              <div className="text-[12px] text-violet-700/80">
                默认自动优先走外部全模态视觉模型（如小米 mimo-v2.6-flash / mimo-v2.6-pro），免抢占 Muse 视频队列；若未配置则回退 Muse Spark
              </div>
            </div>
            <select
              value={poolConfig?.vision_model || 'auto'}
              onChange={async (e) => {
                try {
                  await api.updatePoolConfig({ vision_model: e.target.value });
                  await refreshPool();
                  pushToast('已更新自动提示词视觉引擎', 'success');
                } catch (err: any) {
                  pushToast(`更新失败：${err?.message}`, 'error');
                }
              }}
              className="rounded-xl border border-violet-200 bg-white px-3 py-2 text-[13px] font-medium text-slate-700 outline-none focus:border-violet-400"
            >
              <option value="auto">自动优先外部视觉模型（推荐 · 不占 Muse）</option>
              {providers.map((p) =>
                p.models.map((m) => (
                  <option key={`${p.id}:${m}`} value={`provider:${p.id}:${m}`}>
                    固定使用：{p.name} · {m}
                  </option>
                )),
              )}
              <option value="muse-spark">仅用 Muse Spark（走 Muse 账号通道）</option>
            </select>
          </div>

          {showAddProv && (
            <div className="mb-4 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                <span className="font-semibold text-slate-500">快速预设：</span>
                <button
                  type="button"
                  onClick={() => applyProviderPreset('xiaomi')}
                  className="rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1 font-semibold text-orange-700 hover:bg-orange-100"
                >
                  小米 MiMo (视觉+写作)
                </button>
                <button
                  type="button"
                  onClick={() => applyProviderPreset('deepseek')}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                >
                  DeepSeek
                </button>
                <button
                  type="button"
                  onClick={() => applyProviderPreset('openai')}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                >
                  OpenAI / 兼容中转
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                <input
                  value={provName}
                  onChange={(e) => setProvName(e.target.value)}
                  placeholder="供应商名称（如 小米 MiMo）"
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13.5px]"
                />
                <input
                  value={provUrl}
                  onChange={(e) => setProvUrl(e.target.value)}
                  placeholder="Base URL（如 https://api.xiaomimimo.com/v1）"
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13.5px]"
                />
                <input
                  type="password"
                  value={provKey}
                  onChange={(e) => setProvKey(e.target.value)}
                  placeholder="API Key (sk-... / tp-...)"
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13.5px]"
                />
                <input
                  value={provModels}
                  onChange={(e) => setProvModels(e.target.value)}
                  placeholder="模型列表（逗号分隔，首项优先用于测试/视觉）"
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-[13.5px]"
                />
              </div>
              <p className="text-[12px] text-slate-500">
                小米 MiMo 提示：按量 Key（<code className="rounded bg-slate-200/70 px-1">sk-...</code>）默认地址为 <code className="rounded bg-slate-200/70 px-1">https://api.xiaomimimo.com/v1</code>，全模态视觉看图默认优先用 <code className="rounded bg-slate-200/70 px-1">mimo-v2.6-flash</code>（极速且便宜），也可以在上方引擎下拉框里切换到 <code className="rounded bg-slate-200/70 px-1">mimo-v2.6-pro</code> 或 <code className="rounded bg-slate-200/70 px-1">mimo-v2.6-pro-ultraspeed</code>。
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddProv(false)}
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-[13px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleAddProvider}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-blue-700"
                >
                  保存模型源
                </button>
              </div>
            </div>
          )}

          {providers.length === 0 ? (
            <div className="text-[13.5px] text-slate-400">
              暂未配置外部模型，点上方「一键接入小米 MiMo」粘入你的 API Key 即可让看图提示词和 AI 写作提速且不占 Muse 通道。
            </div>
          ) : (
            <div className="space-y-2.5">
              {providers.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 px-4 py-3 text-[13.5px]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-semibold text-slate-800">
                      <span>{p.name}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-normal text-slate-500">
                        {p.api_key_masked}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[12.5px] text-slate-400">
                      {p.base_url} · 模型：{p.models.join(', ')}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={testingProvId === p.id}
                      onClick={async () => {
                        setTestingProvId(p.id);
                        try {
                          const r = await api.testExternalProvider(p.id);
                          if (r.ok) {
                            pushToast(
                              `连通成功！${p.name} (${r.model}) 响应耗时 ${r.latency_ms}ms`,
                              'success',
                            );
                          } else {
                            pushToast(`测试失败 (${r.model})：${r.error}`, 'error');
                          }
                        } catch (err: any) {
                          pushToast(`测试异常：${err?.message}`, 'error');
                        } finally {
                          setTestingProvId(null);
                        }
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[12.5px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {testingProvId === p.id ? '测试中...' : '测试连通'}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.deleteExternalProvider(p.id);
                        await refreshPool();
                        pushToast(`已删除「${p.name}」`, 'info');
                      }}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      title="删除模型源"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
