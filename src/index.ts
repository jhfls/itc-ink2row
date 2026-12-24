import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import process from 'node:process';
import { checkbox, select } from '@inquirer/prompts';
import { Command, InvalidArgumentError } from 'commander';
import { createConsola } from 'consola';
import { z } from 'zod';
import { description, version } from '../package.json' with { type: 'json' };
import { imageKey, mergeOutput, readOutput, sourceColumn, writeOutput } from './csv.js';
import { createRecognizer, extractForm, formColumns } from './form.js';
import { createModel } from './model.js';
import { imagePart, imageTypes, loadTemplate } from './template.js';

const logger = createConsola();

async function findImages(inputs: string[], templatePath: string | undefined) {
  const images = new Map<string, string>();
  for (const input of inputs) {
    const info = await stat(input);
    if (info.isFile() && imageTypes.has(extname(input).toLowerCase())) {
      images.set(imageKey(input), input);
    } else if (info.isDirectory()) {
      const entries = await readdir(input, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isFile() || !imageTypes.has(extname(entry.name).toLowerCase()))
          continue;
        const path = join(input, entry.name);
        images.set(imageKey(path), path);
      }
    } else {
      throw new Error(`不是支持的答卷图片：${input}`);
    }
  }
  if (templatePath !== undefined)
    images.delete(imageKey(templatePath));
  const ordered = new Map([
    ...images.entries(),
  ].sort((left, right) => left[0].localeCompare(right[0])));
  return ordered;
}

async function selectSamples(images: Map<string, string>, requested: string[], recorded: Set<string>) {
  if (requested.length) {
    return [
      ...new Set(requested.map((path) => {
        const image = images.get(imageKey(path));
        if (!image)
          throw new Error(`样卷必须是本批次中的答卷图片：${path}`);
        return image;
      })),
    ];
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('非交互运行时请用 --sample 指定至少一张本批次的样卷图片。');

  return checkbox({
    message: '请选择要识别的答卷图片（空格选择，回车确认）',
    choices: Array.from(images.values(), value => ({ name: value, value, checked: !recorded.has(imageKey(value)) })),
  });
}

async function selectTemplate(requested: string | undefined) {
  if (requested)
    return requested;
  const files = await readdir('.', { withFileTypes: true });
  const templates = files
    .filter(file => file.isFile() && extname(file.name).toLowerCase() === '.docx')
    .map(file => file.name)
    .sort((left, right) => left.localeCompare(right));
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error('非交互运行时请用 --template 指定 DOCX 模板路径。');
  if (!templates.length)
    throw new Error('当前目录未找到 DOCX 模板，请使用 --template 指定模板路径。');
  return select({
    message: '请选择 DOCX 答卷模板',
    choices: templates.map(value => ({ name: value, value })),
  });
}

function csvCell(value: string) {
  // 避免将模型输出或文件名作为电子表格公式执行。
  const safe = /^\s*[=+\-@＝＋－＠]/u.test(value) && !/^-\d+(?:\.\d+)?$/u.test(value)
    ? `'${value}`
    : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

interface Options {
  template?: string
  extraPrompt?: string
  sample: string[]
  output: string
  concurrency: number
}

const extraPromptSchema = z.strictObject({
  extractForm: z.string(),
  recognize: z.string(),
});

async function readExtraPrompt(path: string) {
  const text = await readFile(path, 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/u, ''));
  } catch {
    throw new Error(`补充提示文件不是有效的 JSON：${path}`);
  }
  const result = extraPromptSchema.safeParse(data);
  if (!result.success)
    throw new Error(`补充提示文件格式无效：${path}\n${z.prettifyError(result.error)}`);
  return result.data;
}

