import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'

/** Mid-animation phone screenshots for a human look (test-results is git-ignored), one folder per project. */
const SHOTS = process.env.TRANSITION_SHOTS ?? join(process.cwd(), 'test-results', 'transitions')
const shotsDir = () => join(SHOTS, test.info().project.name)

// Paths are relative ('login', not '/login'): the pages-motion project runs this spec under the live site's /Woombad/.
async function loginDemo(page: Page) {
  await page.goto('login')
  await page.getByRole('button', { name: 'Masuk ke Mode Demo' }).click()
  await page.waitForURL(/\/dashboard$/)
}

/**
 * Counts the view transitions the app starts (React Router calls document.startViewTransition), those still running,
 * and every dialog exit copy ever put on the page.
 */
async function countTransitions(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __transitions: number; __running: number; __copies: number }
    w.__transitions = 0
    w.__running = 0
    w.__copies = 0
    const start = document.startViewTransition?.bind(document)
    if (start) {
      document.startViewTransition = ((arg: Parameters<typeof start>[0]) => {
        w.__transitions++
        w.__running++
        const transition = start(arg)
        // a transition skipped by the next tap rejects `ready`, and its other promises may never settle
        let ended = false
        const end = () => {
          if (ended) return
          ended = true
          w.__running--
        }
        transition.ready.catch(end)
        void transition.finished.finally(end)
        return transition
      }) as typeof document.startViewTransition
    }
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n instanceof HTMLElement && n.hasAttribute('data-exit-copy')) w.__copies++
    }).observe(document, { childList: true, subtree: true })
  })
}
/** how many exit copies the page has shown so far (with countTransitions) */
const copiesShown = (page: Page) => page.evaluate(() => (window as unknown as { __copies: number }).__copies)
const transitions = (page: Page) => page.evaluate(() => (window as unknown as { __transitions: number }).__transitions)
const motion = (page: Page) => page.evaluate(() => document.documentElement.dataset.pageMotion)
const scrollY = (page: Page) => page.evaluate(() => window.scrollY)
const historyLength = (page: Page) => page.evaluate(() => history.length)
/**
 * The page change has finished: the URL changes first, the new page is drawn inside the transition, so wait for
 * something only the new page has and for the transition the app started to end (with countTransitions).
 */
async function settled(page: Page, newPage: () => Promise<void>) {
  await newPage()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __running?: number }).__running ?? 0)).toBe(0)
}
const exitCopies = (page: Page) => page.locator('body > [data-exit-copy]')
const leaseLinks = (page: Page) => page.locator('main a[href*="/sewa/"]')
const listHeading = (page: Page) => page.getByRole('heading', { name: 'Sewa & Tagihan' })

test.use({ timezoneId: 'Asia/Jakarta' })

