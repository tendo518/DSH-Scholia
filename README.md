# DSH-Scholia

**Annotate the rendered PDF in DeepSeek Harness (DSH) and ask the agent to revise your LaTeX or Typst source based on your feedback.**

English · [简体中文](README.zh-CN.md) · [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)

![A PDF annotation asks to label a point on a plot. The DeepSeek Harness Agent replies that it will update the LaTeX source.](docs/media/scholia-cover.webp)

## Features

- **Preview and read.** Open `.typ`, `.tex`, or `.pdf` from **Files** to enter the PDF reader. Search the document, follow bookmarks, or jump by page number. When the source changes or the PDF is replaced, use the floating refresh button to load the new version.
- **Annotate the page.** Select text, draw a box, or mark a point. Comments are saved with the document. When you load a new version, DSH-Scholia uses quoted text to relocate marks and flags any it cannot match.
- **Send feedback to the agent.** Submit all annotations together. When a source location is available, the review includes the file and line so the agent can go straight to the edit. The agent can also inspect a crop or a whole page to review the layout.
- **Take annotations with you.** Copy or export them as Markdown that people and programs can read. Each one carries its position on the current PDF and, when available, a source line. Import an export to add its annotations to the open document.

## Demos

### Revise from a PDF annotation

![Requesting a distance label on the PDF, then rebuilding the page to see 180 m appear between the stations](docs/media/agent-review.gif)

Add a PDF comment asking for the distance between two stations. After a local test model edits the Typst source, click **Rebuild PDF** to see `180 m` appear on the same diagram.

### Annotate a page

![Selecting a sentence, marking a diagram with the Area tool, and opening the saved annotations](docs/media/page-annotations.gif)

### Search and navigate

![Searching for a phrase across two pages, then jumping to a heading from the outline](docs/media/preview-navigation.gif)

## Quick start

1. Open this repository as a DSH workspace. In **Files**, open the [ready-to-read PDF](examples/ieee-paper.pdf), or open the [Typst example](examples/demo.typ) if you have the Typst tools installed. Document bookmarks appear under **Contents**.
2. Select text and choose **Add annotation**, or use **Area** or **Point**. Write your feedback and save it.
3. Open **Annotations**, choose a **Review template**, and select **Send to agent**. Use **Overall request** for instructions that apply to the whole batch.
4. Select **Copy all** to copy every annotation as Markdown, or **Export** in the annotations panel to download it as a file. Select **Import** to merge the annotations into the open document. Import reads the **Annotation JSON** blocks and skips duplicates. Editing only the surrounding prose leaves the imported values unchanged.

## Installation

Download the DSH-Scholia `.tgz` bundle from the **Assets** section of [GitHub Releases](https://github.com/tendo518/DSH-Scholia/releases).

### Install in the DSH app (recommended)

Open **Plugins → Add plugin** and enter the absolute path to the downloaded `.tgz`. If your DSH Host is remote, put the bundle on the Host and enter its path there.

### Install from the command line

For `dsh web`, pass the GitHub Release asset URL directly.

```sh
dsh plugin --profile web add https://github.com/tendo518/DSH-Scholia/releases/download/v0.1.0-pre.3/dsh-plugin-scholia-0.1.0-pre.3.tgz
```

You can also pass the absolute path to a downloaded bundle.

```sh
dsh plugin --profile web add /absolute/path/to/dsh-plugin-scholia-0.1.0-pre.3.tgz
```

Use `--profile desktop` when installing into the desktop app from the CLI.

### Build from source

With Node.js 22.18 or later and npm, run these commands in the repository root. Install the `.tgz` printed by `npm pack` using either method above.

```sh
npm ci
npm pack
```

## Environment and dependencies

DSH-Scholia runs in the **Document** tab of DSH `0.2.x` (starting with `0.2.2-rc.1`) and `0.3.x` (starting with `0.3.0-rc.1`). Install the tools you need on the machine running the **DSH Host**. If you connect to a remote Host, install them there.

| Use case                                     | Requirements                                                                      | What they enable                                                                                                                                                                                          |
| -------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Read and annotate an existing PDF**        | DSH                                                                               | The bundled PDF.js reader opens the document. Optional Ghostscript (`gs`) counts pages in PDFs with compressed page objects.                                                                              |
| **Preview and annotate Typst (`.typ`)**      | `typst` or `tinymist`, plus project fonts and Typst packages                      | Compile the source to PDF.                                                                                                                                                                                |
| **Include Typst source locations**           | `tinymist` and the project dependencies above                                     | Map PDF selections to source files, lines, and columns.                                                                                                                                                   |
| **Preview and annotate LaTeX (`.tex`)**      | `latexmk`, a TeX engine, and the project's classes, packages, and fonts           | Build a PDF and a SyncTeX index for source review.                                                                                                                                                        |
| **Link an existing LaTeX PDF to its source** | A same-build `.synctex.gz` or `.synctex` beside the PDF and readable source files | Choose **Link SyncTeX** in **Annotations** to include available source files and line numbers in a review. This works without a TeX installation. [PDF source linking](docs/DESIGN.md#pdf-source-linking) |

LaTeX builds default to `pdflatex`. For XeLaTeX or LuaLaTeX projects, install the engine and choose it with `% !TEX program = xelatex` or `% !TEX program = lualatex`. Install BibTeX or Biber if your project uses it.

Make the commands available to the Host, or set `typstPath`, `tinymistPath`, or `latexmkPath` in the `scholia` profile entry. [Configuration](docs/DESIGN.md#development)

## Review templates

Choose a template when sending annotations. **Default** uses the active profile settings.

| Template           | Best for                            | What the message includes                                                                                    |
| ------------------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Source review**  | Wording, formulas, cross-file edits | Available source files, line numbers, and excerpts, with page references when source mapping is unavailable. |
| **Page review**    | Figures, alignment, layout          | PDF path, page at annotation time, and selection type, with on-demand inspection of the selection or page.   |
| **Brief feedback** | Quick questions and comments        | Document path, current page, quote, and comment.                                                             |

Customize the templates with `reviewPreset`, `reviewTemplate`, or `annotationTemplate` in the `scholia` profile entry. See the [template fields](docs/DESIGN.md#review-templates) and the [example profile patch](examples/review-template.yml).

## Development and documentation

- Run `npm test` for the integration suite and `npm run format:check` to check source formatting. [Development and browser tests](docs/DESIGN.md#development)
- [Design](docs/DESIGN.md) · [To do](docs/TODO.md) · [Changelog](CHANGELOG.md)

## License

DSH-Scholia is licensed under the [MIT License](LICENSE). Vendored PDF.js browser assets are distributed under the [Apache License 2.0](vendor/pdfjs/LICENSE).
