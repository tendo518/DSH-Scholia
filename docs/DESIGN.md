# Design

[README](../README.md) · [To do](TODO.md) · [Changelog](../CHANGELOG.md)

## Document preview

DSH-Scholia registers a renderer for `.typ`, `.tex`, and `.pdf` in the DSH **Document** tab. The source entry opens its generated PDF in the same tab. A standalone PDF opens through the same reader. The original file address identifies the document for reading position, annotations, and review messages.

The file resource address determines what to open. A relative path belongs to the workspace recorded by the session in that address. The Host can read the record even when the session is inactive. Review messages and activity tracking use the session containing the preview. `doc_annotations` interprets relative paths using the calling Agent's working directory.

| Provider | Preview                                                                                                                                                 | Source mapping                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Typst    | Compile with `tinymist`, with `typst` as a fallback. Track local imports and includes for rebuilds.                                                     | Sample the selected position through a short-lived tinymist preview server.                                         |
| LaTeX    | Build with `latexmk`. Find the root from `% !TEX root`, a `\documentclass` in the opened file, or a root that includes it. Use SyncTeX to track inputs. | Read SyncTeX for the built PDF. A nearby hit is marked as approximate, and granularity is normally one source line. |
| PDF      | Return the original PDF bytes.                                                                                                                          | Use page locations by default. A reader can link the PDF to its LaTeX source using a SyncTeX index.                 |

The Host separates PDF production, change detection and source lookup. A document provider loads or produces a PDF and can attach a source locator to the build. A locator takes points on the displayed PDF and returns source positions. The review route verifies the corresponding build and inputs before returning locations. The reader receives PDF bytes and revision metadata and uses PDF.js for pages, search, and selection.

An open tab polls the change route for its displayed revision. The response only indicates whether a newer version is available. The floating button reads a replaced PDF or rebuilds updated source on demand. The reader switches after the replacement PDF loads successfully. A failed refresh reports its error while leaving the previous PDF open. Saved annotations are relocated and the reading position is restored after a successful switch.

## PDF source linking

**Link SyncTeX** opts the open PDF into source lookup. The index must have the same stem as the PDF and use `.synctex.gz` or `.synctex`. It must describe the same page sequence and name a readable LaTeX entry file. Keep the files from the same build together. SyncTeX does not embed a digest of the PDF, so DSH-Scholia checks compatibility and freshness while the reader supplies the build provenance.

The PDF provider supplies the original bytes and their preview revision. The Host reads the companion index and resolves its recorded input paths from the PDF directory when they are relative. It limits editable source hits to the workspace, or to the PDF directory for files outside it. The association identifies the opened PDF bytes, the index bytes and tracked project inputs. The Host revalidates them before mapping a batch. A replaced index or changed source invalidates the link and leaves page locations available. Linking applies to the open PDF revision, and toggling the control off clears it.

Both LaTeX paths use the same SyncTeX parser and point-to-line lookup. The PDF drawer keeps the link as transient state. Source review uses the mapped LaTeX location and keeps the PDF as the document and annotation target. When the external build writes a new revision, the floating button lets the reader load it. Edited PDF page geometry, including rotation or a shifted crop origin, can make a page ineligible for source lookup. Typst source lookup continues to use tinymist for opened `.typ` documents.

## Annotation lifecycle

1. The Client saves the document version, physical page, normalized rectangles, quote when available, and comment. An area mark keeps the original drag rectangle and the text boxes it touched. Point mode can mark one spot or collect words along a drag.
2. After a rebuild, the Client searches the new text for saved quotes. It tries exact matches first, favors matches near the original location, and can use fuzzy matching for small edits. Marks whose location is lost remain visible in the list for the reader to resolve.
3. At send time, templates that use source fields request mapping for the marks on the current version. The message can include a verified source path, line, and excerpt. When the displayed PDF and source no longer match, the message uses page locations and quotes. The annotation list remains available for drafting during an Agent turn.
4. One successful submission moves the sent marks out of the open list. The Host saves the most recent 500 sent locations per document for annotation-time inspection. Rejected submissions leave the marks open.

