import type { ContentPart } from './template.js';
import process from 'node:process';
import { generateText } from '@xsai/text';
import { chat } from '@xsai/text-chat';

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content.trim().replace(/^```(?:json)?(?:\r?\n)?|```$/giu, ''));
  } catch {
    throw new Error('模型未返回有效 JSON。');
  }
}

function requiredEnv(name: string) {
  const value = process.env[name]?.trim();
  if (!value)
    throw new Error(`请设置环境变量 ${name}。`);
  return value;
}

export function createModel() {
  const baseUrl = requiredEnv('OPENAI_BASE_URL');
  const token = requiredEnv('OPENAI_API_TOKEN');
  const modelId = requiredEnv('OPENAI_MODEL');
  const url = URL.parse(baseUrl);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('OPENAI_BASE_URL 必须是有效的 HTTP(S) 接口地址。');
  }
  url.pathname = url.pathname.replace(/\/chat\/completions\/*$/u, '');
  const languageModel = chat({
    baseURL: url,
    apiKey: token,
    model: modelId,
    fetch: request => fetch(request, { redirect: 'error' }),
  });

  return async (instructions: string, content: ContentPart[]) => {
    const result = await generateText(languageModel, {
      input: [
        { role: 'system', content: instructions },
        { role: 'user', content },
      ],
      signal: AbortSignal.timeout(120_000),
    });
    if (result.reason === 'length')
      throw new Error('模型回复被截断。');
    if (result.status !== 'completed' || !result.text.trim())
      throw new Error('模型接口未返回完整的文本结果。');
    return parseJson(result.text);
  };
}
