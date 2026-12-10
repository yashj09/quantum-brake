import {
  aevum, brakeAccountAbi, submitCall, submitOwnerCall, toGuardianAccount, toOwnerAccount,
} from '@quantum-brake/brake-sdk'
import { BaseError, encodeFunctionData, getAddress, isAddress, isAddressEqual, formatUnits,
  type Address, type Hash, type Hex } from 'viem'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import deployment from '../../deployments/44005.json' with { type: 'json' }
import purchase from '../../deployments/purchase-44005.json' with { type: 'json' }
import { groupActivity, outcomeLabel, type Activity } from './activity.ts'
import { loadConfig } from './demo-api.ts'
import { History } from './history.ts'
import { accountContract, bundler, client, explorer, readAccount } from './network.ts'
import { passkeyAvailable } from './passkey.ts'
import { Onboarding } from './onboarding.ts'
import { Vault } from './vault.ts'
import { approvalsLeft } from './vault-sign.ts'
import { finishedDemo, Waiter } from './waiting.ts'

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const text = (id: string, value: string) => { el(id).textContent = value }
const show = (id: string, visible = true) => { el(id).hidden = !visible }
const enable = (id: string, enabled = true) => { el<HTMLButtonElement>(id).disabled = !enabled }
const input = (id: string) => el<HTMLInputElement>(id)
const link = (id: string, href: string) => { el<HTMLAnchorElement>(id).href = href }
const short = (value: string) => `${value.slice(0, 8)}…${value.slice(-4)}`
const date = (seconds: bigint | number) => new Date(Number(seconds) * 1000).toLocaleString(undefined, {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
})
const clock = (seconds: bigint | number) => {
  const when = new Date(Number(seconds) * 1000)
  return when.toDateString() === new Date().toDateString()
    ? when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : date(seconds)
}
function amount(value: bigint) {
  const [integer, fraction = ''] = formatUnits(value, 6).split('.')
  return `${BigInt(integer!).toLocaleString()}.${fraction.padEnd(2, '0')}`
}
const currency = (value: bigint) => `${amount(value)} tUSD8`
const issue = (error: unknown, fallback: string) => error instanceof BaseError ? error.shortMessage
  : error instanceof Error ? error.message : fallback

const params = new URLSearchParams(location.search)
const pendingParam = params.get('pending')
const parsedPending = pendingParam && /^\d{1,78}$/.test(pendingParam) ? BigInt(pendingParam) : undefined
const focusId = parsedPending !== undefined && parsedPending < 1n << 256n ? parsedPending : undefined
const vault = new Vault()
const operationWait = new Waiter('operation-wait')
// Names for addresses the app knows. Everything else keeps its hex in a title.
const shops = new Set([purchase.merchant.toLowerCase()])
void loadConfig().then(({ merchant }) => {
  if (!merchant) return
  shops.add(merchant.toLowerCase())
  if (view) renderActivity(view)
  if (view?.account) renderPending(view)
}, () => {})
function payeeName(payee: Address, kind?: Activity['kind']) {
  if (shops.has(payee.toLowerCase())) return 'Demo report shop'
  return kind === 'Blocked' ? 'Unknown address' : `Shop ${short(payee)}`
}
const idleLimit = 300_000
const hiddenLimit = 60_000
let lastActive = Date.now()
let hiddenAt = document.hidden ? Date.now() : undefined
let lockTimer: ReturnType<typeof setTimeout>
let lockVersion = 0
let vaultBusy = false
let vaultError = ''
let busy = false

type AccountData = Awaited<ReturnType<typeof readAccount>>
type Pending = Awaited<ReturnType<typeof readPending>>
type Submitted = { label: string; hash: Hash; fromBlock: string; approvalId?: string }
type Stamp = { amount: bigint; payee: Address; tx: Hash; at: number }
const submissionKey = (address: Address) => `qb-operation/${address}`

function savedSubmission(address: Address): Submitted | undefined {
  const saved = sessionStorage.getItem(submissionKey(address))
  if (saved) return JSON.parse(saved) as Submitted
}
type View = {
  address: Address; focus?: bigint; history: History; account?: AccountData; pending: Pending[]
  pendingError?: string; pendingRevision: number; historyErrors: { recent?: string; older?: string }; historyReady: boolean
  confirmedBlock?: bigint; refreshTimer?: ReturnType<typeof setTimeout>; repollHistory?: boolean
  syncing?: boolean; resync?: boolean; paging?: boolean; focused?: boolean; gas?: bigint; gasTx?: Hash
  stamp?: Stamp
}
let view: View | undefined

const readPending = async (address: Address, id: bigint, blockNumber: bigint) => ({
  id, ...await client.readContract({ ...accountContract(address), functionName: 'pendingOf', args: [id], blockNumber }),
})

