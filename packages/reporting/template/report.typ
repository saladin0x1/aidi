// The page template of every Aïdi report (ADR 0018).
//
// It reads `report.json` beside it and holds no facts of its own. Text from a
// case arrives as JSON strings, which Typst shows and never interprets.
//   typst compile --font-path <fonts> --input theme=dark|light report.typ
#let d = json("report.json")
#let dark = sys.inputs.at("theme", default: "dark") == "dark"

// Black for the screen, white for paper. `soft` stays readable on both: at least 7 to 1.
#let c = if dark {
  (bg: rgb("#000000"), ink: rgb("#f4f4f2"), soft: rgb("#b4b4b0"), line: rgb("#3a3a3a"), panel: rgb("#111111"), red: rgb("#ff6a5c"), ok: rgb("#7fd18b"), bar: rgb("#8f8f8b"))
} else {
  (bg: rgb("#ffffff"), ink: rgb("#121212"), soft: rgb("#555552"), line: rgb("#cfcfca"), panel: rgb("#f5f5f2"), red: rgb("#c3261a"), ok: rgb("#1d7a35"), bar: rgb("#b0b0aa"))
}
#let mono = ("Space Mono", "DejaVu Sans Mono")
#let day = d.written.split("-").map(int)

#set document(title: d.title, author: if d.analyst == none { "Aïdi" } else { d.analyst }, date: datetime(year: day.at(0), month: day.at(1), day: day.at(2)))
#set page(paper: "a4", fill: c.bg, margin: (x: 20mm, top: 20mm, bottom: 22mm), footer: context {
  set text(8.5pt, font: mono, fill: c.soft)
  grid(columns: (1fr, auto), d.title, [#counter(page).display() / #counter(page).final().first()])
})
#set text(font: ("Space Grotesk", "DejaVu Sans Mono"), size: 11pt, fill: c.ink, lang: "en")
#set par(leading: 0.72em, spacing: 1.05em)

// ---- words

#let code(s, size: 0.9em, fill: auto) = text(font: mono, size: size, fill: if fill == auto { c.ink } else { fill }, s)
#let cap(body) = text(9.5pt, fill: c.soft, body)
// Long hashes, paths, and names have no spaces. Without this they would run off the page.
#let breakable(s) = s.clusters().join(sym.zws)
#let receipt(labels) = if labels.len() > 0 {
  h(5pt)
  labels.map(l => link(label(l), text(font: mono, size: 7.5pt, fill: c.soft, l))).join(h(4pt))
}
#let say(t, cites: true) = {
  t.runs.map(r => {
    let shown = if "code" in r { code(if r.text.len() > 24 { breakable(r.text) } else { r.text }) } else { r.text }
    if "bold" in r { text(weight: 700, shown) } else { shown }
  }).join()
  if cites { receipt(t.cites) }
}
#let sections = counter("section")
#let head(title) = {
  sections.step()
  block(sticky: true, above: 26pt, below: 14pt, {
    line(length: 100%, stroke: 0.6pt + c.line)
    v(9pt, weak: true)
    text(font: mono, 9.5pt, fill: c.soft, context sections.display())
    h(9pt)
    text(19pt, weight: 500, title)
  })
}
#let panel(body, breaks: false) = block(width: 100%, fill: c.panel, stroke: 0.6pt + c.line, inset: 11pt, radius: 2pt, breakable: breaks, body)
#let rows = (x, y) => (bottom: 0.6pt + c.line)

// ---- figures

