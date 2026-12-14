# DSH-Scholia

**在 DeepSeek Harness（DSH）中直接批注排版后的 PDF，让 Agent 按你的意见修改 LaTeX 或 Typst 源码。**

[English](README.md) · 简体中文 · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

![PDF 批注要求给曲线上的标记点加标签，DeepSeek Harness 的 Agent 回复会更新 LaTeX 源码。](docs/media/scholia-cover.webp)

## 核心功能

- **预览与阅读。** 从 **文件** 面板打开 `.typ`、`.tex` 或 `.pdf`，即可进入 PDF 阅读视图，支持全文查找、目录导航和页码跳转。源码更新或 PDF 文件被替换后，点击阅读区的浮动按钮加载新版。
- **直接在页面上批注。** 支持划词、框选和点选，批注会随文档保存。加载新版时，DSH-Scholia 会根据引文尝试重新定位批注，并标出无法匹配的条目。
- **把修改意见交给 Agent。** 一次发送整批批注。定位成功时，源码审阅会附上文件和行号，Agent 可以直接找到要改的位置。需要检查排版时，Agent 也可以按需查看选区裁图或整页。
- **批注可以带走。** 批注能复制或导出为 Markdown，人和程序都能读。每条批注都带有它在当前 PDF 上的位置，能定位到源码时还会附上源码行号。导入导出文件，可以把其中的批注添加到当前文档。

## 功能演示

### 从 PDF 批注到改稿

![在 PDF 上批注要求标注站点间距，重建后图中显示新增的 180 m](docs/media/agent-review.gif)

在 PDF 上批注，要求标出两站间距。本地测试模型修改 Typst 源码后，点击 **重建 PDF**，就能在同一处看到新增的 `180 m`。

### 在页面上添加批注

![选择文字并为图示添加框选批注，再展开列表查看两条批注](docs/media/page-annotations.gif)

### 全文查找与目录导航

![在两页文档中查找短语，再通过目录跳转到章节](docs/media/preview-navigation.gif)

## 快速上手

1. 在 DSH 中将本仓库作为工作区打开。在 **文件** 面板打开[已编译的 PDF 示例](examples/ieee-paper.pdf)，或用已配置的 Typst 环境打开 [Typst 示例](examples/demo.typ)。有书签的文档会在 **目录** 中显示书签。
2. 选中文字后点击 **添加批注**，也可以使用 **框选** 或 **点选**。填写修改意见并保存。
3. 展开 **批注**，选择 **批注模板**，再点击 **发送给 Agent**。多条批注有共同要求时，可以填写 **整批要求**。
4. 点击 **复制全部** 把所有批注复制为 Markdown，或在批注面板点击 **导出** 保存为文件。点击 **导入** 可将批注合并到当前文档，已有的会跳过。导入读取每条批注下的 **Annotation JSON** 代码块，只修改上方的正文不会改变导入结果。

## 安装

DSH-Scholia 通过 `.tgz` 插件包分发，可从 [GitHub Releases](https://github.com/tendo518/DSH-Scholia/releases) 的 **Assets** 下载。

### 界面安装（推荐）

打开 **插件 → 添加插件**，填入已下载 `.tgz` 的绝对路径。如果连接的是远程 DSH Host，请先把安装包放到 Host 上，再填远端路径。

### 命令行安装

使用 `dsh web` 时，可以直接传入 GitHub Release 附件的下载地址。

```sh
dsh plugin --profile web add https://github.com/tendo518/DSH-Scholia/releases/download/v0.1.0-pre.3/dsh-plugin-scholia-0.1.0-pre.3.tgz
```

也可以传入已下载安装包的绝对路径。

```sh
dsh plugin --profile web add /absolute/path/to/dsh-plugin-scholia-0.1.0-pre.3.tgz
```

用 CLI 安装到桌面版时，把 `--profile web` 改为 `--profile desktop`。

### 从源码构建

使用 Node.js 22.18 或更新版本及 npm，在仓库根目录运行以下命令。按上述方式安装 `npm pack` 输出的 `.tgz` 文件。

```sh
npm ci
npm pack
```

## 运行环境与依赖

DSH-Scholia 运行在 DSH 的 **文档** 标签页，支持 `0.2.x`（从 `0.2.2-rc.1` 起）和 `0.3.x`（从 `0.3.0-rc.1` 起）。按需在运行 **DSH Host** 的机器上安装下列依赖。连接远程 Host 时，依赖装在远端。

| 使用场景                       | 所需依赖                                                            | 用途                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **直接阅读和批注 PDF**         | DSH                                                                 | 内置 PDF.js 负责阅读。可选的 Ghostscript（`gs`）能为页对象经过压缩的 PDF 统计页数。                                                |
| **预览和批注 Typst（`.typ`）** | `typst` 或 `tinymist`，以及项目需要的字体和 Typst 包                | 将源码编译为 PDF。                                                                                                                 |
| **附上 Typst 源码位置**        | `tinymist` 和上述项目依赖                                           | 将 PDF 选区映射到源文件、行号和列号。                                                                                              |
| **预览和批注 LaTeX（`.tex`）** | `latexmk`、TeX 引擎，以及项目需要的文档类、宏包和字体               | 生成 PDF 和用于源码审阅的 SyncTeX 索引。                                                                                           |
| **关联已有 LaTeX PDF 的源码**  | PDF 同目录下的同次构建索引（`.synctex.gz` 或 `.synctex`）和可读源码 | 在 **批注** 面板点击 **关联 SyncTeX**，审阅时即可附上可用的文件和行号。无需安装 TeX。[关联说明](docs/DESIGN.md#pdf-source-linking) |

LaTeX 默认使用 `pdflatex`。如果项目用 XeLaTeX 或 LuaLaTeX，请安装对应引擎，并通过 `% !TEX program = xelatex` 或 `% !TEX program = lualatex` 指定。按项目需要安装 BibTeX 或 Biber。

确保 Host 能找到上述命令。也可以在 `scholia` 的 profile 配置中通过 `typstPath`、`tinymistPath` 或 `latexmkPath` 指定可执行文件。[配置说明](docs/DESIGN.md#development)

## 批注模板

发送前可以按审阅任务选择模板。**默认** 沿用当前 profile 的设置。

| 模板         | 适用场景                       | 附带上下文                                               |
| ------------ | ------------------------------ | -------------------------------------------------------- |
| **源码审阅** | 措辞润色、公式修改、跨文件调整 | 可用的源码文件、行号和片段。定位失败时附页面信息。       |
| **页面审阅** | 图表调整、元素对齐、版面排布   | PDF 路径、批注时的页码和选区类型，可按需查看选区或整页。 |
| **精简反馈** | 简短提问或单点意见             | 文档路径、当前页码、引文和批注内容。                     |

可在 `scholia` 配置中通过 `reviewPreset`、`reviewTemplate` 和 `annotationTemplate` 自定义。参见[模板字段说明](docs/DESIGN.md#review-templates)与[配置示例](examples/review-template.yml)。

## 开发与文档

- 运行 `npm test` 执行集成测试，运行 `npm run format:check` 检查代码格式。[开发与浏览器测试](docs/DESIGN.md#development)
- [设计文档](docs/DESIGN.md) · [待办事项](docs/TODO.md) · [变更日志](CHANGELOG.md)

## 许可

DSH-Scholia 使用 [MIT 许可证](LICENSE)。随包提供的 PDF.js 浏览器资源使用 [Apache 2.0 许可证](vendor/pdfjs/LICENSE)。