const onboarding = new Onboarding({
  open: (address) => openAccount(address),
  focus: (address, id) => {
    if (view?.address !== address) return
    view.focus = id
    view.focused = false
    void sync(view)
  },
  allowance: async (address, { sessionKey, days, perPaymentCap, dailyCap, shop }) => {
    const current = view
    if (current?.address !== address || !current.account) return
    const now = (await client.getBlock({ blockTag: 'latest' })).timestamp
    return operate(current, 'Set allowance', encodeFunctionData({
      abi: brakeAccountAbi, functionName: 'setAllowance',
      args: [{
        sessionKey, perPaymentCap, dailyCap, validUntil: Number(now) + days * 86_400, maxBlockedPerDay: 3,
      }, [shop], []],
    }), false)
  },
  layout: () => placeVault(),
}, finishedDemo)

function openAccount(value: string, focus?: bigint, save = true) {
  if (!isAddress(value, { strict: false })) {
    text('account-message', 'Enter a valid account address.')
    return
  }
  const address = getAddress(value)
  if (save) localStorage.setItem('qb-account', address)
  input('account').value = address
  for (const id of ['status-bar', 'demo-banner', 'account-panel', 'approvals-panel', 'activity-panel', 'technical', 'operation']) show(id, false)
  text('account-message', 'Reading QDay Aevum…')
  clearTimeout(view?.refreshTimer)
  view = { address, focus, history: new History(address), pending: [], pendingRevision: 0, historyErrors: {}, historyReady: false }
  const pending = savedSubmission(address)
  if (pending) showSubmitted(pending, true)
  renderVault()
  void sync(view)
}

async function sync(current: View) {
  if (current.syncing) {
    current.resync = true
    return
  }
  current.syncing = true
  try {
    const account = await readAccount(current.address)
    if (view !== current) return
    if (current.confirmedBlock !== undefined && account.blockNumber < current.confirmedBlock) {
      text('account-message', 'Refreshing confirmed activity…')
      return
    }
    current.account = account
    renderAccount(current, account)
    const missing = current.pending.length < Number(account.pendingCount)
    if (!current.historyErrors.older && (current.history.cursor === undefined || missing && current.history.cursor)) {
      void loadOlder(current)
    }
    try {
      const repoll = current.repollHistory
      current.repollHistory = false
      await current.history.poll(account.blockNumber, repoll)
      delete current.historyErrors.recent
      current.historyReady = true
    } catch {
      current.historyErrors.recent = 'Could not refresh recent activity. Retrying shortly.'
    }
    await reconcile(current)
    if (!busy) await reconcileSubmission(current)
  } catch {
    if (view !== current) return
    current.account = undefined
    current.pendingRevision++
    text('pending-message', 'Approval controls are paused until the account can refresh.')
    el('pending-list').replaceChildren()
    renderVault()
    text('account-message', navigator.onLine
      ? 'Could not read this account. Check the address or try again.'
      : 'You’re offline. Reconnect to refresh this account.')
  } finally {
    current.syncing = false
    if (current.resync && view === current) {
      current.resync = false
      void sync(current)
    }
  }
}

async function refreshPending(current: View) {
  const account = current.account
  if (!account || view !== current) return
  const revision = ++current.pendingRevision
  current.pendingError = undefined
  try {
    const resolved = new Set(current.history.events.flatMap((event) =>
      event.kind === 'Approved' || event.kind === 'Declined' ? [event.id] : []))
    const candidates = new Set(current.history.events.flatMap((event) =>
      event.kind === 'Queued' && event.id !== undefined && !resolved.has(event.id) ? [event.id] : []))
    if (current.focus !== undefined) candidates.add(current.focus)
    const entries = await Promise.all([...candidates].map((id) => readPending(current.address, id, account.blockNumber)))
    if (current.pendingRevision !== revision) return
    current.pending = entries.filter((entry) => entry.status === 1)
      .sort((a, b) => Number(b.id === current.focus) - Number(a.id === current.focus) || b.createdAt - a.createdAt)
    if (current.pending.length < Number(account.pendingCount) && current.history.cursor) {
      current.pendingError = 'Looking for queued payments in older activity. You can also load the next page below.'
    } else if (current.pending.length < Number(account.pendingCount)) {
      current.pendingError = 'Some queued payments could not be found in the available activity.'
    } else if (current.focus !== undefined && !current.pending.some((entry) => entry.id === current.focus)) {
      current.pendingError = 'The payment in this link is no longer waiting for approval.'
    }
  } catch {
    if (current.pendingRevision !== revision) return
    current.pending = []
    current.pendingError = 'Could not read queued payments. Retrying shortly.'
  }
  if (view === current) renderPending(current)
}

async function reconcile(current: View) {
  if (view !== current) return
  renderActivity(current)
  await refreshPending(current)
  void fillActivityDetails(current)
  void refreshGas(current)
}

async function loadOlder(current: View) {
  if (current.paging) return
  current.paging = true
  renderActivity(current)
  try {
    await current.history.older()
    current.historyReady = true
    delete current.historyErrors.older
  } catch {
    current.historyErrors.older = 'Could not load older activity. Try again.'
  } finally {
    current.paging = false
    await reconcile(current)
  }
}

