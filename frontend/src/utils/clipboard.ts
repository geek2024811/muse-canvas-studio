/**
 * Clipboard helpers for pasting images copied from other webpages, screenshots, or local files.
 * Works via both Ctrl+V (`paste` event) and right-click / button click (`navigator.clipboard.read()`).
 */

function makePastedFilename(mime: string): string {
  const extMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'video/mp4': '.mp4',
  };
  const ext = extMap[mime.toLowerCase()] || '.png';
  const now = new Date();
  const stamp = [
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    '_',
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');
  return `pasted_${stamp}${ext}`;
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  return Boolean(target.isContentEditable);
}

export function extractClipboardPayload(ev: ClipboardEvent): {
  files: File[];
  imageUrl?: string;
} {
  const dt = ev.clipboardData;
  if (!dt) return { files: [] };

  const files: File[] = [];
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && (f.type.startsWith('image/') || f.type.startsWith('video/') || f.type.startsWith('audio/'))) {
          const named =
            f.name && f.name !== 'image.png'
              ? f
              : new File([f], makePastedFilename(f.type || 'image/png'), {
                  type: f.type || 'image/png',
                });
          files.push(named);
        }
      }
    }
  } else if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files[i];
      if (f.type.startsWith('image/') || f.type.startsWith('video/') || f.type.startsWith('audio/')) {
        files.push(f);
      }
    }
  }

  if (files.length > 0) {
    return { files };
  }

  // Fallback: some browsers copy an HTML <img src="https://..."> or direct image URL
  const html = dt.getData('text/html') || '';
  const imgSrcMatch = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
  if (imgSrcMatch?.[1]) {
    return { files: [], imageUrl: imgSrcMatch[1] };
  }

  const plain = (dt.getData('text/plain') || '').trim();
  if (
    /^https?:\/\/\S+$/i.test(plain) &&
    (/\.(?:png|jpe?g|webp|gif|mp4|mov|webm)(?:\?|$)/i.test(plain) ||
      /pbs\.twimg\.com|sns-webpic|xhscdn|douyin\.com/i.test(plain))
  ) {
    return { files: [], imageUrl: plain };
  }

  return { files: [] };
}

export async function readClipboardImage(): Promise<{
  file?: File;
  imageUrl?: string;
  error?: string;
}> {
  // Prefer modern Async Clipboard API (supported on localhost / 127.0.0.1)
  if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          const file = new File([blob], makePastedFilename(imgType), { type: imgType });
          return { file };
        }
      }
      // Check text/html or text/plain for copied image URL
      for (const item of items) {
        if (item.types.includes('text/html')) {
          const htmlBlob = await item.getType('text/html');
          const html = await htmlBlob.text();
          const m = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
          if (m?.[1]) return { imageUrl: m[1] };
        }
        if (item.types.includes('text/plain')) {
          const txtBlob = await item.getType('text/plain');
          const txt = (await txtBlob.text()).trim();
          if (/^https?:\/\/\S+$/i.test(txt)) {
            return { imageUrl: txt };
          }
        }
      }
      return { error: '剪贴板里没有检测到图片（请在网页上右键图片选「复制图片」或截图后再试）' };
    } catch {
      return {
        error: '浏览器未授予剪贴板读取权限，请直接按键盘 Ctrl+V 粘贴图片即可',
      };
    }
  }
  return { error: '当前浏览器不支持按钮直读剪贴板，请直接按键盘 Ctrl+V 粘贴图片' };
}