test.describe('Transisi halaman & jendela (SPEC 7.9)', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-23T10:00:00+07:00'))
    mkdirSync(shotsDir(), { recursive: true })
  })

  test('a lease slides in from the list and back out; the tabs crossfade; the bar and tabs stay put', async ({ page, context }) => {
    await countTransitions(page)
    await loginDemo(page)
    // the start-up redirect from '/' and the login did not slide anything in
    const before = await transitions(page)

    await page.locator('nav.app-tabbar').getByRole('link', { name: 'Sewa' }).click()
    await page.waitForURL(/\/sewa$/)
    expect(await motion(page)).toBe('tab')
    await settled(page, () => expect(listHeading(page)).toBeVisible())

    // slowed down 10x for a screenshot halfway through the push
    const cdp = await context.newCDPSession(page)
    await cdp.send('Animation.enable')
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 })
    await leaseLinks(page).first().click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    expect(await motion(page)).toBe('push')
    await page.waitForTimeout(1200)
    await page.screenshot({ path: join(shotsDir(), 'push-halfway.png') })
    // the chrome has its own snapshot, so it is not part of the sliding page
    const named = await page.evaluate(() => ['.app-header', '.app-tabbar'].map((s) => getComputedStyle(document.querySelector(s)!).viewTransitionName))
    expect(named).toEqual(['app-header', 'app-tabbar'])
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
    await settled(page, () => expect(listHeading(page)).toHaveCount(0))

    await page.goBack()
    await page.waitForURL(/\/sewa$/)
    expect(await motion(page)).toBe('pop')
    await settled(page, () => expect(listHeading(page)).toBeVisible())
    expect(await transitions(page)).toBe(before + 3)
    // the page answers taps once it has settled
    await leaseLinks(page).first().click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
  })

  test('a new page starts at the top; back, and "Semua sewa" from the list, return to where the list was', async ({ page }) => {
    await countTransitions(page)
    await page.setViewportSize({ width: 360, height: 640 })
    await loginDemo(page)
    await page.locator('nav.app-tabbar').getByRole('link', { name: 'Sewa' }).click()
    await settled(page, () => expect(listHeading(page)).toBeVisible())
    await leaseLinks(page).last().scrollIntoViewIfNeeded()
    const listY = await scrollY(page)
    expect(listY).toBeGreaterThan(100)

    await leaseLinks(page).last().click()
    await settled(page, () => expect(listHeading(page)).toHaveCount(0))
    expect(await scrollY(page)).toBe(0)
    await page.goBack()
    await settled(page, () => expect(listHeading(page)).toBeVisible())
    await expect.poll(() => scrollY(page)).toBe(listY)

    // the page's own "← Semua sewa" goes back too when it came from the list: no new history entry
    await leaseLinks(page).last().click()
    await settled(page, () => expect(listHeading(page)).toHaveCount(0))
    const entries = await historyLength(page)
    await page.getByRole('link', { name: 'Semua sewa' }).click()
    await settled(page, () => expect(listHeading(page)).toBeVisible())
    expect(await motion(page)).toBe('pop')
    await expect.poll(() => scrollY(page)).toBe(listY)
    expect(await historyLength(page)).toBe(entries)
  })

  test('a freshly opened page starts at the top; search-only changes keep the scroll and do not animate', async ({ page }) => {
    await countTransitions(page)
    await page.setViewportSize({ width: 360, height: 640 })
    await loginDemo(page)
    // a page opened fresh, then another one opened fresh: the second never takes the first one's scroll position
    await page.goto('sewa')
    await expect(leaseLinks(page).first()).toBeVisible()
    await leaseLinks(page).last().scrollIntoViewIfNeeded()
    expect(await scrollY(page)).toBeGreaterThan(100)
    await page.goto('rencana')
    await expect(page.getByRole('heading', { name: 'Cek kamar & pesan' })).toBeVisible()
    await page.waitForTimeout(300)
    expect(await scrollY(page)).toBe(0)

    // the planner's dates only change the search params: no transition, the scroll position stays
    await page.evaluate(() => window.scrollTo(0, 120))
    const y = await scrollY(page)
    const count = await transitions(page)
    await page.getByLabel('Check-in').fill('2026-10-27')
    await expect(page).toHaveURL(/mulai=2026-10-27/)
    expect(await transitions(page)).toBe(count)
    expect(await scrollY(page)).toBe(y)
  })

  test('a sheet rises and slides away; its copy is never found by text, role or label and leaves no trace', async ({ page, context }) => {
    await countTransitions(page)
    await loginDemo(page)
    await page.goto('pengeluaran')
    // the header's button; a month without expenses (the 1st, say) shows a second one in the empty state
    await page.getByRole('button', { name: 'Catat pengeluaran' }).first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    expect(await dialog.locator('.modal-panel').evaluate((el) => getComputedStyle(el).animationName)).toBe('sheet-in')
    await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)))

    const cdp = await context.newCDPSession(page)
    await cdp.send('Animation.enable')
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.5 })
    await dialog.getByRole('button', { name: 'Tutup' }).click()
    // the dialog is gone at once; its picture slides away on top: while it is there (read once, not retried) no
    // text, role or label locator finds it, and a tap on the button under it reaches the button
    await expect(exitCopies(page)).toHaveCount(1)
    expect(await page.getByRole('dialog').count()).toBe(0)
    expect(await page.getByText('Template cepat').count()).toBe(0)
    expect(await page.getByLabel('Deskripsi').count()).toBe(0)
    const tapReachesButton = await page.evaluate(() => {
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Catat pengeluaran'))!
      const r = button.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return hit === button || button.contains(hit)
    })
    expect(tapReachesButton).toBe(true)
    expect(await exitCopies(page).count()).toBe(1)
    await page.screenshot({ path: join(shotsDir(), 'sheet-closing.png') })
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 })
    await expect(exitCopies(page)).toHaveCount(0)
    expect(await copiesShown(page)).toBe(1)
  })

  test('a link inside an open sheet: the sheet leaves with the old page, the new page has the chrome on top again', async ({ page }) => {
    await countTransitions(page)
    await loginDemo(page)
    await page.getByTestId('board-tile').and(page.locator('[data-tone="overdue"]')).first().click()
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    // under the sheet's dimming the chrome is part of the page's snapshot
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.app-header')!).viewTransitionName)).toBe('none')
    await sheet.getByRole('link', { name: /Lihat detail sewa/ }).click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    expect(await motion(page)).toBe('push')
    await settled(page, () => expect(page.getByRole('link', { name: 'Semua sewa' })).toBeVisible())
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // it went in the old page's snapshot: no separate exit copy at any point
    expect(await copiesShown(page)).toBe(0)
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.app-header')!).viewTransitionName)).toBe('app-header')
  })

  test('quick taps during a transition end on the last page with nothing left over', async ({ page }) => {
    await countTransitions(page)
    await loginDemo(page)
    const tabs = page.locator('nav.app-tabbar')
    // dispatched straight away, without waiting for the previous transition
    for (const name of ['Sewa', 'Penyewa', 'Biaya', 'Laporan', 'Dashboard', 'Sewa']) await tabs.getByRole('link', { name }).dispatchEvent('click')
    await page.waitForURL(/\/sewa$/)
    await settled(page, () => expect(page.getByRole('heading', { level: 1 })).toHaveText('Sewa & Tagihan'))
    await expect(exitCopies(page)).toHaveCount(0)
  })
})

test.describe('Kurangi gerakan (SPEC 7.9)', () => {
  test.use({ reducedMotion: 'reduce' })

  test('pages and dialogs change at once', async ({ page }) => {
    await countTransitions(page)
    await loginDemo(page)
    await page.locator('nav.app-tabbar').getByRole('link', { name: 'Sewa' }).click()
    await page.waitForURL(/\/sewa$/)
    await leaseLinks(page).first().click()
    await page.waitForURL(/\/sewa\/[^/]+$/)
    await page.goBack()
    await page.waitForURL(/\/sewa$/)
    expect(await transitions(page)).toBe(0)
    await page.goto('pengeluaran')
    // the header's button; a month without expenses (the 1st, say) shows a second one in the empty state
    await page.getByRole('button', { name: 'Catat pengeluaran' }).first().click()
    expect(await page.getByRole('dialog').locator('.modal-panel').evaluate((el) => getComputedStyle(el).animationName)).toBe('none')
    await page.getByRole('dialog').getByRole('button', { name: 'Tutup' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await copiesShown(page)).toBe(0)
  })
})