async function fillActivityDetails(current: View) {
  await current.history.fillDetails()
  if (view === current) renderActivity(current)
}

async function refreshGas(current: View) {
  const approval = current.history.events.find((event) => event.kind === 'Approved')
  if (!approval || approval.tx === current.gasTx) return
  try {
    const { gasUsed } = await client.getTransactionReceipt({ hash: approval.tx })
    if (view !== current) return
    current.gasTx = approval.tx
    current.gas = gasUsed
    text('gas', gasUsed.toLocaleString())
  } catch {
    if (view === current && !current.gas) text('gas', 'Unavailable')
  }
}

function renderAccount(current: View, account: AccountData) {
  const { allowance, spent, pendingCount, balance, status, owner, guardian } = account
  text('account-message', '')
  text('network-block', `Aevum testnet, block ${account.blockNumber.toLocaleString()}`)
  text('balance', amount(balance))
  text('agent-status', status)
  el('agent-status').dataset.state = status
  el('status-bar').dataset.state = status
  text('freeze-until', {
    Frozen: `Spending frozen until ${date(guardian.frozenUntil)}.`,
    Active: 'Your agent can spend within your limits.',
    Expired: 'The allowance has expired. Your agent cannot spend.',
    'No allowance': 'No allowance yet. Your agent cannot spend.',
  }[status] ?? '')
  text('spent', currency(spent))
  el<HTMLMeterElement>('spent-meter').value = allowance.dailyCap ? Number(spent * 100n / allowance.dailyCap) : 0
  text('daily', currency(allowance.dailyCap))
  text('per-payment', currency(allowance.perPaymentCap))
  onboarding.observe(current.address, allowance.sessionKey)
  text('expires', allowance.validUntil ? date(allowance.validUntil) : 'No expiry set')
  text('pending-count', pendingCount.toString())
  link('account-proof', `${explorer}/address/${current.address}`)
  text('epoch', owner[2].toString())
  text('used', `${owner[3]} of ${owner[4]}`)
  text('gas', current.gas?.toLocaleString() ?? 'No approval found yet')
  const factory = deployment.contracts.BrakeAccountFactory.address
  for (const [id, addr] of [['verifier', owner[0]], ['factory', factory]] as const) {
    text(id, short(addr))
    el(id).title = addr
    link(id, `${explorer}/address/${addr}`)
  }
  for (const id of ['status-bar', 'account-panel', 'activity-panel', 'technical']) show(id)
  if (!current.historyReady) text('activity-message', 'Loading activity…')
  renderVault()
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, value: string, className?: string) {
  const element = document.createElement(tag)
  element.textContent = value
  if (className) element.className = className
  return element
}

function txLink(tx: Hash) {
  const anchor = node('a', 'View transaction', 'text-link')
  anchor.href = `${explorer}/tx/${tx}`
  return anchor
}

function paymentAge(created: number, now: bigint) {
  const age = Math.max(0, Number(now) - created)
  if (age < 60) return 'Just now'
  if (age < 3600) return `${Math.floor(age / 60)} min ago`
  if (age < 86400) return `${Math.floor(age / 3600)} hr ago`
  return `${Math.floor(age / 86400)} days ago`
}

function awaitingConfirmedBlock(current: View) {
  return current.confirmedBlock !== undefined && (current.account?.blockNumber ?? -1n) < current.confirmedBlock
}

function maySign(account: AccountData | undefined) {
  return Boolean(account && vault.record?.ownerHash === account.owner[1] && vault.unlocked
    && vault.frontier !== undefined && approvalsLeft(vault.frontier, account.bitmap))
}

