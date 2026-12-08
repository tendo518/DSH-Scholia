# To do

[README](../README.md) · [Design](DESIGN.md) · [Changelog](../CHANGELOG.md)

## Review and navigation

- [ ] **Jump from source to preview.** Open the corresponding PDF page from a source file and line. Evaluate tinymist's `panelScrollTo` and `synctex view` as the provider interfaces.
- [ ] **Improve relocation for marks spanning columns.** Evaluate saving a separate quote for each text group so the groups can be found independently after reflow. Test split paragraphs and repeated phrases.

## Compiler packaging

- [ ] **Evaluate fully self-contained WASM builds for Typst and LaTeX.** Keep using the Host's `typst`, `tinymist`, and `latexmk` toolchains in the meantime. Prototype a bundle that compiles supported projects offline with a pinned engine, fonts, packages, and any required build tools. Verify that one build provides both the PDF and cross-file source locations. Measure bundle size, startup time, and project coverage before choosing what to ship.

## Performance and reliability

- [ ] **Measure and reduce Typst source lookup latency.** Tinymist starts a fresh preview process for each mapping request. Evaluate reuse with an idle timeout, including cleanup on cancellation, plugin reload, and workspace changes.
- [ ] **Detect tinymist protocol incompatibility.** Surface connection or protocol failures distinctly from a page position with no source match. Check WebSocket `Origin` requirements across supported versions and document the supported range.
- [ ] **Evaluate a persistent build cache.** Reuse compiled output after Host reload only when the compiler, project root, and tracked inputs still match. Cover included files as well as the main source.