PDF text consists of positioned glyphs. Quotes can differ from the original spelling or contain flattened math. Multi-column marks, selections over graphics, and text generated by macros or templates can be difficult to relocate or map to source.

## Review templates

The `scholia` entry in the profile patch accepts `reviewPreset` (`source`, `visual`, or `concise`), `reviewTemplate` for the batch, and `annotationTemplate` for each comment. Merge these fields into the existing `config` when editing a profile. Empty template overrides use the corresponding part of the preset. **Default** uses the profile combination and choosing a named preset in the panel applies it to the open preview.

This patch puts the overall request first and groups the comments by page reference. The [combined source and page review patch](../examples/review-template.yml) can be loaded with `dsh web --patch examples/review-template.yml`.

```yaml
- id: scholia
  config:
    reviewPreset: concise
    reviewTemplate: |
      {{request}}
      Questions about {{filePath}}
      {{annotations}}
    annotationTemplate: |
      {{number}}. Page {{page}}
      {{quote}}
      {{comment}}
```

| Batch fields                       | Expansion                                                                          |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `filePath`, `pdfPath`, `pageCount` | Opened document, rendered PDF path, and current page count.                        |
| `annotations`                      | Rendered comments in list order. Required.                                         |
| `request`                          | The reader's overall request. Including this field enables the input in the panel. |
| `guidance`                         | Default instructions appropriate to the source format or standalone PDF.           |

