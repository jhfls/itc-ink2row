# ITC ink2row ![最新版本](https://img.shields.io/github/v/release/jhfls/itc-ink2row) ![许可证](https://img.shields.io/github/license/jhfls/itc-ink2row) [![GitHub Stars](https://img.shields.io/github/stars/jhfls/itc-ink2row)](https://github.com/jhfls/itc-ink2row)

将手写答卷批量转为结构化数据的通用 CLI 工具。主要在 [JHFLS ITC](https://itc.jhfls.org) 内部使用。

## 功能

- 批量识别手写答卷图片（暂不支持多页）
- 从 DOCX 答卷模板提取题目和填写处
- 疑似识别异常标记
- 导出为 CSV
- 补充录入答卷，不影响之前的识别结果

## 使用

```sh
# 安装
npm install -g @jhfls/itc-ink2row
# 查看帮助
itc-ink2row --help
# 运行
itc-ink2row input --template ./空白模板.docx --sample _local-test/IMG_20261219_155833.jpg --output results.csv
itc-ink2row input --template ./空白模板.docx --concurrency 3 --output results.csv
itc-ink2row input --template ./空白模板.docx --sample ./答卷目录/答卷1.jpg --sample ./答卷目录/答卷2.jpg
```

可传入同一种表单的多个图片或目录。目录仅读取当前层的 JPEG、PNG、WebP、GIF 文件，每张图片对应一份单页答卷。题目结构从 DOCX 模板提取：传入 `--template` 指定，交互运行时也可在当前目录的 DOCX 文件中选择。未指定 `--output` 时，输出到当前目录的 `results.csv`。非交互运行须使用 `--template` 指定 DOCX 模板，并使用 `--sample` 指定至少一张要识别的图片；交互运行时可从列表选择答卷图片。

运行后，程序从 DOCX 提取正文文本，由模型据此整理完整题干、选项和填写处，并为每个填写处分配数字 ID。选择题默认按多选处理，只有明确标注单选或要求只选一项时才按单选处理。一组选择项共用一个 ID，“其他”后的补充填写处另有一个 ID。随后使用同一份题目结构逐张识别答卷。首张单独发送，返回后再按 `--concurrency`（默认 3）并发发送其余请求，以便支持提示词缓存的接口复用共享前缀。答卷图片只用于第二阶段识别，不用于提取题目。模板中的 `«姓名»`、`«班级»` 等 `«»` 内容可能是邮件合并域，应作为可填写字段保留。

可用 `--extra-prompt ./prompts.json` 为两个阶段追加提示。JSON 文件必须包含 `extractForm`（提取题目）和 `recognize`（识别答卷）两个字符串字段。不需要补充的阶段可填写 `""`：

```json
{ "extractForm": "保留题干中的小问编号。", "recognize": "将划掉的文字视为已删除。" }
```

CSV 使用 UTF-8（带 BOM），每份答卷一行，包含来源文件、是否需复核、异常说明和作答字段。作答列使用填写处 ID、原题干和字段标签，条件题未出现时留空。字迹难辨、勾选不清等会标记为需复核，便于对照原图。如果某张图片识别失败，程序仍会处理剩余图片，在 CSV 中保留失败行，并以非零状态退出。
`图片 SHA256` 列记录原始图片字节的 SHA-256。旧记录未重新识别时，该列留空；无法读取图片时也留空。

补录时使用同一个 `--output` 路径。交互选择会默认勾选 CSV 中没有记录的图片，已录入的图片仍可手动勾选以重新识别。新记录会加入原 CSV；重新识别成功会更新对应记录，失败则保留原记录。未选择图片时，不会修改 CSV。
