import type { ImagePart, TextPart } from '@xsai/text';
import type { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

export const imageTypes = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);

export type ContentPart = TextPart | ImagePart;

export function imagePart(path: string, bytes: Buffer): ImagePart {
  const mime = imageTypes.get(extname(path).toLowerCase());
  if (!mime)
    throw new Error(`不支持的图片格式：${path}`);
  if (!bytes.length)
    throw new Error('图片为空。');
  return {
    type: 'image',
    data: `data:${mime};base64,${bytes.toString('base64')}`,
  };
}

export async function loadTemplate(path: string, requireDocx = false): Promise<ContentPart> {
  const extension = extname(path).toLowerCase();
  if (requireDocx && extension !== '.docx')
    throw new Error(`表单模板必须是 DOCX 文件：${path}`);
  if (imageTypes.has(extension))
    return imagePart(path, await readFile(path));

  const file = Bun.file(path);
  let text: string;
  switch (extension) {
    case '.txt':
    case '.md':
    case '.markdown':
      text = await file.text();
      break;
    case '.docx': {
      const { default: mammoth } = await import('mammoth');
      const result = await mammoth.extractRawText({ path });
      text = result.value;
      break;
    }
    default:
      throw new Error(`不支持的模板格式：${path}`);
  }
  if (!text.trim())
    throw new Error(`模板没有可读取的文本：${path}。扫描件可改用图片模板。`);
  return { type: 'text', text };
}