| Per-comment fields                                    | Expansion                                                                                                                                                        |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`, `kind`                                      | One-based number in the batch and selection kind (`text`, `area`, or `point`).                                                                                   |
| `comment`, `quote`                                    | The reader's comment and Markdown quote. `comment` is required.                                                                                                  |
| `page`, `rects`                                       | Current physical page and normalized rectangles from its top-left corner.                                                                                        |
| `originalPage`, `pageSize`                            | Page at annotation time and its displayed dimensions at PDF.js scale 1.                                                                                          |
| `topLeft`, `pdfRect`                                  | Original rectangles as `(x, y, width, height)`, in displayed page coordinates and PDF user space respectively. `pdfRect` applies the inverse viewport transform. |
| `location`, `sourceStatus`                            | Source location or page reference, plus a separate indication of mapping quality or availability.                                                                |
| `sourceFile`, `sourceLine`, `sourceColumn`, `snippet` | Individual source fields and a fenced excerpt when available.                                                                                                    |
| `snapshot`                                            | Legacy field that expands to an empty string.                                                                                                                    |

A line whose referenced fields are all empty is omitted. Text inserted from comments, quotes, and excerpts retains its literal braces. Unknown fields and missing required placeholders produce an error and preserve the batch.

## Agent tools

Review submissions are text. When on-demand inspection is enabled, the review message includes an ID for each annotation. Pass that ID to `doc_annotation_image` to retrieve an image of the PDF as it appeared when the annotation was made.

```json
{ "annotationId": "ann_0123456789abcdef_1234567890abcdef1234567890abcdef", "view": "page" }
```

The default view, `region`, crops around the mark. Use `page` to see the whole page. The result includes a PNG path for `read_image`. Scholia looks up the document from the ID and reads the saved PDF from the calling session's workspace. This works after a rebuild or after sending the annotation, while the saved version and annotation record are available. Set `reviewOnDemandImages: false` to disable retention and image lookup. Legacy `reviewImagePolicy: off` has the same effect when the new setting is absent.

`doc_annotations` lists the current annotations for `file`. Its `delete` action accepts exact annotation IDs and reports deleted and missing IDs.

## Annotation export

**Copy all** and **Export** write the same Markdown. Every annotation is located against the open PDF first: a mark made on another revision follows its quote, and is reported as relocated, lost, or not yet resolved. Export waits up to three seconds for relocation. Only current and relocated marks receive source matches through `resolve`. Lost and pending marks keep their last recorded coordinates.

The file is readable as text, and each annotation ends with a `json` fenced block that holds the same record for programs: page, rectangles as fractions of the page, page size, quote, comment, source file and line, status, and timestamps. Structural labels are English. The header records the PDF digest for a standalone PDF.

**Import** reads these blocks and sends them to the `annotations` route with action `import`. Each record becomes a new annotation with a new ID, keeping its status and timestamps. Import skips an existing ID with unchanged quote and comment even if the mark moved. It also skips duplicates by page, kind, quote, comment, and position within the document or batch. A page outside the document rejects the whole import and saves nothing.

## Storage and transport

- Compiled outputs live under `<workspace>/.dsh-scholia/typst/` and `<workspace>/.dsh-scholia/latex/`. Each annotation image writes to its own run directory. With on-demand inspection enabled, each loaded PDF version is retained under `.dsh-scholia/review/` so the reader can still annotate that version after the source or external PDF changes. Annotations on the same version share one retained PDF. Cleaning that directory removes the retained PDFs and generated review images.
- When writing generated files, the plugin creates `.dsh-scholia/.gitignore` with `*` if the file is absent. Existing ignore rules are preserved.
- Annotation records are stored under `$DSH_HOME/storages/dsh-plugin-scholia/annotations/`, keyed by absolute document path. The default DSH home is `~/.dsh`.
- The Host registers JSON POST routes under `/dsh-scholia/`. `build` returns a PDF and its revision, `changes` checks the displayed revision, `resolve` maps rectangles to source, `annotations` manages marks, and `status` reports Agent activity. JSON replies use `{ ok: true, value }` or `{ ok: false, error: { code, message, details } }`. The Connection Fetch endpoint `/api/typst.build` also accepts the DSH RPC envelope. Vendored browser assets are served from `/dsh-scholia/vendor/`.

## Development

| Area                                                                 | Source                    |
| -------------------------------------------------------------------- | ------------------------- |
| Host registration, path resolution, transports, and annotation store | `src/host/`               |
| Compiler invocation, PDF handling, and source mapping                | `src/providers/`          |
| DSH sidebar component, viewer gestures, and review formatting        | `src/client/`             |
| Shared document types, route names, and utilities                    | `src/shared/`, `src/lib/` |
| Integration tests and browser fixtures                               | `test/`                   |

The package exports `.` for the Host and `./client` for the browser. `npm run build` writes both to `build/`. Set `tinymistPath`, `typstPath`, or `latexmkPath` in the `scholia` entry to override executable discovery.

```sh
npm ci
npm run typecheck
npm run format:check
npm test
```

The integration suite uses `tinymist`, `latexmk`, `pdflatex`, a TeX distribution with `IEEEtran` and `BibTeX`, and Ghostscript. The example papers and their numerical results are fictional test data. Set `DSH_DOC_TEST_KEEP=1` to keep the temporary test workspaces for inspection.

### Browser tests

`node test/e2e/run.mjs` uses Playwright against a disposable local DSH Web profile. It submits review feedback to the active test session and verifies preview, explicit refresh, annotation, source mapping, and reading position. Install the packed bundle in that profile and use a workspace where the runner can create fixture copies. The default run expects a disposable session with no model credential, and checks that the prompt was submitted and recorded before the resulting credential error. The browser suite also requires the `typst` CLI to compile its standalone PDF fixture.

| Environment variable                  | Value                                                                                                |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `DSH_E2E_WORKSPACE`                   | The test session's workspace root shown in **Files**.                                                |
| `DSH_E2E_URL` or `DSH_E2E_LAUNCH_LOG` | Local DSH test login URL or a private file containing the launch output.                             |
| `DSH_E2E_PLAYWRIGHT`                  | Optional module path when Playwright is installed outside the checkout.                              |
| `DSH_E2E_CHROME`                      | Optional Chrome or Chromium executable. Otherwise Playwright uses its own Chromium.                  |
| `DSH_E2E_EVIDENCE`                    | Optional directory for screenshots.                                                                  |
| `DSH_E2E_REVIEW_TEMPLATE=custom`      | Exercises the combined template. Start the test profile with `--patch examples/review-template.yml`. |