function renderPending(current: View) {
  const account = current.account
  const list = el('pending-list')
  if (!account) return
  const { history } = current
  text('pending-message', current.stamp && !current.pending.length ? ''
    : current.pendingError ?? (current.pending.length ? '' : account.pendingCount
      ? 'Finding queued payments…' : 'No payments waiting for approval.'))
  text('approvals-title', current.stamp && !current.pending.length ? 'Approved' : 'Needs your approval')
  show('approvals-panel', Boolean(current.pending.length || current.pendingError || account.pendingCount
    || current.focus !== undefined || current.stamp))
  const focusedElement = document.activeElement instanceof HTMLButtonElement && list.contains(document.activeElement)
    ? document.activeElement.id : undefined
  list.replaceChildren(...current.pending.map((entry) => {
    const reason = history.events.find((event) => event.kind === 'Queued' && event.id === entry.id)?.reason
    const focused = current.focus === entry.id
    const expired = account.now >= BigInt(entry.createdAt) + 604800n
    const article = node('article', '', focused ? 'approval-card focused' : 'approval-card')
    if (focused) {
      article.id = 'focused-payment'
      article.tabIndex = -1
    }
    const figure = node('p', amount(entry.amount), 'approval-amount')
    figure.append(' ', node('span', 'tUSD8'))
    const payee = node('p', 'to ', 'approval-payee')
    const name = node('strong', payeeName(entry.payee))
    name.title = entry.payee
    payee.append(name)
    article.append(node('p', 'Your agent wants to pay', 'approval-ask'), figure, payee, node('p',
      `${expired ? 'Approval expired.' : reason ? `Held because it is ${reason}.` : 'Held because it is over a spending limit.'} Queued ${paymentAge(entry.createdAt, account.now).toLowerCase()}.`,
      'approval-why'))
    const actions = node('div', '', 'actions')
    const approve = node('button', 'Approve with vault key', 'button button-primary')
    const decline = node('button', 'Decline', 'button')
    approve.id = `approve-${entry.id}`
    decline.id = `decline-${entry.id}`
    approve.disabled = busy || awaitingConfirmedBlock(current) || expired || !maySign(account)
    decline.disabled = busy || awaitingConfirmedBlock(current) || !maySign(account)
    approve.onclick = () => void operate(current, 'Approve payment', encodeFunctionData({
      abi: brakeAccountAbi, functionName: 'approvePending', args: [entry.id, entry.payee, entry.amount],
    }), false, entry.id).then((tx) => {
      if (!tx) return
      stampApproval(current, entry.id, tx, entry)
      void onboarding.approved(current.address, entry.id, tx)
    })
    decline.onclick = () => void operate(current, 'Decline payment', encodeFunctionData({
      abi: brakeAccountAbi, functionName: 'declinePending', args: [entry.id],
    }), false)
    actions.append(approve, decline)
    article.append(actions, node('p', 'Signed with your post-quantum key.', 'approval-micro'))
    if (!maySign(account) && vault.record?.ownerHash === account.owner[1] && !vault.unlocked) {
      article.append(node('p', 'Unlock your vault to respond.', 'muted'))
    }
    return article
  }))
  renderStamp(current)
  if (focusedElement) document.getElementById(focusedElement)?.focus({ preventScroll: true })
  if (current.focus !== undefined && !current.focused && el('focused-payment')) {
    current.focused = true
    el('focused-payment').focus({ preventScroll: true })
    el('focused-payment').scrollIntoView({ block: 'center' })
  }
  placeVault()
}

// The approval moment: a stamp lands on the payment the owner just approved.
function stampApproval(current: View, id: bigint, tx: Hash, entry?: { amount: bigint; payee: Address }) {
  const payment = entry ?? current.history.events.find((event) => event.kind === 'Queued' && event.id === id)
  if (!payment?.amount || !payment.payee || current.stamp?.tx === tx) return
  current.stamp = { amount: payment.amount, payee: payment.payee, tx, at: Date.now() / 1000 }
  if (view === current && current.account) renderPending(current)
}

function renderStamp(current: View) {
  const box = el('approved-stamp')
  const stamp = current.stamp
  show('approved-stamp', Boolean(stamp))
  if (!stamp || box.dataset.tx === stamp.tx) return
  box.dataset.tx = stamp.tx
  const line = node('p', `You approved ${currency(stamp.amount)} to `)
  const name = node('strong', payeeName(stamp.payee))
  name.title = stamp.payee
  line.append(name, '.')
  const mark = node('span', `Approved ${clock(stamp.at)}`, 'stamp stamp-land')
  box.replaceChildren(mark, line, node('p', 'Signed with your post-quantum key.', 'approval-micro'), txLink(stamp.tx))
}

const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

function summary(kinds: Set<Activity['kind']>, reason?: string) {
  if (kinds.has('Frozen')) return ''
  if (kinds.has('Queued') && kinds.has('Paid')) return `Held: ${reason ?? 'over a spending limit'}. You approved it, then it was paid.`
  if (kinds.has('Declined')) return `Held: ${reason ?? 'over a spending limit'}. You declined it.`
  if (kinds.has('Queued') && kinds.has('Approved')) return 'You approved it.'
  if (kinds.has('Queued')) return `Held for your approval: ${reason ?? 'over a spending limit'}.`
  if (kinds.has('Blocked')) return `${sentence(reason ?? 'Blocked by your limits')}. No tokens moved.`
  if (kinds.has('Approved')) return 'You approved a held payment.'
  return 'Paid within your limits.'
}

function story(current: View) {
  const kinds = new Set(current.history.events.map((event) => event.kind))
  const parts = ([['Paid', 'paid'], ['Blocked', 'blocked'], ['Queued', 'held'], ['Approved', 'approved by the owner'],
    ['Declined', 'declined by the owner'], ['Frozen', 'frozen by the guardian']] as const)
    .filter(([kind]) => kinds.has(kind)).map(([, words]) => words)
  if (!parts.length) return current.historyReady ? 'No payments on this account yet.' : 'Loading this account’s record…'
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]!
  return `${sentence(list)}. Every step below links to its Aevum transaction.`
}

function renderBanner() {
  const current = view
  const record = vault.record
  const readOnly = Boolean(current?.account && !vaultError && record?.ownerHash !== current.account.owner[1])
  show('demo-banner', readOnly)
  show('vault-card', !readOnly)
  if (!readOnly || !current) return
  const demo = params.get('demo') === '1' || isAddressEqual(current.address, finishedDemo)
  text('demo-title', demo ? 'Finished demo' : 'Read-only view')
  text('demo-story', story(current))
  text('demo-note', [el('vault-note').textContent ?? '', spentNote(current)].filter(Boolean).join(' '))
}

