import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { aevum, brakeAccountAbi } from '@quantum-brake/brake-sdk'
import { expect, test } from '@playwright/test'
import { createPublicClient, http, type Address, type Hash } from 'viem'
import { serveFork } from '../scripts/serve-fork.ts'

const exec = promisify(execFile)
const sendTimeout = { timeout: 60_000 }

test('phone vault, queue approval and freeze on an Aevum fork, plus desktop smoke', async ({ browser }, info) => {
  const reserved = createServer().listen(0, '127.0.0.1')
  await once(reserved, 'listening')
  const bound = reserved.address()
  assert.ok(bound && typeof bound !== 'string')
  reserved.close()
  await once(reserved, 'close')
  const rpcUrl = `http://127.0.0.1:${bound.port}`
  const args = [
    '--host', '127.0.0.1', '--port', String(bound.port), '--chain-id', String(aevum.id), '--hardfork', 'shanghai',
    '--fork-url', process.env.FORK_URL ?? aevum.rpcUrls.default.http[0], '--silent',
  ]
  if (process.env.FORK_BLOCK) args.push('--fork-block-number', process.env.FORK_BLOCK)
  const anvil = spawn('anvil', args, { stdio: ['ignore', 'ignore', 'inherit'] })
  const stop = () => { anvil.kill() }
  process.once('exit', stop)
  let spawnError: Error | undefined
  anvil.on('error', (error) => { spawnError = error })

  let server: Awaited<ReturnType<typeof serveFork>> | undefined
  try {
    const probe = createPublicClient({ transport: http(rpcUrl, { timeout: 600, retryCount: 0 }) })
    for (let attempt = 0; ; attempt++) {
      if (spawnError) throw spawnError
      assert.equal(anvil.exitCode, null, 'Anvil exited before the fork was ready')
      if ((await probe.request({ method: 'web3_clientVersion' }).catch(() => '')).startsWith('anvil/')) break
      assert.ok(attempt < 60, 'Local anvil fork did not start')
      await sleep(250)
    }
    server = (await serveFork(rpcUrl)).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const origin = `http://127.0.0.1:${address.port}`

    const phone = await browser.newContext({
      viewport: { width: 360, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    })
    const page = await phone.newPage()
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.goto(`${origin}/app/`)
    await page.getByLabel('Vault password', { exact: true }).fill('browser rehearsal password')
    await page.getByLabel('Confirm password', { exact: true }).fill('browser rehearsal password')
    await page.getByRole('button', { name: 'Create vault key' }).click()
    await expect(page.locator('#vault-message')).toContainText(/Vault key created in [\d,.]+ ms/, sendTimeout)
    console.log(await page.locator('#vault-message').textContent())
    await page.getByText('Account setup values').click()
    const downloadEvent = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download encrypted backup' }).click()
    const download = await downloadEvent
    const downloadPath = await download.path()
    assert.ok(downloadPath)
    const backup = await readFile(downloadPath, 'utf8')
    const owner = await page.locator('#owner-hash').innerText()
    const guardian = await page.locator('#guardian-address').innerText()
    const { stdout } = await exec(process.execPath, ['scripts/dev-account.ts', owner, guardian], {
      env: { ...process.env, RPC_URL: rpcUrl }, timeout: 60_000,
    })
    const fixture: { address: Address; pending: string; queued: Hash } = JSON.parse(stdout)
    console.log(`Queued ${fixture.queued}`)
    const url = `${origin}/app/?account=${fixture.address}&pending=${fixture.pending}`
    await page.goto(url)
    await page.getByLabel('Vault password', { exact: true }).fill('browser rehearsal password')
    await page.getByRole('button', { name: 'Unlock vault' }).click()
    await expect(page.locator('#approval-count')).toHaveText('1,024 of 1,024 approvals left')
    await expect(page.locator('#activity-list')).toContainText('Queued', sendTimeout)
    const card = page.locator('#focused-payment')
    await expect(card).toContainText('over your per-payment limit')
    const approve = card.getByRole('button', { name: 'Approve with vault key' })
    await expect(approve).toBeEnabled()
    const screenshots = process.env.SCREENSHOT_DIR ? resolve(process.env.SCREENSHOT_DIR) : info.outputDir
    await mkdir(screenshots, { recursive: true })
    await page.locator('#approvals-panel').screenshot({ path: resolve(screenshots, 'phone-approval.png') })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360)

    async function operationHash(label: string) {
      await expect(page.locator('#operation-message')).toHaveText(`${label} · Confirmed.`, sendTimeout)
      const href = await page.locator('#operation-proof').getAttribute('href')
      const tx = href?.split('/').pop()
      assert.match(tx ?? '', /^0x[0-9a-f]{64}$/)
      await page.getByRole('button', { name: 'Dismiss' }).click()
      return tx as Hash
    }
    await approve.click()
    const approval = await operationHash('Approve payment')
    const activity = page.locator('#activity-list')
    await expect(activity).toContainText('Approved', sendTimeout)
    await expect(activity).toContainText('Paid')
    await expect(activity.locator(`a[href$="${approval}"]`)).toHaveCount(2)
    await expect(page.locator('#approval-count')).toHaveText('1,023 of 1,024 approvals left')
    console.log(`Approve ${approval}`)

    await page.getByRole('button', { name: 'Freeze now' }).click()
    const freeze = await operationHash('Freeze spending')
    await expect(page.locator('#agent-status')).toHaveText('Frozen', sendTimeout)
    await expect(activity).toContainText('Frozen')
    await expect(activity.locator(`a[href$="${freeze}"]`)).toHaveCount(1)
    await page.locator('#activity-panel').screenshot({ path: resolve(screenshots, 'phone-activity.png') })
    console.log(`Freeze ${freeze}`)
    const chain = createPublicClient({ chain: aevum, transport: http(rpcUrl) })
    assert.equal((await chain.getTransactionReceipt({ hash: approval })).status, 'success')
    assert.equal((await chain.getTransactionReceipt({ hash: freeze })).status, 'success')
    const pending = await chain.readContract({
      abi: brakeAccountAbi, address: fixture.address, functionName: 'pendingOf', args: [BigInt(fixture.pending)],
    })
    assert.equal(pending.status, 2)
    assert.deepEqual(pageErrors, [])

    const desktop = await browser.newPage({ viewport: { width: 1366, height: 900 } })
    await desktop.goto(url)
    await expect(desktop.locator('#agent-status')).toHaveText('Frozen', sendTimeout)
    await expect(desktop.locator('#activity-list')).toContainText('Approved')
    await expect(desktop.locator('#vault-note')).toContainText('Read-only')
    await expect(desktop.getByRole('button', { name: 'Freeze now' })).toBeHidden()
    assert.equal(await desktop.evaluate(() => document.documentElement.scrollWidth), 1366)
    await desktop.getByText('Restore an encrypted backup').click()
    await desktop.getByLabel('Or paste the encrypted backup').fill(backup)
    await desktop.getByLabel('Backup password').fill('browser rehearsal password')
    await desktop.getByRole('button', { name: 'Restore backup' }).click()
    await expect(desktop.locator('#vault-note')).toContainText('Read-only backup')
    await expect(desktop.getByRole('button', { name: 'Unfreeze', exact: true })).toBeDisabled()
    await desktop.close()

    await page.getByRole('button', { name: 'Lock vault' }).click()
    await expect(page.getByRole('button', { name: 'Unfreeze', exact: true })).toBeDisabled()
    await page.getByText('Restore an encrypted backup').click()
    await page.getByLabel('Or paste the encrypted backup').fill(backup)
    await page.getByLabel('Backup password').fill('browser rehearsal password')
    await page.getByRole('button', { name: 'Restore backup' }).click()
    await expect(page.locator('#vault-message')).toHaveText('Encrypted backup restored.')
    await expect(page.locator('#approval-count')).toHaveText('1,023 of 1,024 approvals left')
    await page.getByRole('button', { name: 'Unfreeze', exact: true }).click()
    const unfreeze = await operationHash('Unfreeze spending')
    await expect(page.locator('#agent-status')).toHaveText('Active', sendTimeout)
    await expect(page.locator('#approval-count')).toHaveText('1,022 of 1,024 approvals left')
    console.log(`Unfreeze after backup restore ${unfreeze}`)
    await phone.close()
  } finally {
    server?.closeAllConnections()
    server?.close()
    if (anvil.exitCode === null && anvil.signalCode === null && !spawnError) {
      const closed = once(anvil, 'close')
      stop()
      await closed
    }
    process.off('exit', stop)
  }
})
