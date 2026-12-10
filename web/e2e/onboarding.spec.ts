import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { aevum, AEVUM_TUSD8, brakeAccountAbi } from '@quantum-brake/brake-sdk'
import { expect, test, type Page } from '@playwright/test'
import { createPublicClient, erc20Abi, formatEther, http, type Address, type Hash } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import { withFork } from './fork.ts'

const timeout = { timeout: 75_000 }
const password = 'browser onboarding rehearsal'
// Backup, passkey, lock and start over live under the collapsed Key settings disclosure.
const openKeySettings = async (page: Page) => {
  const settings = page.locator('#key-settings')
  if (!await settings.evaluate((details) => (details as HTMLDetailsElement).open)) await settings.locator('summary').first().click()
}

test('phone onboarding sponsors, shops, delivers both reports and freezes on an Aevum fork', async ({ browser }, info) => {
  test.setTimeout(300_000)
  await withFork(true, async ({ rpcUrl, origin }) => {
    const chain = createPublicClient({ chain: aevum, transport: http(rpcUrl) })
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    })
    try {
      const page = await phone.newPage()
      const cdp = await phone.newCDPSession(page)
      await cdp.send('WebAuthn.enable')
      const options = {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true,
        isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true,
      } as const
      const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options })
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      const folder = process.env.SCREENSHOT_DIR ? resolve(process.env.SCREENSHOT_DIR) : info.outputDir
      await mkdir(folder, { recursive: true })
      const screenshot = (selector: string, name: string) =>
        page.locator(selector).screenshot({ path: resolve(folder, `onboarding-${name}.png`) })

      const txFromLink = async (locator: ReturnType<typeof page.locator>) => {
        await expect(locator).toHaveAttribute('href', /\/tx\/0x[0-9a-f]{64}$/, timeout)
        return (await locator.getAttribute('href'))!.split('/').pop() as Hash
      }
      const operation = async (label: string) => {
        await expect(page.locator('#operation-message')).toHaveText(`${label} · Confirmed.`, timeout)
        return txFromLink(page.locator('#operation-proof'))
      }

      await page.goto(`${origin.replace('127.0.0.1', 'localhost')}/app/`)
      await expect(page.getByRole('heading', { name: 'What you’ll do' })).toBeVisible()
      const width = await page.evaluate(() => document.documentElement.scrollWidth)
      assert.equal(width, 390)
      await screenshot('.vault-panel', 'vault')
      await page.getByLabel('Vault password', { exact: true }).fill(password)
      await page.getByLabel('Confirm password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Create vault key' }).click()
      await expect(page.locator('#vault-message')).toContainText('Vault key created', timeout)
      await screenshot('#try-setup', 'create')
      const pendingSetup = page.waitForResponse((response) =>
        response.url().endsWith('/api/sponsor/'), timeout)
      await page.getByRole('button', { name: 'Create my account' }).click()
      const response = await pendingSetup
      const pending = await response.json()
      assert.equal(response.status(), 202, JSON.stringify(pending))
      assert.equal(pending.status, 'pending')
      assert.equal(pending.step, 'deposited')
      assert.ok(pending.transactions.created)
      await expect(page.locator('#try-message')).toHaveText('Adding gas…')
      await expect(page.getByRole('link', { name: 'Account created' })).toBeVisible()
      await expect(page.locator('#try-message')).toHaveText('Account setup confirmed.', timeout)
      const account = await page.locator('#try-address').innerText() as Address
      const created = await txFromLink(page.getByRole('link', { name: 'Account created' }))
      const deposited = await txFromLink(page.getByRole('link', { name: 'Gas deposited' }))
      const funded = await txFromLink(page.getByRole('link', { name: 'tUSD8 funded' }))
      const sponsorCost = (await Promise.all([created, deposited, funded].map(
        (hash) => chain.getTransactionReceipt({ hash }),
      ))).reduce((sum, tx) => sum + tx.gasUsed * tx.effectiveGasPrice, 0n)
      const gas = await chain.readContract({ address: entryPoint07Address, abi: entryPoint07Abi, functionName: 'balanceOf', args: [account] })
      const tokenBalance = (address: Address) => chain.readContract({ address: AEVUM_TUSD8, abi: erc20Abi, functionName: 'balanceOf', args: [address] })
      assert.equal(gas, 3_000_000_000_000_000n)
      assert.equal(await tokenBalance(account), 60_000n)
      console.log(`Sponsor ${account}\n  Create ${created}\n  Deposit ${deposited}\n  Fund ${funded}\n  Fork sponsor gas ${formatEther(sponsorCost)} tQDAY, total ${formatEther(sponsorCost + gas)} tQDAY and 0.06 tUSD8`)
      await screenshot('#try-setup', 'agent')
      await page.getByRole('button', { name: 'Demo agent (hosted)' }).click()
      await expect(page.locator('#try-allowance')).toBeVisible()
      await expect(page.getByLabel('Per-payment limit (tUSD8)')).toHaveValue('0.02')
      await expect(page.getByLabel('Daily limit (tUSD8)')).toHaveValue('0.20')
      await expect(page.getByLabel('Expires in (days)')).toHaveValue('7')
      const merchant = await page.getByLabel('Demo shop address').inputValue() as Address
      await screenshot('#try-allowance', 'allowance')
      await page.getByRole('button', { name: 'Set allowance with vault key' }).click()
      await expect(page.locator('#operation-message')).toContainText('Submitted, waiting for the network…', timeout)
      await expect(page.locator('#operation-hash')).toHaveText(/^0x[0-9a-f]{64}$/)
      const allowance = await operation('Set allowance')
      await expect(page.locator('#approval-count')).toHaveText('1,023 of 1,024 approvals left')
      await page.getByRole('button', { name: 'Dismiss' }).click()

      await page.getByRole('button', { name: 'Run a shopping trip' }).click()
      await expect(page.locator('#trip-basic')).toContainText('Basic report delivered', timeout)
      await expect(page.locator('#trip-basic')).toContainText('Paid')
      const basic = await txFromLink(page.locator('#trip-basic a'))
      await expect(page.locator('#trip-stranger')).toContainText('Blocked', timeout)
      await expect(page.locator('#trip-stranger')).toContainText('Not on your shop list')
      const blocked = await txFromLink(page.locator('#trip-stranger a'))
      await expect(page.locator('#trip-full .pill')).toHaveText('Held for you', timeout)
      await expect(page.locator('#trip-full .pill')).toHaveAttribute('data-state', 'Queued')
      const queued = await txFromLink(page.locator('#trip-full a'))
      await screenshot('#try-trip', 'trip')
      const focused = page.locator('#focused-payment')
      await expect(focused).toContainText('over your per-payment limit', timeout)
      await openKeySettings(page)
      await page.getByText('Set up a passkey').click()
      await page.getByLabel('Confirm your vault password').fill(password)
      await page.getByRole('button', { name: 'Turn on passkey' }).click()
      await expect(page.locator('#vault-message')).toContainText('Passkey unlock enabled', timeout)
      await page.getByRole('button', { name: 'Lock vault' }).click()
      await expect(focused.getByRole('button', { name: 'Approve with vault key' })).toBeDisabled()
      await screenshot('.vault-panel', 'passkey')
      await page.getByRole('button', { name: 'Use Face ID / fingerprint' }).click()
      await expect(page.locator('#vault-message')).toHaveText('Vault unlocked with passkey.', timeout)
      await screenshot('#approvals-panel', 'approval')
      await focused.getByRole('button', { name: 'Approve with vault key' }).click()
      const approved = await operation('Approve payment')
      await expect(page.locator('#trip-full')).toContainText('Full report delivered', timeout)
      await expect(page.locator('#trip-full .pill')).toHaveText('Paid')
      await expect(page.locator('#try-freeze-hint')).toBeVisible()
      await page.getByRole('button', { name: 'Dismiss' }).click()
      await screenshot('#try-trip', 'reports')

      // Hold the browser's receipt lookup; a reload should confirm the already-sent operation from chain logs.
      await page.route('**/api/relay/', (route) => {
        if (route.request().postDataJSON()?.method === 'eth_getUserOperationReceipt') {
          return route.fulfill({ json: { jsonrpc: '2.0', result: null } })
        }
        return route.continue()
      })
      await page.getByRole('button', { name: 'Freeze now' }).click()
      await expect(page.locator('#operation-hash')).toHaveText(/^0x[0-9a-f]{64}$/, timeout)
      await page.reload()
      const freeze = await operation('Freeze spending')
      await page.unroute('**/api/relay/')
      await expect(page.locator('#agent-status')).toHaveText('Frozen', timeout)
      await expect(page.locator('#activity-list')).toContainText('Frozen', timeout)
      await expect(page.locator('#activity-list')).toContainText('Approved', timeout)
      await expect(page.locator('#activity-list')).toContainText('Blocked')
      await page.getByRole('button', { name: 'Dismiss' }).click()
      await screenshot('#activity-panel', 'activity')
      console.log(`  Allowance ${allowance}\n  Paid ${basic}\n  Blocked ${blocked}\n  Queued ${queued}\n  Approved ${approved}\n  Frozen ${freeze}`)

      const [, ownerKeyHash] = await chain.readContract({ address: account, abi: brakeAccountAbi, functionName: 'ownerKey' })
      const { guardian } = await chain.readContract({ address: account, abi: brakeAccountAbi, functionName: 'guardian' })
      const retry = await page.request.post(`${origin}/api/sponsor/`, { data: { ownerKeyHash, guardian } })
      assert.equal(retry.status(), 200)
      assert.deepEqual(await retry.json(), { account, status: 'ready', transactions: { created, deposited, funded } })
      assert.equal(await tokenBalance(account), 0n)
      assert.equal(await tokenBalance(merchant), 1_000_000n)
      await page.reload()
      await expect(page.locator('#agent-status')).toHaveText('Frozen', timeout)
      await expect(page.getByRole('heading', { name: 'What you’ll do' })).toBeHidden()
      await page.getByLabel('Vault password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Unlock vault' }).click()
      await expect(page.locator('#vault-message')).toHaveText('Vault unlocked.')

      page.once('dialog', async (dialog) => {
        assert.match(dialog.message(), /lose the vault key unless you have an encrypted backup/)
        await dialog.accept()
      })
      await openKeySettings(page)
      await page.getByRole('button', { name: 'Start over' }).click()
      await expect(page.getByRole('heading', { name: 'What you’ll do' })).toBeVisible(timeout)
      await expect(page.getByRole('button', { name: 'Create vault key' })).toBeVisible()
      assert.equal(await page.evaluate(() => localStorage.getItem('qb-account')), null)

      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
      await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { ...options, hasPrf: false } })
      await page.getByLabel('Vault password', { exact: true }).fill(password)
      await page.getByLabel('Confirm password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Create vault key' }).click()
      await openKeySettings(page)
      await page.getByText('Set up a passkey').click()
      await page.getByLabel('Confirm your vault password').fill(password)
      await page.getByRole('button', { name: 'Turn on passkey' }).click()
      await expect(page.locator('#vault-message')).toContainText('does not support passkey unlock', timeout)
      await page.getByRole('button', { name: 'Lock vault' }).click()
      await expect(page.getByRole('button', { name: 'Use Face ID / fingerprint' })).toBeHidden()
      await page.getByLabel('Vault password', { exact: true }).fill(password)
      await page.getByRole('button', { name: 'Unlock vault' }).click()
      await expect(page.locator('#vault-message')).toHaveText('Vault unlocked.')

      await page.getByRole('button', { name: 'Create my account' }).click()
      await expect(page.locator('#try-message')).toHaveText('Account setup confirmed.', timeout)
      const mcpAccount = await page.locator('#try-address').innerText() as Address
      await page.getByRole('button', { name: 'My own agent (MCP)' }).click()
      const env = await page.getByLabel('mcp.env').inputValue()
      const mcpKey = env.match(/BRAKE_SESSION_KEY=(0x[0-9a-f]{64})/)?.[1] as Hash | undefined
      assert.ok(mcpKey)
      assert.ok(env.includes(`BRAKE_ACCOUNT=${mcpAccount}`))
      await page.getByRole('button', { name: 'I saved my session key' }).click()
      await expect(page.getByLabel('mcp.env')).toHaveValue('')
      assert.ok(!await page.evaluate(() => JSON.stringify(localStorage)).then((stored) => stored.includes(mcpKey)))
      await page.getByRole('button', { name: 'Set allowance with vault key' }).click()
      const mcpAllowance = await operation('Set allowance')
      const mcp = await chain.readContract({ address: mcpAccount, abi: brakeAccountAbi, functionName: 'allowance' })
      assert.equal(mcp.sessionKey, privateKeyToAccount(mcpKey).address)
      await expect(page.getByRole('button', { name: 'Run a shopping trip' })).toBeHidden()
      console.log(`  MCP allowance ${mcpAllowance}`)
      assert.deepEqual(errors, [])
    } finally {
      await phone.close()
    }
  })
})
