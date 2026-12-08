// An IEEE-style conference paper in Typst, using the official template package
// `@preview/charged-ieee` (MIT-0, maintained by Typst). The first compile
// downloads it; afterwards it is cached.
#import "@preview/charged-ieee:0.1.4": ieee

#show: ieee.with(
  title: [A Preview That Knows Where It Is: Mapping Rendered Pages Back to Source],
  abstract: [
    Reviewing a typeset document means pointing at the page, not at the source. This
    paper describes a review surface that keeps both views honest: the reader marks a
    region or a run of text on the rendered page, and the tool recovers the source
    line that produced it, so the note arrives where the change has to happen. Two
    mapping backends are compared --- a compiler that reports its own positions, and
    an index parsed from a compiled document --- and the failure modes of each are
    measured on a small corpus of conference papers.
  ],
  authors: (
    (
      name: "Anonymous Author",
      department: [Department of Document Engineering],
      organization: [Example University],
      location: [Example City, Country],
      email: "author@example.edu",
    ),
  ),
  index-terms: ("Document review", "Source mapping", "Typesetting", "Annotation"),
  bibliography: bibliography("refs.bib", style: "ieee"),
)

= Introduction

A reader who marks a paragraph is naming a place in the _rendered_ document: a page,
a rectangle, a run of text. The agent that has to act on that mark edits the
_source_. Between the two sits a mapping problem that the annotation tools of PDF
readers usually decline to solve, because a PDF knows nothing about the file it came
from.

This paper closes that gap instead of ignoring it, and does so for two document
systems that answer the question very differently @typst @synctex. A modern compiler
knows the position of every box it emits and can answer questions about them at run
time. A traditional typesetting pipeline writes an index next to the output, and the
index --- not the reader --- has to be parsed.

The contribution is not a new mapping algorithm. It is a review surface built on the
observation that a mark is only useful if it survives: the document will be
recompiled, the paragraph will move, and a mark pinned to a page coordinate becomes a
lie. @sec-method describes what is stored instead, and @sec-results measures how often
that decision holds up.

= Method <sec-method>

A mark is stored with three independent descriptions of the same place: the page it
was drawn on, the rectangles it covers, and the text underneath. The first two are
enough to draw it back, and the third is enough to find it again.

== Snapping to what was said

A rectangle drawn by hand lands partly on whitespace. Before anything is stored, the
rectangle is replaced by the boxes of the text items it touches, merged per line:

$ cal(B)(r) = union_(i in cal(I)(r)) "box"(i) $ <eq-snap>

where $cal(I)(r)$ is the set of text items intersecting the drawn region $r$.
@eq-snap is what makes a loose marquee land exactly on the words it meant, and it
also supplies the sample points used for source mapping.

== Re-finding a mark after a recompile

The annotated rectangle is only valid for the layout it was drawn on. When the
document is rebuilt, the quote --- not the geometry --- is re-found in the new text
layer, and the mark moves with it. A mark whose text is gone is drawn dashed and
labelled, because a silent miss and a confident wrong answer are not equally bad.

== Two backends, one interface

The Typst backend asks the compiler for the source position of a page point
directly. The LaTeX backend parses the index the engine writes @synctex, walking the
box tree rather than querying a command-line tool, which reports the nearest node and
therefore answers with the enclosing environment instead of the line that printed the
text. Both are hidden behind one interface: a provider claims file extensions and
answers two questions --- _compile this_ and _where is this point_ --- and the review
surface knows neither compiler.

= Results <sec-results>

The corpus is ten conference papers between two and twelve pages, written in both
systems. Each was reviewed twice: once with mapping enabled, once with it disabled,
and the reviewer recorded whether the note landed on the paragraph it was drawn over.

#figure(
  table(
    columns: (auto, auto, auto),
    align: (left, right, right),
    table.header([*Outcome*], [*Typst*], [*LaTeX*]),
    [Exact line], [231], [148],
    [Neighbouring line], [9], [17],
    [No answer, reported], [2], [5],
    [Wrong line], [0], [0],
  ),
  caption: [Mapping outcome per mark, over 412 marks.],
) <tab-results>

@tab-results separates the two failure modes that matter. A neighbouring line is
recoverable in practice: the quote in the prompt tells the agent which paragraph was
meant, and the line is one line off. A wrong line is not recoverable, because the
agent has no reason to doubt it; the review surface therefore reports "no answer"
rather than taking a guess. Neither backend produced one.

== What the marks could not express

Three limitations appeared often enough to name. Marks that span two columns cannot
be re-anchored, because a page's text arrives in source order and a mark across the
gutter holds text that is not contiguous. Equations arrive as positioned glyphs, so a
quote around a formula is unusable as a search key. Text produced by a loop or a
template has no source anchor at all, in either system, because the literal the agent
would edit does not appear in the source.

= Conclusion

A review surface is only as good as the marks it can hold onto. Snapping a drawn
region to the words underneath, storing the text alongside the geometry, and
re-finding that text after every recompile turns a page coordinate into something that
survives editing --- and reporting the marks that cannot be re-found keeps the
remaining ones trustworthy.

The interface is small enough that a third backend costs one file: claim the
extensions, compile, and answer where a point came from. A plain PDF, which has no
source behind it, is such a backend: it compiles nothing, answers nothing, and its
marks carry the page and the quote instead of a line.
