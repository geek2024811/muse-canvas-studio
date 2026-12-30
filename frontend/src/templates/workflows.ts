import type { Node, Edge } from '@xyflow/react';
import type { NodeKind, WorkflowNodeData } from '../types/workflow';

export interface NodeCatalogItem {
  kind: NodeKind;
  name: string;
  shortTag: string;
  description: string;
  tagClass: string;
  minimapColor: string;
  defaultData: Partial<WorkflowNodeData>;
}

export const NODE_CATALOG: NodeCatalogItem[] = [
  {
    kind: 'text',
    name: '文本 / 小说选章',
    shortTag: '文本',
    description: '手写创意或上传整本小说 (.txt/.md/.docx) 自动切章选用',
    tagClass: 'bg-blue-500 text-white',
    minimapColor: '#3B82F6',
    defaultData: {
      title: '小说选章 / 脚本输入',
      textContent: '主角人设与场景：年轻东亚女生，城市霓虹街头，电影感自然光。',
    },
  },
  {
    kind: 'asset',
    name: '参考图 / 素材',
    shortTag: '素材',
    description: '上传本地参考图、原爆款视频或音频，连接至拆镜/出图/AI视频',
    tagClass: 'bg-indigo-500 text-white',
    minimapColor: '#6366F1',
    defaultData: {
      title: '本地参考素材',
    },
  },
  {
    kind: 'split',
    name: '视频拆镜 / 切段',
    shortTag: '拆镜',
    description: '本地 FFmpeg 免费按 10–15s 切段或按转场拆镜抽首帧，静音防串音并提取原声轨',
    tagClass: 'bg-teal-600 text-white',
    minimapColor: '#0D9488',
    defaultData: {
      title: '原片拆镜与去声预处理',
      splitMode: 'segment',
      segmentSeconds: 10,
      sceneThreshold: 0.25,
      stripAudio: true,
    },
  },
  {
    kind: 'write',
    name: 'AI 编剧 / 分镜',
    shortTag: '剧本',
    description: '优先用小米 V2.6 / 外部模型把小说章节润色成可一键展开的多镜剧本',
    tagClass: 'bg-violet-500 text-white',
    minimapColor: '#8B5CF6',
    defaultData: {
      title: 'AI 编剧润色与拆镜',
      writeMode: 'script_storyboard',
      scriptShotCount: 4,
      scriptShotDuration: 6,
      visualStyle: '电影质感写实短剧',
      chainTailFrames: true,
      prompt: '保留原章高能冲突与情绪反转，把心理描写转化为看得见的眼神、微表情和电影感镜头动作。',
      model: 'auto',
      accountId: 'auto',
    },
  },
  {
    kind: 'image',
    name: 'AI 出图',
    shortTag: '生图',
    description: '基于上游文本与参考图生成多张候选图片',
    tagClass: 'bg-amber-400 text-amber-950',
    minimapColor: '#F59E0B',
    defaultData: {
      title: '主角定妆与场景参考图',
      prompt: '按给定人设和街景生成 2 张 9:16 全身定妆参考图，高清写实光影',
      aspectRatio: '9:16',
      candidateCount: 2,
      model: 'auto',
      accountId: 'auto',
    },
  },
  {
    kind: 'pick',
    name: '选图确认',
    shortTag: '选图',
    description: '并排对比候选图并确认采用版本后放行下游',
    tagClass: 'bg-pink-500 text-white',
    minimapColor: '#EC4899',
    defaultData: {
      title: '锁定人设参考图',
      prompt: '并排对比候选图并确认采用版本后放行下游',
    },
  },
  {
    kind: 'slice',
    name: '全景切图 / 艺术连屏',
    shortTag: '切图',
    description: '本地无损或先 Muse 21:9 艺术扩图，一键切成 X 5连屏 / 小红书无缝 3连 / 九宫格高清图包',
    tagClass: 'bg-fuchsia-600 text-white',
    minimapColor: '#C026D3',
    defaultData: {
      title: '全景艺术多连屏切图',
      sliceMode: 'muse_panorama',
      sliceLayout: 'horizontal_5',
      panelAspect: '9:19',
      gutterPct: 1.5,
      hdUpscale: true,
      artStyle: 'dark_fantasy',
      prompt: '',
      accountId: 'auto',
    },
  },
  {
    kind: 'video',
    name: 'AI 视频',
    shortTag: '视频',
    description: '结合选中图片与镜头描述生成短视频片段',
    tagClass: 'bg-rose-500 text-white',
    minimapColor: '#F43F5E',
    defaultData: {
      title: 'AI 短视频镜头',
      prompt: '以 @Image1 为主角，9:16 竖屏，约 10 秒一镜到底流畅运动，自然跟拍。',
      aspectRatio: '9:16',
      duration: 10,
      videoMode: 'auto',
      model: 'auto',
      accountId: 'auto',
    },
  },
  {
    kind: 'space',
    name: 'Muse 空间',
    shortTag: '空间',
    description: '绑定账号下的 Muse Space，支持上游投喂更新、静态沙箱预览与隔离打开',
    tagClass: 'bg-purple-500 text-white',
    minimapColor: '#A855F7',
    defaultData: {
      title: 'Muse 创意看板空间',
      prompt: '汇总上游分镜文本与定妆图，生成可预览的 HTML 交互分镜板',
      accountId: 'auto',
    },
  },
  {
    kind: 'export',
    name: '导出成品',
    shortTag: '导出',
    description: '汇总选中的图片、视频或文稿并批量导出原件',
    tagClass: 'bg-cyan-500 text-white',
    minimapColor: '#06B6D4',
    defaultData: {
      title: '30s 成片自动拼接',
      prompt: '汇总选中的图片、视频或文稿，FFmpeg 自动拼接成片并批量导出原件',
      stitchMode: 'concat_normalize',
    },
  },
  {
    kind: 'group',
    name: '分组框',
    shortTag: '分组',
    description: '整理画布区域与章节结构（不消耗执行配额）',
    tagClass: 'bg-slate-400 text-white',
    minimapColor: '#94A3B8',
    defaultData: {
      title: '分镜视频并行区',
      groupColor: '#EFF6FF',
    },
  },
];