// A read-only account with nothing left: say where its tokens went, from its own Paid events.
function spentNote({ account, history, historyReady }: View) {
  if (!account || account.balance !== 0n || !historyReady || history.cursor !== null) return ''
  const approvals = new Set(history.events.flatMap((event) => event.kind === 'Approved' ? [event.tx] : []))
  let own = 0n
  let approved = 0n
  for (const event of history.events) {
    if (event.kind !== 'Paid' || event.amount === undefined) continue
    if (approvals.has(event.tx)) approved += event.amount
    else own += event.amount
  }
  if (own + approved === 0n) return ''
  const parts = [own ? `${amount(own)} paid on its own` : '', approved ? `${amount(approved)} after the owner’s approval` : ''].filter(Boolean)
  return `All ${currency(own + approved)} was spent: ${parts.join(', ')}.`
}

function placeVault() {
  const card = el('vault-card')
  const active = document.activeElement
  // Never pull a field out from under someone typing in it.
  if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && card.contains(active)
    && active.checkVisibility()) return
  const locked = Boolean(vault.record && !vault.unlocked && !vaultError)
  const target = onboarding.keyStep ? el('step-key-body')
    : locked || !el('approvals-panel').hidden ? el('vault-slot-approval') : el('vault-slot')
  if (card.parentElement !== target) target.append(card)
}

function renderActivity(current: View) {
  if (view !== current) return
  const { history, historyErrors, historyReady, paging } = current
  const problems = [historyErrors.recent, historyErrors.older].filter(Boolean)
  text('activity-message', problems.join(' ') || (paging && !historyReady ? 'Loading activity…'
    : history.events.length ? '' : historyReady ? 'No activity yet.' : 'Loading activity…'))
  show('older', history.cursor !== null)
  enable('older', !paging)
  text('older', paging ? 'Loading…' : historyErrors.older ? 'Retry older activity' : 'Load older activity')
  const queues = new Map(history.events.filter((event) => event.kind === 'Queued').map((event) => [event.id, event]))
  const detail = (event: Activity) => event.amount !== undefined ? event : queues.get(event.id)
  el('activity-list').replaceChildren(...groupActivity(history.events).map(({ events }) => {
    const item = node('li', '', 'entry')
    const kinds = new Set(events.map((event) => event.kind))
    const payment = events.map(detail).find((event) => event?.amount !== undefined)
    const reason = events.find((event) => event.reason)?.reason
    const heading = node('div', '', 'entry-head')
    if (kinds.has('Frozen')) {
      const until = events.find((event) => event.until)?.until
      heading.append(node('h3', 'Spending frozen'))
      item.append(heading)
      if (until) item.append(node('p', `Until ${date(until)}, by the guardian key.`, 'entry-reason'))
    } else {
      const title = node('h3', payment?.payee ? payeeName(payment.payee, kinds.has('Blocked') ? 'Blocked' : undefined) : 'Payment')
      if (payment?.payee) title.title = payment.payee
      heading.append(title)
      if (payment?.amount !== undefined) heading.append(node('strong', currency(payment.amount)))
      item.append(heading, node('p', summary(kinds, reason), 'entry-reason'))
    }
    const timeline = node('ol', '', 'timeline')
    for (const event of [...events].reverse()) {
      const step = node('li', '')
      const chip = node('span', outcomeLabel(event.kind), 'pill')
      chip.dataset.state = event.kind
      const when = node('time', event.time === undefined ? `Block ${event.block.toLocaleString()}` : clock(event.time))
      if (event.time !== undefined) when.dateTime = new Date(event.time * 1000).toISOString()
      step.append(chip, when, txLink(event.tx))
      timeline.append(step)
    }
    item.append(timeline)
    return item
  }))
  renderBanner()
}

