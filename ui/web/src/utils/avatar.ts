import { isCustomAvatarImage } from '@dabai/shared';

export const DEFAULT_DABAI_AVATAR_URL = '/avatar.jpg';
export const CLASSIC_DABAI_AVATAR_URL = '/avatar-classic.jpg';
export const STARE_DABAI_AVATAR_URL = '/avatar-stare.png';

const MAX_AVATAR_DATA_URL_CHARS = 115_000;

/**
 * 解析大白（默认助手）实际渲染的图片地址：
 * 支持自定义图片与全部内置大白形象（dabai / dabai-classic / dabai-stare）。
 */
export function resolveDabaiAvatarSrc(avatar?: string | null): string {
  if (avatar === 'dabai-classic') return CLASSIC_DABAI_AVATAR_URL;
  if (avatar === 'dabai-stare') return STARE_DABAI_AVATAR_URL;
  return avatar && isCustomAvatarImage(avatar) ? avatar : DEFAULT_DABAI_AVATAR_URL;
}

/**
 * 将用户选择的本地图片居中裁剪为正方形并压缩为 Data URL，
 * 自动控制体积严格低于后端 120,000 字符上限。
 */
export function compressAvatarImage(file: File, targetSize = 256): Promise<string> {
  if (!file.type.startsWith('image/')) {
    return Promise.reject(new Error('请选择 JPG / PNG / WebP 等图片文件'));
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('无法解析该图片'));
      img.onload = () => {
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;

        const render = (size: number, quality: number): string | null => {
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          return canvas.toDataURL('image/jpeg', quality);
        };

        const attempts: Array<[number, number]> = [
          [targetSize, 0.86],
          [Math.min(targetSize, 224), 0.78],
          [Math.min(targetSize, 176), 0.7],
        ];

        for (const [size, quality] of attempts) {
          const dataUrl = render(size, quality);
          if (!dataUrl) {
            reject(new Error('浏览器不支持图片处理'));
            return;
          }
          if (dataUrl.length <= MAX_AVATAR_DATA_URL_CHARS) {
            resolve(dataUrl);
            return;
          }
        }

        reject(new Error('图片压缩后仍然过大，请换一张小一点的图片'));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