export const NODE_CATALOG_MAP: Record<NodeKind, NodeCatalogItem> = NODE_CATALOG.reduce(
  (acc, item) => {
    acc[item.kind] = item;
    return acc;
  },
  {} as Record<NodeKind, NodeCatalogItem>,
);

/** Crisp inline SVG poster so default template looks alive immediately even before first run */
export const DEMO_STREET_POSTER_1 =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="320" viewBox="0 0 540 320">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e1b4b"/>
      <stop offset="45%" stop-color="#312e81"/>
      <stop offset="100%" stop-color="#7c2d12"/>
    </linearGradient>
    <linearGradient id="neon" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#f59e0b"/>
      <stop offset="100%" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <rect width="540" height="320" fill="url(#bg)"/>
  <g opacity="0.22" stroke="#fbbf24" stroke-width="2">
    <path d="M20 40 L120 110 L60 220 L180 280"/>
    <circle cx="90" cy="95" r="34" fill="none"/>
    <rect x="385" y="45" width="110" height="70" rx="8" fill="none" stroke="#38bdf8"/>
  </g>
  <rect x="30" y="210" width="130" height="90" rx="8" fill="#0f172a" opacity="0.55"/>
  <rect x="380" y="185" width="135" height="115" rx="8" fill="#0f172a" opacity="0.55"/>
  <g transform="translate(215, 22)">
    <ellipse cx="55" cy="46" rx="22" ry="26" fill="#fde68a"/>
    <path d="M33 42 C33 18, 77 18, 77 42 C72 28, 38 28, 33 42Z" fill="#0f172a"/>
    <path d="M72 28 C95 22, 102 52, 92 78 C84 58, 78 44, 72 38Z" fill="#0f172a"/>
    <path d="M20 88 C24 72, 86 72, 90 88 L104 160 L78 164 L72 132 L38 132 L32 164 L6 160 Z" fill="#111827" stroke="#334155" stroke-width="2"/>
    <rect x="39" y="132" width="32" height="22" rx="4" fill="#fcd34d" opacity="0.9"/>
    <path d="M28 156 L82 156 L92 276 L58 276 L55 215 L52 276 L18 276 Z" fill="#1e293b"/>
    <rect x="20" y="274" width="30" height="12" rx="5" fill="#f8fafc"/>
    <rect x="60" y="274" width="30" height="12" rx="5" fill="#f8fafc"/>
  </g>
  <rect x="18" y="16" width="128" height="24" rx="12" fill="rgba(15,23,42,0.7)"/>
  <text x="82" y="32" fill="#f8fafc" font-size="11" font-family="sans-serif" text-anchor="middle">9:16 街头定妆 · 方案 A</text>
  <rect x="18" y="284" width="160" height="6" rx="3" fill="url(#neon)" opacity="0.85"/>