function renderVault() {
  const record = vault.record
  const account = view?.account
  show('vault-form', !vaultError && !vault.unlocked)
  const hasPasskey = record?.envelope.unlock.passkey?.rpId === location.hostname
  show('passkey-unlock', !vaultError && !vault.unlocked && hasPasskey && passkeyAvailable())
  show('passkey-setup', !vaultError && vault.unlocked && !hasPasskey && passkeyAvailable())
  enable('passkey-unlock', !vaultBusy)
  enable('passkey-enable', !vaultBusy)
  enable('vault-submit', !vaultBusy)
  text('vault-submit', record ? 'Unlock vault' : 'Create vault key')
  input('password').autocomplete = record ? 'current-password' : 'new-password'
  input('password').minLength = record ? 1 : 12
  show('confirm-label', !record)
  input('confirm-password').required = !record
  show('vault-state', Boolean(record))
  text('vault-state', vault.unlocked ? 'Unlocked' : 'Locked')
  show('lock', vault.unlocked)
  show('backup', Boolean(record))
  show('restore', !vaultError)
  show('setup-values', Boolean(record))
  text('owner-hash', record?.ownerHash ?? '')
  const guardian = vault.guardian
  show('guardian-row', Boolean(guardian))
  text('guardian-address', guardian?.address ?? '')
  onboarding.updateVault(record && guardian && vault.frontier !== undefined
    ? { ownerKeyHash: record.ownerHash, guardian: guardian.address } : undefined, !busy && maySign(account))
  show('start-over', Boolean(record || localStorage.getItem('qb-account')))
  const matches = record && account && record.ownerHash === account.owner[1]
  text('vault-note', vaultError || (account && !matches
    ? 'Read-only for this account. Its vault key is on another device or held outside this browser.'
    : record && vault.frontier === undefined
      ? 'Read-only backup. This browser has no record of approvals already signed with this key.'
      : record ? 'Your vault locks after 5 minutes idle or 60 seconds in the background.'
        : 'Choose a password of at least 12 characters. It encrypts the key in this browser.'))
  show('approval-count', Boolean(record && vault.frontier !== undefined))
  if (record && vault.frontier !== undefined) {
    const left = approvalsLeft(vault.frontier, matches ? account.bitmap : [0n, 0n, 0n, 0n])
    text('approval-count', `${left.toLocaleString()} of 1,024 approvals left`)
  }
  show('safety', Boolean(account))
  const guardianMatches = account && guardian && isAddressEqual(account.guardian.guardian, guardian.address)
  text('guardian-note', guardianMatches ? 'Pause new agent payments for 24 hours.'
    : 'The guardian key for this account is held outside this browser.')
  show('freeze', Boolean(guardianMatches))
  show('unfreeze', account?.status === 'Frozen' && Boolean(matches))
  const awaitingRefresh = view && awaitingConfirmedBlock(view)
  enable('freeze', !busy && !awaitingRefresh)
  enable('unfreeze', !busy && !awaitingRefresh && maySign(account))
  el('vault-card').dataset.mode = record && vault.unlocked ? 'quiet' : 'full'
  renderBanner()
  if (view && account) renderPending(view)
  placeVault()
}

function lockVault() {
  lockVersion++
  vault.lock()
  clearTimeout(lockTimer)
  renderVault()
}

function lockExpired() {
  const now = Date.now()
  return now - lastActive >= idleLimit || (hiddenAt !== undefined && now - hiddenAt >= hiddenLimit)
}

function scheduleLock() {
  clearTimeout(lockTimer)
  if (!vault.unlocked && !vaultBusy) return
  if (lockExpired()) {
    lockVault()
    text('vault-message', 'Vault locked.')
    return
  }
  const deadline = Math.min(lastActive + idleLimit, hiddenAt === undefined ? Infinity : hiddenAt + hiddenLimit)
  lockTimer = setTimeout(scheduleLock, Math.max(0, deadline - Date.now()))
}

function onActivity() {
  if (lockExpired() && vault.unlocked) scheduleLock()
  lastActive = Date.now()
  scheduleLock()
}

async function vaultAction(action: (mayUnlock: () => boolean) => Promise<string>) {
  if (vaultBusy) return
  onActivity()
  vaultBusy = true
  scheduleLock()
  const version = lockVersion
  const mayUnlock = () => version === lockVersion && !lockExpired()
  renderVault()
  try {
    text('vault-message', await action(mayUnlock))
  } catch (error) {
    text('vault-message', issue(error, 'Could not access the vault. Try again.'))
  } finally {
    input('password').value = input('confirm-password').value = input('backup-password').value = ''
    input('passkey-password').value = ''
    show('key-progress', false)
    vaultBusy = false
    scheduleLock()
    renderVault()
  }
}

type Phase = 'prepare' | 'send' | 'confirm' | 'failed'
const phases = ['prepare', 'send', 'confirm']

function operationStatus(message: string, done = false, tx?: Hash, hash?: Hash, phase: Phase = 'failed') {
  show('operation')
  el('operation').dataset.phase = phase
  const reached = phases.indexOf(phase)
  for (const item of el('operation-steps').querySelectorAll<HTMLElement>('li')) {
    const index = phases.indexOf(item.dataset.step ?? '')
    item.toggleAttribute('data-done', index < reached || phase === 'confirm')
    item.toggleAttribute('data-current', index === reached && phase !== 'confirm')
  }
  if (phase === 'prepare') operationWait.start()
  else if (phase !== 'send') operationWait.stop()
  text('operation-message', message)
  show('dismiss', done)
  text('operation-hash', hash ?? '')
  show('operation-hash', Boolean(hash))
  show('operation-proof', Boolean(tx))
  if (tx) link('operation-proof', `${explorer}/tx/${tx}`)
}

function showSubmitted({ label, hash }: Submitted, done = false) {
  operationStatus(`${label} · Submitted, waiting for the network…`, done, undefined, hash, 'send')
}

