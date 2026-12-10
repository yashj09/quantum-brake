import { expect, test, type Page } from '@playwright/test'

// Runs the judge path against the deployed site and live Aevum. It spends from the demo sponsor, so it only
// runs when LIVE_ORIGIN is set: LIVE_ORIGIN=https://quantum-brake.vercel.app pnpm exec playwright test --config e2e/playwright.config.ts live-judge
const origin = process.env.LIVE_ORIGIN
const timeout = { timeout: 180_000 }
const password = 'live judge rehearsal'
// Backup, passkey, lock and start over live under the collapsed Key settings disclosure.
const openKeySettings = async (page: Page) => {
  const settings = page.locator('#key-settings')
  if (!await settings.evaluate((details) => (details as HTMLDetailsElement).open)) await settings.locator('summary').first().click()
}

test('judge path on the live site', async ({ browser }) => {
  test.skip(!origin, 'set LIVE_ORIGIN to run against a deployment')
  test.setTimeout(1_500_000)
  const phone = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
  })
  const page = await phone.newPage()
  const cdp = await phone.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true,
    },
  })
  page.on('pageerror', (error) => console.log(`pageerror ${error.message}`))
  page.on('response', (response) => {
    if (response.url().includes('/api/') && response.status() >= 400) {
      response.text().then((body) => console.log(`${response.status()} ${response.url()} ${body.slice(0, 400)}`), () => {})
    }
  })
  const link = async (locator: ReturnType<typeof page.locator>) => {
    await expect(locator).toHaveAttribute('href', /\/tx\/0x[0-9a-f]{64}$/, timeout)
    return (await locator.getAttribute('href'))!.split('/').pop()
  }
  const operation = async (label: string) => {
    await expect(page.locator('#operation-message')).toHaveText(`${label} · Confirmed.`, timeout)
    return link(page.locator('#operation-proof'))
  }
  const step = async (name: string, run: () => Promise<unknown>) => {
    const started = Date.now()
    try {
      const result = await run()
      console.log(`ok   ${name} ${result ?? ''} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
    } catch (error) {
      console.log(`FAIL ${name}: ${(error as Error).message.split('\n')[0]}`)
      console.log(`     operation: ${await page.locator('#operation-message').innerText().catch(() => '')}`)
      console.log(`     try: ${await page.locator('#try-message').innerText().catch(() => '')}`)
      await page.screenshot({ path: `../test-results/live-${name.replace(/\W+/g, '-')}.png`, fullPage: true })
      throw error
    }
  }

  await page.goto(`${origin}/app/`)
  await step('vault key', async () => {
    await page.getByLabel('Vault password', { exact: true }).fill(password)
    await page.getByLabel('Confirm password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Create vault key' }).click()
    await expect(page.locator('#vault-message')).toContainText('Vault key created', timeout)
  })
  await step('sponsored account', async () => {
    await page.getByRole('button', { name: 'Create my account' }).click()
    await expect(page.locator('#try-message')).toHaveText('Account setup confirmed.', timeout)
    return `${await page.locator('#try-address').innerText()} created ${await link(page.getByRole('link', { name: 'Account created' }))}`
  })
  await step('set allowance (owner lane via bundler)', async () => {
    await page.getByRole('button', { name: 'Demo agent (hosted)' }).click()
    await page.getByRole('button', { name: 'Set allowance with vault key' }).click()
    const tx = await operation('Set allowance')
    await page.getByRole('button', { name: 'Dismiss' }).click()
    return tx
  })
  await step('trip: paid', async () => {
    await page.getByRole('button', { name: 'Run a shopping trip' }).click()
    await expect(page.locator('#trip-basic')).toContainText('Basic report delivered', timeout)
    return link(page.locator('#trip-basic a'))
  })
  await step('trip: blocked', async () => {
    await expect(page.locator('#trip-stranger')).toContainText('Blocked', timeout)
    return link(page.locator('#trip-stranger a'))
  })
  await step('trip: queued', async () => {
    await expect(page.locator('#trip-full .pill')).toHaveText('Held for you', timeout)
    return link(page.locator('#trip-full a'))
  })
  await step('passkey unlock', async () => {
    await openKeySettings(page)
    await page.getByText('Set up a passkey').click()
    await page.getByLabel('Confirm your vault password').fill(password)
    await page.getByRole('button', { name: 'Turn on passkey' }).click()
    await expect(page.locator('#vault-message')).toContainText('Passkey unlock enabled', timeout)
    await page.getByRole('button', { name: 'Lock vault' }).click()
    await page.getByRole('button', { name: 'Use Face ID / fingerprint' }).click()
    await expect(page.locator('#vault-message')).toHaveText('Vault unlocked with passkey.', timeout)
  })
  await step('approve (owner lane via bundler)', async () => {
    await page.locator('#focused-payment').getByRole('button', { name: 'Approve with vault key' }).click()
    const tx = await operation('Approve payment')
    await expect(page.locator('#trip-full')).toContainText('Full report delivered', timeout)
    await page.getByRole('button', { name: 'Dismiss' }).click()
    return tx
  })
  await step('freeze (guardian lane via bundler)', async () => {
    await page.getByRole('button', { name: 'Freeze now' }).click()
    const tx = await operation('Freeze spending')
    await expect(page.locator('#agent-status')).toHaveText('Frozen', timeout)
    return tx
  })
  await page.screenshot({ path: '../test-results/live-finished.png', fullPage: true })
})
