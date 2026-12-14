import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { review } from './review.mjs'

// Use a dedicated DSH Web profile. This suite sends a review to its active session.
const { chromium } = await import(process.env.DSH_E2E_PLAYWRIGHT || 'playwright')
const login =
  process.env.DSH_E2E_URL ||
  (process.env.DSH_E2E_LAUNCH_LOG &&
    (await readFile(process.env.DSH_E2E_LAUNCH_LOG, 'utf8')).match(
      /http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*/,
    )?.[0])
assert.ok(
  login && process.env.DSH_E2E_WORKSPACE,
  'Set the test DSH login URL (or launch log) and DSH_E2E_WORKSPACE',
)
assert.equal(new URL(login).hostname, '127.0.0.1')
const workspace = resolve(process.env.DSH_E2E_WORKSPACE)
const fixture = await mkdtemp(join(workspace, 'scholia-e2e-'))
await cp(new URL('./fixtures/', import.meta.url), fixture, { recursive: true })
execFileSync('typst', ['compile', '-', join(fixture, 'standalone.pdf')], {
  input:
    '#set page(numbering: "i")\n= Front matter\n#pagebreak()\n#set page(numbering: "1")\n#counter(page).update(1)\n= Main text\n',
})
await writeFile(join(fixture, 'retry.typ'), '#missing_command()\n')
const evidence = process.env.DSH_E2E_EVIDENCE
if (evidence) await mkdir(evidence, { recursive: true })
const capture = async (element, name) => {
  if (evidence) await element.screenshot({ path: join(evidence, `${name}.png`) })
}
const browser = await chromium.launch({ executablePath: process.env.DSH_E2E_CHROME })
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 1000 }, locale: 'en-US' })
  page.setDefaultTimeout(15000)
  await page.goto(login)
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const dismiss = async (dialog, button) => {
    const modal = page.getByRole('dialog', { name: dialog })
    if (
      await modal.waitFor({ timeout: 3500 }).then(
        () => true,
        () => false,
      )
    )
      await modal.getByRole('button', { name: button }).click()
  }
  await dismiss('Preview Notice', 'Continue')
  await dismiss('Get started', 'Close')
  const files = page.getByRole('tab', { name: /^Files\b/ })
  if (!(await files.isVisible())) {
    if (await btn('Open right sidebar').isVisible()) await btn('Open right sidebar').click()
    const browse = page.getByText('Workspace files', { exact: true })
    if ((await btn('New tab').isVisible()) && !(await browse.isVisible())) await btn('New tab').click()
    await browse.click()
  }
  await files.click()
  await btn('Reload').click()
  const tree = page.getByRole('complementary', { name: 'Workspace files' })
  const folder = tree.getByRole('button', { name: basename(fixture), exact: true })
  await folder.click()
  const caseFiles = folder.locator('..').locator('..')
  const open = async (name) => {
    await files.click()
    await caseFiles.getByText(name, { exact: true }).last().click()
  }
  await open('review.typ')
  const root = page.locator('.dsh-scholia-root')
  await review(page, { capture })

  // Export locates every mark against the open PDF. Import reads that file back.
  const exportedFile = join(fixture, 'export.md')
  const exporting = page.waitForEvent('download')
  await btn('Export').click()
  const download = await exporting
  assert.equal(download.suggestedFilename(), 'review.typ.annotations.md')
  await download.saveAs(exportedFile)
  let exported = await readFile(exportedFile, 'utf8')
  assert.match(exported, /^- Annotations: 3 \(3 open, 0 resolved\)$/m)
  {
    const blocks = [...exported.matchAll(/````json\n([\s\S]*?)\n````/g)].map(([, body]) => JSON.parse(body))
    assert.deepEqual(
      blocks.map((block) => [block.page, block.kind, basename(block.source.file), block.source.line]),
      [
        [1, 'text', 'review.typ', 8],
        [2, 'area', 'chapter.typ', 3],
        [2, 'point', 'chapter.typ', 5],
      ],
    )
    assert.equal(blocks[0].comment, 'Verify the revised sentence.')
  }
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await btn('Copy all').click()
  await root.getByText('Annotations copied.').waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  const withoutTime = (text) => text.replace(/^- Exported: .+$/m, '')
  assert.equal(withoutTime(copied), withoutTime(exported))
  const importFile = async (file) => {
    const choosing = page.waitForEvent('filechooser')
    await btn('Import').click()
    await (await choosing).setFiles(file)
  }
  const rows = root.locator('.dsh-scholia-row')
  await importFile(exportedFile)
  await root.getByText('All 3 annotations are already present.').waitFor()
  assert.equal(await rows.count(), 3)
  await rows.filter({ hasText: 'Check this location.' }).getByRole('button', { name: 'Delete' }).click()
  await rows.filter({ hasText: 'Check this location.' }).waitFor({ state: 'detached' })
  await importFile(exportedFile)
  await root.getByText('Imported 1. Already present: 2.').waitFor()
  await rows.filter({ hasText: 'Check this location.' }).waitFor()
  console.log('PASS Markdown export with source lines, and an import that skips marks already present')

  const refreshSource = btn('Source changed · Rebuild PDF')
  const refreshPdf = btn('New PDF available · Refresh')
  const builds = []
  page.on('request', (req) => {
    if (new URL(req.url()).pathname === '/dsh-scholia/build') builds.push(req.postDataJSON())
  })

  const wideBounds = await root.boundingBox()
  await page.setViewportSize({ width: 1080, height: 900 })
  await page.waitForFunction(() => document.querySelector('.dsh-scholia-root')?.clientWidth <= 420)
  for (const selector of ['.dsh-scholia-bar', '.dsh-scholia-drawer-head']) {
    assert.ok(await root.locator(selector).evaluate((bar) => bar.scrollWidth <= bar.clientWidth + 1))
  }
  for (const label of [
    'Contents',
    'Find',
    'Text',
    'Area',
    'Point',
    'Copy all',
    'Delete all',
    'Send to agent',
  ]) {
    assert.equal((await btn(label).innerText()).trim(), label)
  }
  assert.ok(
    await root.getByRole('combobox', { name: 'Page appearance' }).evaluate((select) => {
      return getComputedStyle(select).opacity === '1'
    }),
  )
  await page.waitForFunction(() => {
    const scroll = document.querySelector('.dsh-scholia-scroll')?.getBoundingClientRect()
    const sheet = document.querySelector('.dsh-scholia-page')?.getBoundingClientRect()
    return scroll && sheet && sheet.left >= scroll.left && sheet.right <= scroll.right + 1
  })
  await capture(root, 'narrow')
  await page.setViewportSize({ width: 1550, height: 1000 })
  // Wait for the host pane to finish resizing before measuring the send button.
  await page.waitForFunction((expected) => {
    const bounds = document.querySelector('.dsh-scholia-root')?.getBoundingClientRect()
    return bounds?.width === expected.width && bounds.height === expected.height
  }, wideBounds)
  const visual = process.env.DSH_E2E_REVIEW_TEMPLATE === 'custom'
  const request = `Explain the marked regions in ${basename(fixture)}. Keep the source unchanged.`
  if (visual) {
    const choice = root.getByRole('combobox', { name: 'Review template' })
    assert.match(await choice.locator('option:checked').innerText(), /Custom/)
    await choice.selectOption('concise')
    await choice.selectOption('')
    await root.getByRole('textbox', { name: 'Overall request (optional)' }).fill(request)
  }
  const statusRoute = '**/dsh-scholia/status'
  let status = { seq: 1, status: 'idle' }
  await page.route(statusRoute, (route) => route.fulfill({ json: { ok: true, value: status } }))
  const sendButton = root.locator('.dsh-scholia-send')
  const idleSendBounds = await sendButton.boundingBox()
  const resolution = page.waitForResponse((r) => new URL(r.url()).pathname === '/dsh-scholia/resolve')
  await btn('Send to agent').click()
  const response = await (await resolution).json()
  assert.deepEqual(
    response.value.matches.map((m) => [basename(m.file), m.line]),
    [
      ['review.typ', 8],
      ['chapter.typ', 3],
      ['chapter.typ', 5],
    ],
  )
  await root.locator('.dsh-scholia-row').first().waitFor({ state: 'detached' })
  if (visual) {
    await page.getByText(request, { exact: false }).last().waitFor()
    const content = await page.locator('body').innerText()
    for (const detail of [
      'Selection: text',
      'Selection: area',
      'Selection: point',
      'PDF drawing rect:',
      'Source:',
      'line 8',
    ])
      assert.ok(content.includes(detail), detail)
    console.log('PASS profile template, preset switch and batch request')
  } else {
    // The conversation can render the prompt heading and the comment in separate blocks.
    await page
      .getByText(/Review feedback for/)
      .last()
      .waitFor()
    await page.getByText('Verify the revised sentence.', { exact: false }).last().waitFor()
    assert.equal(await page.locator('img[alt^="review-"]').count(), 0)
  }
  await page
    .getByText(/pass the PDF reference as annotationId to doc_annotation_image/)
    .last()
    .waitFor()
  const text = await page.locator('body').innerText()
  assert.equal((text.match(/PDF reference: ann_[a-f0-9]{16}_[a-f0-9]{32} · original page/g) ?? []).length, 3)
  assert.doesNotMatch(text, /marker [123]|review-[12]-page-[12]\.jpg/)
  assert.equal(await page.locator('img[alt^="review-"]').count(), 0)
  console.log('PASS text-only review with optional image lookup for all three marks')
  const child = join(fixture, 'appendix/chapter.typ')
  const chapterSource = await readFile(child, 'utf8')
  const busySend = root.getByRole('button', { name: 'Agent is working', exact: true })
  await busySend.waitFor()
  assert.deepEqual(await sendButton.boundingBox(), idleSendBounds)
  status = { seq: 2, status: 'running' }
  const markPoint = async (label, comment) => {
    await root.getByRole('button', { name: 'Point', exact: true }).click()
    await root.locator('.dsh-scholia-text span').filter({ hasText: label }).first().click()
    await root.getByRole('textbox', { name: 'Annotation text' }).fill(comment)
    await root.getByRole('button', { name: 'Save', exact: true }).click()
    await root.locator('.dsh-scholia-row').filter({ hasText: comment }).waitFor()
  }
  const count = root.locator('.dsh-scholia-pagebtn')
  if ((await count.textContent())?.trim() === '1 / 2') await btn('Next page').click()
  await count.filter({ hasText: '2 / 2' }).waitFor()
  await markPoint('marks the survey station', 'Keep the moved sentence.')
  await markPoint('Survey instrument', 'Check the deleted figure.')
  assert.equal(await busySend.isDisabled(), true)
  await root.press('Control+Enter')
  const revised = chapterSource
    .replace(
      'The amber compass marks the survey station.',
      '\n#pagebreak()\nThe amber compass marks a survey station.',
    )
    .replace('#box(stroke: 0.7pt, inset: 8pt)[Figure A. Survey instrument]', '')
  const beforeChange = builds.length
  const toolbarBefore = await root
    .locator('.dsh-scholia-bar button')
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()))
  await writeFile(child, revised)
  await refreshSource.waitFor()
  assert.equal(builds.length, beforeChange)
  assert.match(await count.innerText(), /2 \/ 2/)
  assert.deepEqual(
    await root
      .locator('.dsh-scholia-bar button')
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON())),
    toolbarBefore,
  )
  await refreshSource.click()
  const moved = root.locator('.dsh-scholia-row').filter({ hasText: 'Keep the moved sentence.' })
  const lost = root.locator('.dsh-scholia-row').filter({ hasText: 'Check the deleted figure.' })
  await moved.getByText(/Page 3/i).waitFor()
  await lost.getByText('Location lost', { exact: true }).waitFor()
  const relocatedExport = page.waitForEvent('download')
  await btn('Export').click()
  await (await relocatedExport).saveAs(join(fixture, 'relocated.md'))
  exported = await readFile(join(fixture, 'relocated.md'), 'utf8')
  assert.match(exported, /^- Locations: 0 current, 1 relocated, 1 lost, 0 unresolved/m)
  assert.match(
    exported,
    /^## 1\. Page 3 · Point · Open\n\nLocation: relocated from page 2(?: · Source: .+)?$/m,
  )
  assert.match(exported, /^## 2\. Page 2 · Point · Open\n\nLocation: lost; recorded on page 2$/m)
  await importFile(join(fixture, 'relocated.md'))
  await root.getByText('All 2 annotations are already present.').waitFor()
  assert.equal(await rows.count(), 2)
  console.log('PASS export reports relocated and lost positions on the current PDF')
  assert.equal(await busySend.isDisabled(), true)
  status = { seq: 3, status: 'idle' }
  await root.getByRole('status').filter({ hasText: 'Turn ended. See chat for the result.' }).waitFor()
  await page.unroute(statusRoute)
  // The disposable profile still records the first prompt before the model reports missing credentials.
  await page.getByText('MISSING_CREDENTIAL', { exact: true }).first().waitFor()
  const secondResolution = page.waitForResponse((r) => new URL(r.url()).pathname === '/dsh-scholia/resolve')
  await btn('Send to agent').click()
  const secondBatch = (await secondResolution).request().postDataJSON()
  assert.deepEqual(
    secondBatch.annotations.map((entry) => entry.page),
    [3],
  )
  await moved.waitFor({ state: 'detached' })
  await lost.getByText('Location lost', { exact: true }).waitFor()
  await lost.getByRole('button', { name: 'Delete', exact: true }).click()
  await writeFile(child, chapterSource)
  await refreshSource.click()
  await count.filter({ hasText: '2 / 2' }).waitFor()
  console.log('PASS drafting during review, fuzzy relocation, lost locations, and send after the turn')

  const pageCounter = root.locator('.dsh-scholia-pagebtn')
  const scroller = root.locator('.dsh-scholia-scroll')
  const thirdPage = '\n#pagebreak()\n= Third section\n'
  const waitPage = (position) => pageCounter.filter({ hasText: position }).waitFor()
  await writeFile(child, chapterSource + thirdPage)
  await refreshSource.click()
  await pageCounter.filter({ hasText: '/ 3' }).waitFor()
  await pageCounter.click()
  await root.locator('.dsh-scholia-pager input').fill('2')
  await root.locator('.dsh-scholia-pager input').press('Enter')
  await waitPage('2 / 3')
  await scroller.evaluate((node) => {
    node.scrollTop += node.querySelectorAll('.dsh-scholia-page')[1].offsetHeight * 0.2
  })
  await page.waitForFunction(() =>
    Object.keys(sessionStorage).some((key) => {
      if (!key.startsWith('dsh-scholia-position:') || !key.includes('review.typ')) return false
      const position = JSON.parse(sessionStorage.getItem(key))
      return position.page === 2 && Math.abs(position.progress - 0.2) < 0.03
    }),
  )
  const offsetOnSecondPage = () =>
    scroller.evaluate((node) => {
      const sheet = node.querySelectorAll('.dsh-scholia-page')[1].getBoundingClientRect()
      return (node.getBoundingClientRect().top - sheet.top) / sheet.height
    })
  assert.ok(Math.abs((await offsetOnSecondPage()) - 0.2) < 0.03)

  const secondPage = scroller.locator('.dsh-scholia-page').nth(1)
  await secondPage.locator('.dsh-scholia-text span').first().waitFor({ state: 'attached' })
  const liveResize = await scroller.evaluate((node) => {
    const sheet = node.querySelectorAll('.dsh-scholia-page')[1]
    const original = sheet.querySelector('canvas')
    return new Promise((done) => {
      const observer = new ResizeObserver(([entry]) => {
        observer.disconnect()
        done({
          width: sheet.getBoundingClientRect().width,
          expected: entry.contentRect.width - 24,
          sameCanvas: sheet.querySelector('canvas') === original,
          bitmapWidth: original.width,
        })
      })
      observer.observe(node)
      node.style.flex = '0 0 75%'
    })
  })
  assert.ok(Math.abs(liveResize.width - liveResize.expected) < 1)
  assert.ok(liveResize.sameCanvas)
  assert.ok(Math.abs((await offsetOnSecondPage()) - 0.2) < 0.03)
  await page.waitForFunction((width) => {
    const raster = document.querySelectorAll('.dsh-scholia-page')[1]?.querySelector('canvas')
    return raster && raster.width !== width
  }, liveResize.bitmapWidth)
  await scroller.evaluate((node) => node.style.removeProperty('flex'))
  await waitPage('2 / 3')
  console.log(
    'PASS preview width follows layout immediately, then refreshes the bitmap at the reading position',
  )

  await writeFile(child, '#missing_command()\n')
  await refreshSource.click()
  await root.getByRole('alert').waitFor()
  await waitPage('2 / 3')
  assert.ok(Math.abs((await offsetOnSecondPage()) - 0.2) < 0.03)
  console.log('PASS a failed refresh keeps the displayed PDF and the reading position')
  await writeFile(
    child,
    chapterSource.replace('survey station.', 'survey station after rebuild.') + thirdPage,
  )
  await btn('Retry').click()
  await root
    .locator('.dsh-scholia-text')
    .getByText(/survey station after rebuild/)
    .waitFor()
  await waitPage('2 / 3')
  assert.ok(Math.abs((await offsetOnSecondPage()) - 0.2) < 0.03)
  await btn('Next page').click()
  await waitPage('3 / 3')
  await writeFile(child, chapterSource)
  await refreshSource.click()
  await waitPage('2 / 2')
  console.log('PASS explicit rebuilds preserve the reading offset, and deleted pages clamp to the last page')

  await files.click()
  await caseFiles.getByRole('button', { name: 'appendix', exact: true }).click()
  const chapter = caseFiles.getByRole('button', { name: 'appendix', exact: true }).locator('..').locator('..')
  await chapter.getByText('main.tex', { exact: true }).click()
  await root.locator('.dsh-scholia-pagebtn').filter({ hasText: '1 / 2' }).waitFor()
  await root.getByText('Review overview', { exact: false }).first().waitFor()
  console.log('PASS opening a LaTeX child builds the two-page root')
  await open('standalone.pdf')
  // Depending on the DSH profile the built-in PDF viewer may be preferred.
  const chooser = btn('Open with')
  if (!(await root.isVisible())) {
    await chooser.click()
    await page.getByText('Scholia', { exact: true }).last().click()
  }
  await waitPage('1 / 2 (i)')
  assert.equal(await root.getByRole('button', { name: 'Source', exact: true }).count(), 0)
  const previous = root.getByRole('button', { name: 'Previous page', exact: true })
  const next = root.getByRole('button', { name: 'Next page', exact: true })
  const pagerBounds = await Promise.all([
    previous.boundingBox(),
    pageCounter.boundingBox(),
    next.boundingBox(),
  ])
  await pageCounter.click()
  const pageInput = root.getByRole('textbox', { name: 'Go to page', exact: true })
  assert.equal(await pageInput.inputValue(), 'i')
  assert.deepEqual(await pageInput.evaluate((input) => [input.selectionStart, input.selectionEnd]), [0, 1])
  assert.deepEqual(
    await Promise.all([previous.boundingBox(), pageInput.boundingBox(), next.boundingBox()]),
    pagerBounds,
  )
  await pageInput.fill('1')
  await pageInput.press('Enter')
  await waitPage('2 / 2 (1)')
  await pageCounter.click()
  assert.equal(await pageInput.inputValue(), '1')
  await pageInput.fill('i')
  await pageInput.press('Escape')
  await waitPage('2 / 2 (1)')
  const beforeExternal = builds.length
  execFileSync('typst', ['compile', '-', join(fixture, 'standalone.pdf')], {
    input: '= Updated external PDF',
  })
  await refreshPdf.waitFor()
  await waitPage('2 / 2 (1)')
  assert.equal(builds.length, beforeExternal)
  await refreshPdf.click()
  await root.locator('.dsh-scholia-text').getByText('Updated external PDF', { exact: true }).waitFor()
  console.log('PASS standalone PDF with printed page labels and a stable jump field')
  await open('retry.typ')
  await root.getByRole('alert').waitFor()
  const retry = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/dsh-scholia/build' &&
      r.request().postDataJSON()?.file?.endsWith('retry.typ'),
  )
  await btn('Retry').click()
  assert.equal((await (await retry).json()).ok, false)
  await root.getByRole('alert').waitFor()
  await writeFile(join(fixture, 'retry.typ'), '= Recovered document\n\nThe retry succeeded.\n')
  await btn('Retry').click()
  await root.locator('.dsh-scholia-text').getByText('The retry succeeded.', { exact: true }).waitFor()
  assert.equal(await root.getByRole('alert').count(), 0)
  console.log('PASS compiler error, Retry and recovered text layer')

  await open('review.typ')
  await waitPage('2 / 2')
  await page.reload()
  if (
    !(await pageCounter.waitFor({ timeout: 3000 }).then(
      () => true,
      () => false,
    ))
  ) {
    await files.waitFor()
    await files.click()
    if (!(await caseFiles.getByText('review.typ', { exact: true }).last().isVisible())) await folder.click()
    await open('review.typ')
  }
  await waitPage('2 / 2')
  assert.ok((await scroller.evaluate((node) => node.scrollTop)) > 0)
  console.log('PASS reopen and browser reload restore the saved page')
  console.log(`Fixture directory: ${fixture}`)
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0]
  if (page)
    console.error(
      'Visible review feedback:',
      (await page.locator('.dsh-scholia-notice, [role=alert], [role=status]').allTextContents()).slice(-8),
      'Image labels:',
      await page
        .locator('img')
        .evaluateAll((images) => images.map((img) => [img.alt, img.naturalWidth]).slice(-12)),
    )
  throw error
} finally {
  await browser.close()
}