#let file-map(m) = {
  let side = 170mm / m.columns
  let lines = calc.ceil(m.squares.len() / m.columns)
  let at(i) = (dx: calc.rem(i, m.columns) * side, dy: calc.floor(i / m.columns) * side)
  let shade(e) = if dark { luma(int(24 + e * 92)) } else { luma(int(226 - e * 150)) }
  box(width: 170mm, height: side * lines, {
    for (i, e) in m.squares.enumerate() {
      place(top + left, ..at(i), rect(width: side * 0.86, height: side * 0.86, fill: shade(e)))
    }
    for i in m.marked {
      place(top + left, ..at(i), rect(width: side * 0.86, height: side * 0.86, fill: c.red))
    }
  })
}
#let map-caption(m) = {
  [The whole file, one square for every #m.perSquare bytes. Brighter squares are harder to compress. ]
  if m.marks.len() > 0 {
    text(weight: 700)[Red: #m.marks.map(k => [#say(k.label, cites: false) (#k.length bytes)]).join(", ").]
  }
}
#let steps(items) = {
  v(14pt, weak: true)
  for (i, step) in items.enumerate() {
    let last = i == items.len() - 1
    block(breakable: false, above: 0pt, below: 0pt, grid(columns: (9mm, 1fr),
      align(center, stack(dir: ttb,
        circle(radius: 3.4mm, stroke: 0.9pt + c.red, align(center + horizon, text(font: mono, 9pt, fill: c.red, str(i + 1)))),
        if not last { line(angle: 90deg, length: 6mm, stroke: 0.9pt + c.red) },
      )),
      pad(left: 3mm, top: 1mm, bottom: 4mm, say(step)),
    ))
  }
  v(6pt)
}
#let listing(b) = {
  let noted = b.parts.any(p => p.note != none)
  let part(p) = {
    let lines = code(p.lines.split("\n").map(l => if l.len() > 60 { breakable(l) } else { l }).join(linebreak()), size: 9pt)
    if not noted { return (lines,) }
    (lines, if p.note == none { [] } else {
      block(stroke: (left: 1.6pt + if p.alarm { c.red } else { c.soft }), inset: (left: 9pt, y: 1pt), text(10.5pt, say(p.note, cites: false)))
    })
  }
  panel(breaks: b.parts.map(p => p.lines.split("\n").len()).sum() > 24, {
    set par(leading: 0.55em)
    grid(columns: if noted { (1.35fr, 1fr) } else { (1fr,) }, column-gutter: 4mm, row-gutter: 10pt, ..b.parts.map(part).flatten())
  })
}
#let plain-table(b) = table(columns: (auto,) * (b.columns.len() - 1) + (1fr,), stroke: rows, inset: (left: 0pt, right: 10pt, y: 6pt),
  table.header(..b.columns.map(cap)), ..b.rows.flatten().map(say.with(cites: false)))
#let bars(b) = panel(grid(columns: (auto, 45mm, auto, 1fr), column-gutter: 4mm, row-gutter: 8pt, align: (left + horizon, left + horizon, right + horizon, left + horizon),
  [], [], cap(b.unit), [],
  ..b.bars.map(x => (
    text(10pt, say(x.label, cites: false)),
    rect(width: calc.max(1mm, 45mm * x.value / b.most), height: 2.6mm, fill: if x.alarm { c.red } else { c.bar }),
    code(x.shown, size: 9pt),
    cap(say(x.note, cites: false)),
  )).flatten()))
#let from(source) = block(width: 100%, above: 5pt, align(right, receipt((source,))))

#let show-block(b, next) = {
  // A sentence stays with the figure it introduces.
  if b.kind == "text" { block(sticky: next != none and next.kind != "text", say(b)) }
  else if b.kind == "steps" { steps(b.steps) }
  else if b.kind == "code" { listing(b); from(b.source) }
  else if b.kind == "table" { plain-table(b); from(b.source) }
  else if b.kind == "bars" { bars(b); from(b.source) }
}

// ---- page 1

#v(2mm)
#block(width: 100%, { set par(leading: 0.35em); text(font: mono, if d.title.len() <= 17 { 46pt } else if d.title.len() <= 34 { 34pt } else { 24pt }, d.title) })
#v(5mm)
#block(width: 88%, text(17pt, say(d.lede)))
#v(4mm)
#if d.map != none {
  file-map(d.map)
  v(1mm)
  map-caption(d.map)
  v(3mm)
}
#grid(columns: (1fr, 1fr, 1fr), column-gutter: 9mm, ..(("What is it?", d.what), ("Should I worry?", d.worry), ("What do I do?", d.action)).map(((q, answer)) => {
  line(length: 100%, stroke: 0.6pt + c.line)
  v(3pt)
  text(12.5pt, weight: 700, q)
  parbreak()
  say(answer)
}))
#v(1fr)
#let reviewed = d.findings.len() > 0 and d.findings.all(f => f.state == "confirmed")
#cap({
  if d.analyst != none { d.analyst; h(12pt) }
  d.written
  h(12pt)
  [Written by Aïdi]
  if d.model != none [ with #d.model]
  h(12pt)
  if reviewed { text(fill: c.ok)[Findings confirmed by a person] } else { text(fill: c.red)[Not yet reviewed by a person] }
})
#pagebreak()

// ---- the story

#for s in d.sections {
  head(s.title)
  for (i, b) in s.blocks.enumerate() { show-block(b, s.blocks.at(i + 1, default: none)) }
}