function showConfirmed(current: View, label: string, tx: Hash, block: bigint) {
  current.confirmedBlock = block
  operationStatus(`${label} · Confirmed.`, true, tx, undefined, 'confirm')
  clearTimeout(current.refreshTimer)
  current.refreshTimer = setTimeout(() => {
    if (view !== current) return
    current.repollHistory = true
    void sync(current)
  }, 1_200)
}

async function reconcileSubmission(current: View) {
  const pending = savedSubmission(current.address)
  if (!pending) return
  const toBlock = current.account?.blockNumber
  const submittedAt = BigInt(pending.fromBlock)
  if (toBlock === undefined || toBlock < submittedAt) return
  const [event] = await client.getContractEvents({
    address: entryPoint07Address, abi: entryPoint07Abi, eventName: 'UserOperationEvent',
    args: { userOpHash: pending.hash, sender: current.address }, strict: true,
    fromBlock: toBlock - submittedAt > 999n ? toBlock - 999n : submittedAt, toBlock,
  }).catch(() => [])
  if (!event || view !== current || busy || savedSubmission(current.address)?.hash !== pending.hash) return
  sessionStorage.removeItem(submissionKey(current.address))
  const { transactionHash, blockNumber } = event
  if (!event.args.success) {
    operationStatus(`${pending.label} · Aevum recorded the attempt, but the action failed.`, true, transactionHash)
    return
  }
  showConfirmed(current, pending.label, transactionHash, blockNumber)
  if (pending.label === 'Set allowance') onboarding.allowanceConfirmed(current.address, transactionHash)
  if (pending.approvalId) {
    stampApproval(current, BigInt(pending.approvalId), transactionHash)
    void onboarding.approved(current.address, BigInt(pending.approvalId), transactionHash)
  }
}

async function operate(current: View, label: string, data: Hex, guardianAction: boolean, approvalId?: bigint) {
  if (busy || view !== current || !current.account || awaitingConfirmedBlock(current)) return
  busy = true
  const address = current.address
  const version = lockVersion
  const ownerHash = current.account.owner[1]
  const expectedEpoch = current.account.owner[2]
  const fromBlock = current.account.blockNumber.toString()
  const publicKey = vault.record?.publicKey
  let reserved = false
  let submitted: Submitted | undefined
  let tx: Hash | undefined
  const checkLock = () => {
    if (lockExpired() && vault.unlocked) scheduleLock()
    if (!vault.unlocked || version !== lockVersion || view !== current) throw new Error('Unlock your vault and try again')
  }
  renderVault()
  operationStatus(`${label} · Preparing…`, false, undefined, undefined, 'prepare')
  try {
    if (await client.getChainId() !== aevum.id) throw new Error('Unexpected network')
    const common = {
      client, data, submitter: { mode: 'bundler' as const, bundler },
      receiptTimeout: 90_000,
      onSubmitted: (hash: Hash) => {
        submitted = { label, hash, fromBlock, approvalId: approvalId?.toString() }
        sessionStorage.setItem(submissionKey(address), JSON.stringify(submitted))
        if (view === current) showSubmitted(submitted)
      },
    }
    const result = guardianAction ? await (async () => {
      const guardian = vault.guardian
      const onChain = await client.readContract({ ...accountContract(address), functionName: 'guardian' })
      if (!guardian || !isAddressEqual(guardian.address, onChain.guardian) || view !== current) {
        throw new Error('This browser does not hold the account’s guardian key')
      }
      return submitCall({ ...common, account: await toGuardianAccount({ client, address, guardian }) })
    })() : await (async () => {
      checkLock()
      if (!publicKey || !maySign(current.account)) throw new Error('This browser cannot sign for this account')
      const account = await toOwnerAccount({
        client, address, publicKey,
        signLms: (hash) => vault.sign(ownerHash, hash, async () => {
          try {
            const blockNumber = await client.getBlockNumber({ cacheTime: 0 })
            const at = { ...accountContract(address), blockNumber }
            const [owner, bitmap] = await Promise.all([
              client.readContract({ ...at, functionName: 'ownerKey' }),
              client.readContract({ ...at, functionName: 'leafBitmap' }),
            ])
            if (owner[1] !== ownerHash || owner[2] !== expectedEpoch) throw new Error('Owner key changed')
            return bitmap
          } catch {
            throw new Error('Could not verify the current vault key and approvals on Aevum. Try again.')
          }
        }, checkLock, () => { reserved = true; renderVault() }),
      })
      return submitOwnerCall({ ...common, account })
    })()
    tx = result.transactionHash
    sessionStorage.removeItem(submissionKey(address))
    if (!result.success) throw new Error('Aevum recorded the attempt, but the action failed.')
    if (view === current) showConfirmed(current, label, tx, result.receipt.blockNumber)
    return tx
  } catch (error) {
    if (view === current) {
      if (submitted && !tx) {
        showSubmitted(submitted, true)
      } else {
        const reason = issue(error, 'Could not complete this action.')
        operationStatus(`${label} · ${reason} Refresh and try again. ${reserved
          ? 'One approval was used. The next attempt will use a new approval.' : ''}`, true, tx)
      }
    }
  } finally {
    busy = false
    if (view) {
      renderVault()
      void sync(view)
    }
  }
}

