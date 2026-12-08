# Changelog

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