</svg>`);

export const DEMO_STREET_POSTER_2 =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="320" viewBox="0 0 540 320">
  <defs>
    <linearGradient id="bg2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="55%" stop-color="#1e3a5f"/>
      <stop offset="100%" stop-color="#064e3b"/>
    </linearGradient>
  </defs>
  <rect width="540" height="320" fill="url(#bg2)"/>
  <g opacity="0.24" stroke="#38bdf8" stroke-width="2">
    <line x1="0" y1="240" x2="540" y2="170"/>
    <line x1="40" y1="0" x2="210" y2="320"/>
    <circle cx="430" cy="95" r="46" fill="none" stroke="#34d399"/>
  </g>
  <g transform="translate(215, 22)">
    <ellipse cx="55" cy="46" rx="22" ry="26" fill="#fde68a"/>
    <path d="M33 42 C33 18, 77 18, 77 42 C72 28, 38 28, 33 42Z" fill="#0f172a"/>
    <path d="M72 28 C98 18, 108 48, 95 72 C86 52, 78 44, 72 38Z" fill="#0f172a"/>
    <path d="M18 88 C24 72, 86 72, 92 88 L108 158 L80 162 L72 132 L38 132 L30 162 L4 158 Z" fill="#0f172a" stroke="#475569" stroke-width="2"/>
    <rect x="39" y="132" width="32" height="22" rx="4" fill="#fde68a" opacity="0.9"/>
    <path d="M28 156 L82 156 L92 276 L58 276 L55 215 L52 276 L18 276 Z" fill="#1f2937"/>
    <rect x="20" y="274" width="30" height="12" rx="5" fill="#f8fafc"/>
    <rect x="60" y="274" width="30" height="12" rx="5" fill="#f8fafc"/>
  </g>
  <rect x="18" y="16" width="128" height="24" rx="12" fill="rgba(15,23,42,0.7)"/>
  <text x="82" y="32" fill="#f8fafc" font-size="11" font-family="sans-serif" text-anchor="middle">9:16 街头定妆 · 方案 B</text>
</svg>`);

