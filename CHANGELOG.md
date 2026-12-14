# Changelog

## 0.1.0-pre.3

- Support DeepSeek Harness `0.3.0-rc.1` while retaining the existing `0.2.x` range.
- Copy or download annotations as Markdown with a JSON record for each comment. Exports include updated page positions and source lines when available, and flag missing or pending locations.
- Import annotations from Markdown, preserving their status and timestamps and skipping duplicates.
- Resize the PDF preview as the sidebar moves and keep the reading position when the page redraws. Improve toolbar layout in narrow panels.

## 0.1.0-pre.2

- Inspect a region or the full page from annotation time with `doc_annotation_image`. The annotation ID identifies the document and saved PDF version. This replaces `doc_render`.
- Create `.dsh-scholia/.gitignore` when writing generated files. Preserve any ignore rules already present in that directory.

## 0.1.0-pre.1

First public prerelease of DSH-Scholia for DeepSeek Harness.

- Open Typst, LaTeX, and PDF in the same sidebar reader, with search, bookmarks, and page navigation.
- Add text, area, and point annotations directly on the page. Send a batch to the current agent with an optional overall request.
- Include source locations in reviews of Typst and LaTeX documents when available. Link a compiled LaTeX PDF to its same-build SyncTeX index to include file and line references.
- Refresh changed documents on demand. Scholia restores the reading position, relocates saved annotations when possible, and keeps the previous PDF open if the refresh fails.
- Let the agent inspect pages or marked regions with `doc_render` and read saved comments with `doc_annotations`.
- Includes English and Simplified Chinese interfaces and example documents.
