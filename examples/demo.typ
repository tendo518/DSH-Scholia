#set document(title: "Typst preview demo")
#set page(width: 14cm, height: 19cm, margin: (x: 1.6cm, y: 1.5cm))
#set text(size: 10.5pt)
#set par(justify: true, leading: 0.62em)

#align(center)[
  #text(size: 17pt, weight: "bold")[Quarterly review, draft 2]
  #v(2pt)
  #text(size: 9pt, fill: luma(110))[Drag anywhere on this page to leave a comment.]
]

#v(8pt)
#line(length: 100%, stroke: 0.4pt + luma(200))
#v(6pt)

= Summary

This short document exists so the Typst preview has something believable to
render: headings, justified prose, a small table, and an equation.

#table(
  columns: (1fr, auto, auto),
  align: (left, right, right),
  stroke: 0.4pt + luma(210),
  inset: 5pt,
  table.header([*Metric*], [*Q2*], [*Q3*]),
  [Active users], [12,480], [13,910],
  [Median session], [4m 12s], [4m 38s],
  [Retention], [61%], [64%],
)

#v(8pt)

What follows is a single displayed equation, centred and set apart from the prose.

== A formula

#align(center)[
  $ integral_0^1 x^2 dif x = 1/3 $
]

#pagebreak()

= Notes

The preview recompiles on its own while this tab is visible, so an edit made by
the agent appears without a manual refresh.

#block(
  fill: luma(246),
  stroke: 0.4pt + luma(210),
  inset: 8pt,
  radius: 3pt,
)[
  #text(size: 9.5pt)[
    *Try it*: drag a box over a sentence, write what should change, then press
    *Send to agent*. The message names this file, the page, the rectangle, and
    the annotation id.
  ]
]