export function createStreetDanceTemplate(): {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
} {
  const nodes: Node<WorkflowNodeData>[] = [
    {
      id: 'node_text_1',
      type: 'workflowNode',
      position: { x: 40, y: 245 },
      data: {
        kind: 'text',
        title: '人设与场景设定',
        textContent:
          '主角人设与场景：同一位年轻东亚女生，高马尾、微碎刘海，身穿黑色短款露脐连帽卫衣、黑色工装休闲长裤与黑白低帮板鞋；背景为涂鸦砖墙巷口与暖色调街灯，手持轻微动态感。',
        status: 'idle',
      },
    },
    {
      id: 'node_img_1',
      type: 'workflowNode',
      position: { x: 355, y: 205 },
      data: {
        kind: 'image',
        title: '主角定妆与场景参考图',
        prompt: '按你给的人设和街景来生成 2 张 9:16 全身定妆参考图，电影级写实光影，服装与面容高度一致',
        aspectRatio: '9:16',
        candidateCount: 2,
        model: 'auto',
        accountId: 'auto',
        previewUrl: DEMO_STREET_POSTER_1,
        status: 'idle',
      },
    },
    {
      id: 'node_pick_1',
      type: 'workflowNode',
      position: { x: 675, y: 205 },
      data: {
        kind: 'pick',
        title: '锁定人设参考图',
        prompt: '并排对比候选图并确认采用版本后放行下游',
        previewUrl: DEMO_STREET_POSTER_1,
        status: 'idle',
      },
    },
    {
      id: 'node_vid_1',
      type: 'workflowNode',
      position: { x: 1010, y: 35 },
      data: {
        kind: 'video',
        title: '镜头 1 · 回眸起舞 (0-10s)',
        prompt: '以 @Image1 为主角，9:16 竖屏，约 10 秒一镜到底：女生转身回眸微笑，随鼓点利落起舞，手持微推进镜头。',
        aspectRatio: '9:16',
        duration: 10,
        videoMode: 'auto',
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
        statusMessage: '等待运行：生成 0-10s 街舞开场镜头',
      },
    },
    {
      id: 'node_vid_2',
      type: 'workflowNode',
      position: { x: 1010, y: 240 },
      data: {
        kind: 'video',
        title: '镜头 2 · 滑步与手势互动 (10-20s)',
        prompt: '延续 @Image1 主角形象，9:16 竖屏，10 秒连续滑步与手势律动，环绕低角度仰拍，街灯霓虹光斑穿梭。',
        aspectRatio: '9:16',
        duration: 10,
        videoMode: 'auto',
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
        statusMessage: '等待运行：多账号池可与镜头 1 并行生成',
      },
    },
    {
      id: 'node_vid_3',
      type: 'workflowNode',
      position: { x: 1010, y: 445 },
      data: {
        kind: 'video',
        title: '镜头 3 · 跳跃与贴近定格 (20-30s)',
        prompt: '延续 @Image1 主角形象，9:16 竖屏，10 秒高能跳跃落拍并贴近镜头酷飒定格，浅景深电影质感。',
        aspectRatio: '9:16',
        duration: 10,
        videoMode: 'auto',
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
        statusMessage: '等待运行：多账号池可并行加速出片',
      },
    },
    {
      id: 'node_export_1',
      type: 'workflowNode',
      position: { x: 1365, y: 248 },
      data: {
        kind: 'export',
        title: '30s 成片自动拼接',
        prompt: '汇总选中的图片、视频或文稿并批量导出原件',
        stitchMode: 'concat_normalize',
        status: 'idle',
      },
    },
  ];

  const edges: Edge[] = [
    { id: 'e_text_img', source: 'node_text_1', target: 'node_img_1', type: 'default' },
    { id: 'e_img_pick', source: 'node_img_1', target: 'node_pick_1', type: 'default' },
    { id: 'e_pick_vid1', source: 'node_pick_1', target: 'node_vid_1', type: 'default' },
    { id: 'e_pick_vid2', source: 'node_pick_1', target: 'node_vid_2', type: 'default' },
    { id: 'e_pick_vid3', source: 'node_pick_1', target: 'node_vid_3', type: 'default' },
    { id: 'e_vid1_exp', source: 'node_vid_1', target: 'node_export_1', type: 'default' },
    { id: 'e_vid2_exp', source: 'node_vid_2', target: 'node_export_1', type: 'default' },
    { id: 'e_vid3_exp', source: 'node_vid_3', target: 'node_export_1', type: 'default' },
  ];

  return { nodes, edges };
}

