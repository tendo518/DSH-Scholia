# Changelog

## Unreleased

- Use `doc_annotation_image` to inspect the region or page from annotation time by annotation ID. This replaces the `doc_render` agent tool.

## 0.1.0-pre.1

First public prerelease of DSH-Scholia for DeepSeek Harness.

- Open Typst, LaTeX, and PDF in the same sidebar reader, with search, bookmarks, and page navigation.
- Add text, area, and point annotations directly on the page. Send a batch to the current agent with an optional overall request.
- Include source locations in reviews of Typst and LaTeX documents when available. Link a compiled LaTeX PDF to its same-build SyncTeX index to include file and line references.
- Refresh changed documents on demand. Scholia restores the reading position, relocates saved annotations when possible, and keeps the previous PDF open if the refresh fails.
- Let the agent inspect pages or marked regions with `doc_render` and read saved comments with `doc_annotations`.
- Includes English and Simplified Chinese interfaces and example documents.