async function run(inputs: string[], options: Options) {
  if (extname(options.output).toLowerCase() !== '.csv')
    throw new Error('输出路径必须以 .csv 结尾。');

  const extraPrompt = options.extraPrompt === undefined
    ? undefined
    : await readExtraPrompt(options.extraPrompt);
  const previous = await readOutput(options.output);
  const [oldHeader = [], ...oldRows] = previous;
  const sourceIndex = oldHeader.indexOf(sourceColumn);
  const recorded = new Set(oldRows.map(row => imageKey(row[sourceIndex]!)));
  const images = await findImages(inputs, options.template);
  if (!images.size)
    throw new Error('没有找到可识别的答卷图片。');
  const selectedImages = await selectSamples(images, options.sample, recorded);
  if (!selectedImages.length) {
    logger.info('未选择答卷，CSV 无需更新。');
    return;
  }
  const templatePath = await selectTemplate(options.template);
  const template = await loadTemplate(templatePath, true);
  const model = createModel();
  logger.info(`正在从 DOCX 模板提取题目：${templatePath}`);
  const form = await extractForm(model, template, extraPrompt?.extractForm);
  const columns = formColumns(form);
  logger.info(`已提取 ${form.length} 项题目和 ${columns.length} 个填写处。`);
  const recognize = createRecognizer(model, form, extraPrompt?.recognize);
  const paths = selectedImages;
  const rows: (string[] | undefined)[] = [];
  let failed = 0;
  let flagged = 0;

  function saveRow(image: string, sha256: string, result: Awaited<ReturnType<typeof recognize>>, index: number) {
    if (result.issues.length)
      flagged++;
    rows[index] = [
      image,
      sha256,
      result.issues.length ? '是' : '否',
      result.issues.map((x, i) => `${i + 1}. ${x}`).join('\n'),
      ...columns.map(({ id }) => result.fields.get(id) ?? ''),
    ];
    const progress = `[${index + 1}/${paths.length}] ${image}`;
    logger.info(`${progress}：完成`);
  }

  function saveFailure(image: string, sha256: string, error: unknown, index: number) {
    failed++;
    flagged++;
    rows[index] = recorded.has(imageKey(image))
      ? undefined
      : [
          image,
          sha256,
          '是',
          `识别失败：${errorMessage(error)}`,
          ...columns.map(() => ''),
        ];
  }

  async function recognizeRow(image: string, index: number) {
    let sha256 = '';
    try {
      const bytes = await readFile(image);
      sha256 = createHash('sha256').update(bytes).digest('hex');
      const result = await recognize(imagePart(image, bytes));
      saveRow(image, sha256, result, index);
    } catch (error) {
      saveFailure(image, sha256, error, index);
    }
  }

  await recognizeRow(paths[0]!, 0);
  let nextIndex = 1;
  const workerCount = Math.min(options.concurrency, paths.length - 1);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < paths.length) {
      const index = nextIndex++;
      await recognizeRow(paths[index]!, index);
    }
  });
  await Promise.all(workers);

  const header = [
    sourceColumn,
    '图片 SHA256',
    '需复核',
    '异常说明',
    ...columns.map(({ heading }) => heading),
  ];
  if (rows.some(Boolean)) {
    await writeOutput(options.output, (latest) => {
      const csv = mergeOutput(latest, header, rows).map(row => row.map(csvCell).join(',')).join('\r\n');
      return `\uFEFF${csv}\r\n`;
    });
  }
  logger.success(`已处理 ${paths.length} 份答卷，目标 ${options.output}（${flagged} 份需复核，其中 ${failed} 份识别失败）。\n`);
  if (failed)
    process.exitCode = 1;
}

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : String(error);
}

const program = new Command()
  .name('itc-ink2row')
  .description(description)
  .version(version, '-v, --version', '显示版本号')
  .helpOption('-h, --help', '显示帮助')
  .argument('<图片或目录...>', '同一表单的答卷图片或目录')
  .option('-t, --template <路径>', 'DOCX 空白答卷模板；省略时从当前目录选择')
  .option('--extra-prompt <路径>', '补充提示 JSON 文件路径')
  .option('-s, --sample <图片>', '指定本批次要识别的图片，可重复；省略时交互选择', (path: string, paths: string[]) => [...paths, path], [])
  .option('-o, --output <路径>', 'CSV 输出路径', 'results.csv')
  .option('-c, --concurrency <数量>', '请求并发上限', (value) => {
    const limit = Number(value);
    if (!/^\d+$/u.test(value) || !Number.isSafeInteger(limit) || limit < 1)
      throw new InvalidArgumentError('并发数必须是正整数。');
    return limit;
  }, 3)
  .addHelpText('after', `
环境变量（运行识别前均需设置）：
  OPENAI_BASE_URL   OpenAI 兼容接口地址，例如 https://api.openai.com/v1；也可填写完整的 /chat/completions 地址。
  OPENAI_API_TOKEN  接口的 API 密钥。
  OPENAI_MODEL      支持图片输入的模型 ID。

接口须支持流式 Chat Completions。请在运行命令前通过当前终端设置这些环境变量。

教程：https://github.com/jhfls/itc-ink2row/blob/main/README.md
`)
  .action(run);

program.parseAsync().catch((error: unknown) => {
  if (error instanceof Error && error.name === 'ExitPromptError') {
    logger.info('操作已取消');
    process.exitCode = 130;
  } else {
    logger.error(errorMessage(error));
    process.exitCode = 1;
  }
});
