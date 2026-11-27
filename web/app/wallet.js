const rpcUrl = 'https://rpc-test.qday.info'
const tUsd8Address = '0x456569838f1d43009A91ebA4263147Afd7233483'
const explorer = 'https://explorer-test.qday.info'
const form = document.querySelector('#account-form')
const input = document.querySelector('#account')
const message = document.querySelector('#wallet-status')
const data = document.querySelector('#wallet-data')
let activeRequest

async function rpc(method, params, signal) {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal,
  })
  if (!response.ok) throw new Error('Aevum RPC unavailable')
  const payload = await response.json()
  if (payload.error || payload.result == null) throw new Error('Aevum RPC call failed')
  return payload.result
}

function decodeWords(result, count) {
  const words = result.slice(2).match(/.{64}/g)
  if (!/^0x[0-9a-f]+$/i.test(result) || result.length !== 2 + 64 * count || words?.length !== count) {
    throw new Error('Unexpected account response')
  }
  return words.map((word) => BigInt('0x' + word))
}

function usd(amount) {
  const integer = amount / 1_000_000n
  const decimals = (amount % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')
  return integer.toLocaleString() + '.' + decimals
}

function set(id, value) {
  document.getElementById(id).textContent = value
}

async function loadWallet(address) {
  activeRequest?.abort()
  const request = new AbortController()
  activeRequest = request
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)])
  data.hidden = true
  message.textContent = 'Reading QDay Aevum…'
  try {
    const block = await rpc('eth_getBlockByNumber', ['latest', false], signal)
    const call = (to, signature, count) =>
      rpc('eth_call', [{ to, data: signature }, block.number], signal)
        .then((result) => decodeWords(result, count))
    const [[accountToken], [sessionKey, expires, perPayment, daily], [spent], [, , frozenUntil], [pending], [balance]] =
      await Promise.all([
        call(address, '0x82bfefc8', 1), // TOKEN()
        call(address, '0xde242ff4', 5), // allowance()
        call(address, '0xf059cf2b', 1), // spentToday()
        call(address, '0x452a9320', 3), // guardian()
        call(address, '0x0de6677b', 1), // openPendingCount()
        call(tUsd8Address, '0x70a08231' + address.slice(2).padStart(64, '0'), 1), // balanceOf(address)
      ])
    if (activeRequest !== request) return
    if (accountToken !== BigInt(tUsd8Address)) throw new Error('Unexpected payment token')
    const now = BigInt(block.timestamp)
    set('balance', usd(balance))
    set('spent', usd(spent) + ' tUSD8')
    set('daily', usd(daily) + ' tUSD8')
    set('per-payment', usd(perPayment) + ' tUSD8')
    set('pending', pending.toString())
    set('agent-status', frozenUntil > now ? 'Frozen' : !sessionKey ? 'No allowance' : expires <= now ? 'Expired' : 'Active')
    set('expires', expires ? new Date(Number(expires) * 1000).toLocaleString() : 'No expiry set')
    document.querySelector('#account-proof').href = explorer + '/address/' + address
    message.textContent = 'Aevum testnet · Block ' + BigInt(block.number).toLocaleString()
    data.hidden = false
  } catch {
    if (activeRequest !== request) return
    message.textContent = navigator.onLine
      ? 'Could not load this wallet. Check the address or try again.'
      : 'You’re offline. Reconnect and select Load wallet for current balances.'
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault()
  loadWallet(input.value.trim())
})

loadWallet(input.value)
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/app/service-worker.js', { scope: '/app/' })
    .catch((error) => console.warn('Wallet offline shell unavailable:', error))
}