/** Route 1: Direct Video Character Swap / Style Transfer (@Video1 + @Image1 edit mode) */
export function createViralSwapTemplate(): {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
} {
  const nodes: Node<WorkflowNodeData>[] = [
    {
      id: 'vs_src_vid',
      type: 'workflowNode',
      position: { x: 40, y: 80 },
      data: {
        kind: 'asset',
        title: '原爆款视频 (上传 MP4)',
        prompt: '点击右侧抽屉上传你要复刻的爆款原视频（≤15s 可整段直换，长片由拆镜自动切段多号并行）',
        status: 'idle',
      },
    },
    {
      id: 'vs_char_img',
      type: 'workflowNode',
      position: { x: 390, y: 310 },
      data: {
        kind: 'asset',
        title: '新主角定妆参考图',
        prompt: '上传清晰的正面单人参考图作为 @Image1（避免拼图四视图）',
        previewUrl: DEMO_STREET_POSTER_1,
        status: 'idle',
      },
    },
    {
      id: 'vs_split',
      type: 'workflowNode',
      position: { x: 390, y: 80 },
      data: {
        kind: 'split',
        title: '切段与静音防串音 (0消耗)',
        splitMode: 'segment',
        segmentSeconds: 6,
        sceneThreshold: 0.25,
        stripAudio: true,
        status: 'idle',
      },
    },
    {
      id: 'vs_edit_vid',
      type: 'workflowNode',
      position: { x: 750, y: 180 },
      data: {
        kind: 'video',
        title: '视频直换主角 · 第 1 段 (edit)',
        prompt:
          '@Video1 是输入视频。将 @Video1 中出镜的女生完整替换为 @Image1 中的新主角（必须严格换成 @Image1 的五官脸型、发型与衣服款式，严禁保留原人物的脸和旧衣服），彻底清除手机顶部状态栏、水印和字幕；仅保留 @Video1 的镜头角度、动作节奏与背景环境。',
        aspectRatio: 'auto',
        autoDuration: true,
        autoPrompt: true,
        duration: 6,
        videoMode: 'edit',
        segmentIndex: 1,
        model: 'muse-video-2.0',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'vs_export',
      type: 'workflowNode',
      position: { x: 1120, y: 180 },
      data: {
        kind: 'export',
        title: '复刻成片拼接 + 回填原声',
        prompt: '按原片节奏卡拍拼接全部换角片段，并自动回填原爆款音频 / BGM',
        stitchMode: 'concat_normalize',
        trimToSourceDuration: true,
        restoreOriginalAudio: true,
        status: 'idle',
      },
    },
  ];
  const edges: Edge[] = [
    { id: 'vs_e1', source: 'vs_src_vid', target: 'vs_split', type: 'default' },
    { id: 'vs_e2', source: 'vs_split', target: 'vs_edit_vid', type: 'default' },
    { id: 'vs_e3', source: 'vs_char_img', target: 'vs_edit_vid', type: 'default' },
    { id: 'vs_e4', source: 'vs_edit_vid', target: 'vs_export', type: 'default' },
  ];
  return { nodes, edges };
}

/** Route 2: Scene Split -> Composition-locked Keyframe Repaint -> Pick Gate -> I2V */
export function createViralRemakeI2VTemplate(): {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
} {
  const nodes: Node<WorkflowNodeData>[] = [
    {
      id: 'vr_src_vid',
      type: 'workflowNode',
      position: { x: 30, y: 70 },
      data: {
        kind: 'asset',
        title: '原爆款视频 (上传 MP4)',
        prompt: '上传多镜快切或需换人又换景的原爆款视频',
        status: 'idle',
      },
    },
    {
      id: 'vr_char_img',
      type: 'workflowNode',
      position: { x: 375, y: 300 },
      data: {
        kind: 'asset',
        title: '新主角锚点图',
        prompt: '上传新主角单人清晰正面照，锁死人脸与服装',
        previewUrl: DEMO_STREET_POSTER_1,
        status: 'idle',
      },
    },
    {
      id: 'vr_split',
      type: 'workflowNode',
      position: { x: 375, y: 70 },
      data: {
        kind: 'split',
        title: '按转场拆镜抽首帧 (0消耗)',
        splitMode: 'scene',
        segmentSeconds: 6,
        sceneThreshold: 0.25,
        stripAudio: true,
        status: 'idle',
      },
    },
    {
      id: 'vr_repaint',
      type: 'workflowNode',
      position: { x: 725, y: 170 },
      data: {
        kind: 'image',
        title: '锁机位重绘新首帧 · 镜头 1',
        prompt:
          '严格保持 @Image1 的镜头构图、景别角度、室内环境与人物动作姿势，将画面人物完整替换为 @Image2 中的新主角（完全采用 @Image2 的人脸五官、发型和服装，严禁保留原图人物的脸和衣服），升级为电影感高清画质，彻底去除手机状态栏、水印与字幕。',
        aspectRatio: 'auto',
        autoPrompt: true,
        candidateCount: 2,
        segmentIndex: 1,
        model: 'muse-image-2.0',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'vr_pick',
      type: 'workflowNode',
      position: { x: 1075, y: 170 },
      data: {
        kind: 'pick',
        title: '首帧选图把关 (防穿帮)',
        prompt: '先核验重绘首帧人脸、服装与构图，确认零穿帮再放行下游视频生成',
        status: 'idle',
      },
    },
    {
      id: 'vr_vid',
      type: 'workflowNode',
      position: { x: 1425, y: 170 },
      data: {
        kind: 'video',
        title: '首帧锁死图生视频 · 镜头 1',
        prompt: '以 @Image1 为起始首帧自然动起来，保持人物五官、发型与服装高度一致，运镜流畅电影质感。',
        aspectRatio: 'auto',
        autoDuration: true,
        autoPrompt: true,
        duration: 6,
        videoMode: 'auto',
        segmentIndex: 1,
        model: 'muse-video-2.0',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'vr_export',
      type: 'workflowNode',
      position: { x: 1775, y: 170 },
      data: {
        kind: 'export',
        title: '卡拍裁切拼接 + 原声回填',
        prompt: '按原爆款每镜时长卡拍裁切拼接，并自动回填原片 BGM / 音轨',
        stitchMode: 'concat_normalize',
        trimToSourceDuration: true,
        restoreOriginalAudio: true,
        status: 'idle',
      },
    },
  ];
  const edges: Edge[] = [
    { id: 'vr_e1', source: 'vr_src_vid', target: 'vr_split', type: 'default' },
    { id: 'vr_e2', source: 'vr_split', target: 'vr_repaint', type: 'default' },
    { id: 'vr_e3', source: 'vr_char_img', target: 'vr_repaint', type: 'default' },
    { id: 'vr_e4', source: 'vr_repaint', target: 'vr_pick', type: 'default' },
    { id: 'vr_e5', source: 'vr_pick', target: 'vr_vid', type: 'default' },
    { id: 'vr_e6', source: 'vr_vid', target: 'vr_export', type: 'default' },
  ];
  return { nodes, edges };
}

export function createEcommerceTemplate(): {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
} {
  const nodes: Node<WorkflowNodeData>[] = [
    {
      id: 'ec_text_1',
      type: 'workflowNode',
      position: { x: 40, y: 150 },
      data: {
        kind: 'text',
        title: '产品卖点与脚本',
        textContent: '极简磨砂银便携咖啡机，主打 30 秒冷热双萃、户外露营与办公桌双场景，高级感冷暖光影。',
        status: 'idle',
      },
    },
    {
      id: 'ec_write_1',
      type: 'workflowNode',
      position: { x: 350, y: 150 },
      data: {
        kind: 'write',
        title: 'AI 分镜脚本拆解',
        prompt: '将上游卖点拆解为 2 条 8 秒商业特写视频分镜，突出油脂流淌与雾气细节。',
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'ec_img_1',
      type: 'workflowNode',
      position: { x: 660, y: 150 },
      data: {
        kind: 'image',
        title: '商品主视觉静帧',
        prompt: '9:16 商业广告棚拍，便携磨砂银咖啡机置于原木露营桌，清晨阳光透过松林，生成 2 张候选图。',
        aspectRatio: '9:16',
        candidateCount: 2,
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'ec_pick_1',
      type: 'workflowNode',
      position: { x: 970, y: 150 },
      data: {
        kind: 'pick',
        title: '主视觉选图确认',
        prompt: '锁定最满意的商品静帧，确保下游镜头商品外观一致',
        status: 'idle',
      },
    },
    {
      id: 'ec_vid_1',
      type: 'workflowNode',
      position: { x: 1290, y: 50 },
      data: {
        kind: 'video',
        title: '镜头 1 · 萃取拉丝特写 (8s)',
        prompt: '@Image1 的咖啡机开启萃取，浓郁金黄咖啡油脂缓慢注入透明杯，微距慢动作。',
        aspectRatio: '9:16',
        duration: 8,
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'ec_vid_2',
      type: 'workflowNode',
      position: { x: 1290, y: 260 },
      data: {
        kind: 'video',
        title: '镜头 2 · 氛围环拍定格 (8s)',
        prompt: '围绕 @Image1 咖啡机平滑弧形运镜，晨雾与光线流动，画面干净高级。',
        aspectRatio: '9:16',
        duration: 8,
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'ec_export_1',
      type: 'workflowNode',
      position: { x: 1620, y: 155 },
      data: {
        kind: 'export',
        title: '16s 商业广告成片',
        prompt: '拼接双镜头并导出高清 MP4 与原素材包',
        stitchMode: 'concat_normalize',
        status: 'idle',
      },
    },
  ];
  const edges: Edge[] = [
    { id: 'ec_e1', source: 'ec_text_1', target: 'ec_write_1', type: 'default' },
    { id: 'ec_e2', source: 'ec_write_1', target: 'ec_img_1', type: 'default' },
    { id: 'ec_e3', source: 'ec_img_1', target: 'ec_pick_1', type: 'default' },
    { id: 'ec_e4', source: 'ec_pick_1', target: 'ec_vid_1', type: 'default' },
    { id: 'ec_e5', source: 'ec_pick_1', target: 'ec_vid_2', type: 'default' },
    { id: 'ec_e6', source: 'ec_vid_1', target: 'ec_export_1', type: 'default' },
    { id: 'ec_e7', source: 'ec_vid_2', target: 'ec_export_1', type: 'default' },
  ];
  return { nodes, edges };
}

/** Novel Chapter -> Xiaomi MiMo Screenwriter Storyboard -> Character(3-View) + Scene Refs -> Multi-shot Drama */
export function createNovelDramaTemplate(): {
  nodes: Node<WorkflowNodeData>[];
  edges: Edge[];
} {
  const nodes: Node<WorkflowNodeData>[] = [
    {
      id: 'nd_novel',
      type: 'workflowNode',
      position: { x: 48, y: 80 },
      data: {
        kind: 'text',
        title: '小说导入与选章',
        textContent:
          '第一章 雨夜重逢\n\n深秋的雨拍打着咖啡馆的落地窗。林婉儿推门而入，米色风衣肩头沾着水珠，目光瞬间定格在靠窗角落那个熟悉的背影上。那人缓缓放下咖啡杯，转过头来，昏黄的吊灯光落在他冷峻的侧脸上：“五年了，你终于肯来见我。”林婉儿握紧手包，指节微微发白，嘴角却勾起一抹冷静的弧度。',
        status: 'idle',
      },
    },
    {
      id: 'nd_script',
      type: 'workflowNode',
      position: { x: 476, y: 80 },
      data: {
        kind: 'write',
        title: 'AI 编剧润色与拆镜',
        writeMode: 'script_storyboard',
        scriptShotCount: 4,
        scriptShotDuration: 6,
        visualStyle: '电影质感都市悬疑短剧',
        chainTailFrames: true,
        prompt: '把选中的小说章节润色成紧凑有戏剧张力的 4 镜短剧分镜，突出人物眼神特写、雨夜光影和情绪反转。',
        model: 'auto',
        accountId: 'auto',
        status: 'idle',
      },
    },
    {
      id: 'nd_char',
      type: 'workflowNode',
      position: { x: 476, y: 340 },
      data: {
        kind: 'asset',
        assetCategory: 'character',
        title: '主角人物卡 (@Image1 · 人物库选/三视图)',
        prompt: '从「人物库」选定主角定妆照或三视图作为 @Image1，锁死全集人脸与穿搭',
        previewUrl: DEMO_STREET_POSTER_1,
        status: 'idle',
      },
    },
    {
      id: 'nd_scene',
      type: 'workflowNode',
      position: { x: 476, y: 660 },
      data: {
        kind: 'asset',
        assetCategory: 'scene',
        title: '主场景底图 (@Image2 · 场景库选)',
        prompt: '从「场景库」选定或用 Muse AI 生成纯环境空镜作为 @Image2，确保全集场景光影统一',
        status: 'idle',
      },
    },
  ];
  const edges: Edge[] = [
    { id: 'nd_e1', source: 'nd_novel', target: 'nd_script', type: 'default' },
  ];
  return { nodes, edges };
}