el('account-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const value = input('account').value.trim()
  if (!isAddress(value, { strict: false })) {
    text('account-message', 'Enter a valid account address.')
    return
  }
  const query = new URLSearchParams({ account: getAddress(value) })
  history.replaceState(null, '', `?${query}`)
  onboarding.leave()
  openAccount(value)
})
el('vault-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const password = input('password').value
  void vaultAction(async (mayUnlock) => {
    if (vault.record) {
      text('vault-message', 'Unlocking vault…')
      await vault.unlock(password, mayUnlock)
      return vault.unlocked ? 'Vault unlocked.' : 'Vault locked.'
    }
    if (password !== input('confirm-password').value) throw new Error('The passwords do not match')
    show('key-progress')
    const progress = el<HTMLProgressElement>('key-progress')
    progress.value = 0
    text('vault-message', 'Creating vault key…')
    const elapsed = await vault.create(password, (done) => { progress.value = done }, mayUnlock)
    text('key-time', `${Math.round(elapsed).toLocaleString()} ms in this browser`)
    return 'Vault key created. Download an encrypted backup from Key settings.'
  })
})
el('passkey-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const password = input('passkey-password').value
  void vaultAction(async (mayUnlock) => {
    text('vault-message', 'Setting up passkey unlock…')
    await vault.enablePasskey(password, mayUnlock)
    el<HTMLDetailsElement>('passkey-setup').open = false
    return 'Passkey unlock enabled. Your vault password still works.'
  })
})
el('passkey-unlock').onclick = () => {
  void vaultAction(async (mayUnlock) => {
    text('vault-message', 'Waiting for your passkey…')
    await vault.unlockPasskey(mayUnlock)
    return vault.unlocked ? 'Vault unlocked with passkey.' : 'Vault locked.'
  })
}
el('restore-form').addEventListener('submit', (event) => {
  event.preventDefault()
  const file = input('backup-file').files?.[0]
  const password = input('backup-password').value
  void vaultAction(async (mayUnlock) => {
    if (file && file.size > 100_000) throw new Error('Invalid backup size')
    const json = file ? await file.text() : el<HTMLTextAreaElement>('backup-text').value.trim()
    await vault.restore(json, password, mayUnlock)
    el<HTMLFormElement>('restore-form').reset()
    el<HTMLDetailsElement>('restore').open = false
    return 'Encrypted backup restored.'
  })
})
el('backup').onclick = async () => {
  try {
    const backup = await vault.backup()
    const href = URL.createObjectURL(new Blob([backup], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = href
    anchor.download = 'quantum-brake-vault.json'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(href), 1_000)
  } catch (error) {
    text('vault-message', issue(error, 'Could not download the backup'))
  }
}
el('start-over').onclick = async () => {
  if (busy || vaultBusy || !confirm('Start over and erase this browser’s vault and account data? You will lose the vault key unless you have an encrypted backup. The guardian key will also be lost.')) return
  await vaultAction(async () => {
    await vault.reset()
    Onboarding.reset()
    if (view) sessionStorage.removeItem(submissionKey(view.address))
    localStorage.removeItem('qb-account')
    location.replace(location.pathname)
    return 'Local account data cleared.'
  })
}
el('lock').onclick = () => { lockVault(); text('vault-message', 'Vault locked.') }
el('dismiss').onclick = () => {
  operationWait.stop()
  show('operation', false)
}
el('freeze').onclick = () => {
  if (view) void operate(view, 'Freeze spending', encodeFunctionData({
    abi: brakeAccountAbi, functionName: 'freeze', args: [86_400],
  }), true)
}
el('unfreeze').onclick = () => {
  if (view) void operate(view, 'Unfreeze spending', encodeFunctionData({ abi: brakeAccountAbi, functionName: 'unfreeze' }), false)
}
el('older').onclick = () => { if (view) void loadOlder(view) }
for (const event of ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'scroll']) {
  window.addEventListener(event, onActivity, { passive: true })
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now()
  else {
    scheduleLock()
    hiddenAt = undefined
  }
  scheduleLock()
})
setInterval(() => {
  if (view && !document.hidden) {
    void vault.refresh().catch(() => {})
    void sync(view)
  }
}, 8_000)

void vault.refresh().catch(() => {
  vaultError = 'Your browser could not open vault storage. Account activity is still available.'
}).finally(() => {
  renderVault()
  const explicit = params.get('account')
  const saved = localStorage.getItem('qb-account')
  if (explicit) {
    openAccount(explicit, focusId, params.get('demo') !== '1')
  } else if (saved) {
    const resumed = Onboarding.resume(saved)
    if (resumed) void onboarding.start(resumed)
    openAccount(saved, focusId)
  } else {
    text('account-message', '')
    void onboarding.start()
  }
})
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/app/service-worker.js', { scope: '/app/' }).catch(() => {})
}