#head(if d.actions.len() > 0 { "If you find it" } else { "The file" })
#if d.actions.len() > 0 { enum(spacing: 12pt, numbering: n => code(str(n), fill: c.soft), ..d.actions.map(a => say(a))) }
#let fact(k, v) = (cap(k), code(breakable(v), size: 9pt))
#let names = (sha256: "SHA-256", sha1: "SHA-1", md5: "MD5", ip: "IP address", url: "URL", path: "Path")
#let own = (("Name", d.file.name), ("Size", d.file.size + " bytes"), ("SHA-256", d.file.sha256)) + if d.file.md5 == none { () } else { (("MD5", d.file.md5),) }
#let others = d.indicators.filter(i => i.value not in (d.file.sha256, d.file.md5, d.file.name)).map(i => (names.at(i.kind, default: upper(i.kind.first()) + i.kind.slice(1)), i.value))
#panel(breaks: true, grid(columns: (30mm, 1fr), row-gutter: 9pt, ..(own + others).map(((k, v)) => fact(k, v)).flatten()))
#if d.techniques.len() > 0 { cap[In ATT&CK terms: #d.techniques.map(t => [#t.id #t.name]).join(", ").] }

#head("What was not proved")
// One block, so that the last line never stands alone on a page.
#block(breakable: false, {
  block(stroke: (left: 2pt + c.red), inset: (left: 12pt, y: 3pt), say(d.limits))
  if d.closing != none { v(3mm); text(15pt, weight: 500, say(d.closing, cites: false)) }
})

// ---- for looking up

#pagebreak()
#head("The YARA rule")
#if d.yara == none {
  [None suggested. ]
  say(d.noRule)
} else {
  [A suggestion for finding this file elsewhere. Aïdi looked up every string below in ]
  d.yara.files.dedup().map(f => code(if f.len() > 24 { breakable(f) } else { f })).join([ and ])
  [ and found it. ]
  if d.yara.others == 0 { [There was no other file in this case to try it on, so false alarms are unknown.] }
  else if d.yara.hits.len() == 0 { [It matches none of the #d.yara.others other files in this case. Try it on more clean files before you rely on it.] }
  else { [*It also matches #d.yara.hits.len() of the #d.yara.others other files in this case:* #d.yara.hits.slice(0, calc.min(5, d.yara.hits.len())).map(f => code(breakable(f))).join(", ").] }
  panel(breaks: true, { set par(leading: 0.55em); set text(hyphenate: false); code(d.yara.text.trim(at: end).split("\n").map(l => { let t = l.trim(at: start); h((l.len() - t.len()) * 0.32em); t }).join(linebreak()), size: 8.4pt) })
  cap[Also saved as a `.yar` file beside this PDF.]
}

// ---- receipts

#head("Receipts")
Every small #text(font: mono, 8.5pt, fill: c.soft)[R] or #text(font: mono, 8.5pt, fill: c.soft)[F] in this report points here. Aïdi compared every number and every piece of code in the text with the saved answers below. That shows where a value came from. It does not show that a sentence is right.
#if d.uncited > 0 { parbreak(); cap[#d.uncited of #d.statements statements cite nothing. They hold no number and no code.] }

#let tag(l) = [#code(l) #label(l)]
#if d.findings.len() > 0 {
  block(above: 16pt, below: 6pt, sticky: true, text(weight: 700)[Findings])
  for f in d.findings {
    block(width: 100%, breakable: false, stroke: (bottom: 0.6pt + c.line), inset: (y: 7pt), above: 0pt, below: 0pt, grid(columns: (12mm, 1fr, 32mm), tag(f.label), {
      say(f.claim, cites: false)
      receipt(f.runs)
      for l in f.limitations { linebreak(); cap(l) }
    }, align(right, text(10pt, { text(fill: if f.state == "confirmed" { c.ok } else { c.red }, if f.state == "confirmed" { "Confirmed" } else { "Not reviewed" }); linebreak(); cap(f.confidence + " confidence") }))))
  }
}
#block(above: 16pt, below: 6pt, sticky: true, text(weight: 700)[What the tools answered])
#for r in d.receipts {
  block(width: 100%, breakable: false, stroke: (bottom: 0.6pt + c.line), inset: (y: 7pt), above: 0pt, below: 0pt, grid(columns: (12mm, 1fr, 32mm), tag(r.label), {
    code(breakable(if r.what == "" { r.tool } else { r.what }), size: 9pt)
    linebreak()
    cap[#r.tool, #r.at UTC]
    linebreak()
    code(r.sha256, size: 7.8pt, fill: c.soft)
  }, align(right, text(10pt, fill: if r.status == "completed" { c.ok } else { c.red }, r.status))))
}
#v(4mm)
#cap[Made with Aïdi #d.aidi. The saved answers are in the case, in `runs/`, under these labels.]
