const test = require('node:test')
const assert = require('node:assert/strict')
const { createService, COLLECTIONS } = require('../cloudfunctions/coupleHub/service')
const { simulatedDb } = require('./simulated-db.cjs')

const testKey = '15'.repeat(32)
const TEST_APP = 'wxexample'
const wxResult = {
  errCode: 0,
  phoneInfo: { phoneNumber: '13800138000', purePhoneNumber: '13800138000', countryCode: '86', watermark: { appid: TEST_APP } }
}
function setup(env, provider = async () => wxResult) {
  const db = simulatedDb()
  let time = Date.parse('2026-12-03T02:03:00Z')
  const logs = []
  const requests = []
  const serve = createService(db, {
    now: () => time,
    phoneEnv: env,
    requestPhone: async (code) => { requests.push(code); return provider(code) },
    log: { error: (...v) => logs.push(v) }
  })
  const call = (id, action, body) => serve({ action, ...body }, id, { appId: TEST_APP })
  return { call, db, requests, logs, pass: (ms) => { time += ms } }
}
const config = { BUBU_PHONE_BINDING: '1', BUBU_PHONE_HMAC_KEY: testKey }

test('default off, requires valid secret plus flag, does not call the provider on denial', async () => {
  for (const env of [{}, { BUBU_PHONE_BINDING: '1', BUBU_PHONE_HMAC_KEY: 'weak' }, { BUBU_PHONE_HMAC_KEY: testKey }]) {
    const { call, requests } = setup(env)
    assert.deepEqual((await call('mine', 'accountInfo')).phone, { enabled: false, bound: false, masked: '' })
    assert.equal((await call('mine', 'bindPhone', { code: 'valid-mock-code' })).code, 'PHONE_DISABLED')
    assert.equal(requests.length, 0)
  }
})

test('verified binding is owner private; DB stores only contextual HMAC, mask, and operational metadata', async () => {
  const { call, requests, db, logs } = setup(config)
  const invite = await call('one', 'invite')
  await call('two', 'join', { code: invite.code })
  assert.equal((await call(undefined, 'bindPhone', { code: 'valid-mock-code', openId: 'one' })).code, 'NOT_LOGGED_IN')
  assert.equal((await call('one', 'bindPhone', { code: 'not valid' })).code, 'BAD_PHONE_CODE')
  const bound = await call('one', 'bindPhone', { code: 'valid-mock-code', openId: 'two', phone: 'spoof value' })
  assert.ok(bound.ok)
  assert.deepEqual(bound.phone, { enabled: true, bound: true, masked: '+86 •••• 8000' })
  assert.deepEqual(requests, ['valid-mock-code'])
  assert.equal((await call('one', 'accountInfo')).phone.bound, true)
  assert.equal((await call('two', 'accountInfo')).phone.bound, false)
  assert.equal((await call('two', 'accountInfo')).account.partnerDisplayName, '成员一')
  assert.equal((await call('one', 'status')).phone, undefined)
  assert.equal((await call('one', 'profile', { displayName: '厨房成员' })).phone, undefined)
  assert.equal((await call('two', 'activity')).items.some((x) => x.entity === 'phone'), false)
  assert.equal((await call('two', 'data', { collection: 'phones', op: 'get' })).code, 'BAD_INPUT')
  assert.equal((await call('two', 'bindPhone', { code: 'valid-second-code' })).ok, true)
  const rows = [...db.dump().entries()].filter(([path]) => path.startsWith(COLLECTIONS.phones + '/')).map(([, v]) => v)
  assert.equal(rows.length, 2)
  assert.notEqual(rows[0].fingerprint, rows[1].fingerprint)
  rows.forEach((v) => assert.match(v.fingerprint, /^[0-9a-f]{64}$/))
  const stored = JSON.stringify([...db.dump().values(), ...logs])
  assert.equal(stored.includes('13800138000'), false)
  assert.equal(stored.includes('valid-mock-code'), false)
  assert.equal(stored.includes(testKey), false)
})

test('provider failure or a foreign watermark does not create any binding or spill provider error text', async () => {
  const responses = [
    () => { throw Object.assign(new Error('request with raw-marker leaked'), { errCode: 48001 }) },
    () => ({ errCode: 0, phoneInfo: { ...wxResult.phoneInfo, watermark: { appid: 'foreigner' } } }),
    () => ({ errCode: 40029 }),
    () => ({ errCode: 0, phoneInfo: { purePhoneNumber: '123-45', countryCode: '86' } })
  ]
  for (const provider of responses) {
    const { call, logs, db } = setup(config, provider)
    assert.equal((await call('one', 'bindPhone', { code: 'invalid-mock-code' })).code, 'PHONE_AUTH_FAILED')
    assert.equal((await call('one', 'accountInfo')).phone.bound, false)
    assert.equal(logs.length, 0)
    assert.equal(JSON.stringify([...db.dump().values()]).includes('invalid-mock-code'), false)
  }
})

test('per-owner cooldown does not reset on unbind, in-flight verification cannot restore a cleared binding', async () => {
  let resolveProvider, start
  const started = new Promise((resolve) => { start = resolve })
  const working = new Promise((resolve) => { resolveProvider = resolve })
  const { call, requests, pass, db } = setup(config, async () => {
    start()
    return working
  })
  const pending = call('one', 'bindPhone', { code: 'one-test-code' })
  await started
  assert.equal((await call('one', 'bindPhone', { code: 'another-code' })).code, 'PHONE_RETRY_LATER')
  assert.equal((await call('one', 'unbindPhone')).phone.bound, false)
  assert.equal((await call('one', 'bindPhone', { code: 'another-code' })).code, 'PHONE_RETRY_LATER')
  resolveProvider(wxResult)
  assert.equal((await pending).code, 'PHONE_REQUEST_CANCELLED')
  assert.deepEqual(requests, ['one-test-code'])
  pass(15_001)
  assert.equal((await call('one', 'bindPhone', { code: 'renewed-test-code' })).phone.bound, true)
  assert.equal((await call('one', 'unbindPhone')).phone.masked, '')
  assert.equal((await call('one', 'accountInfo')).phone.bound, false)
  const data = JSON.stringify([...db.dump().values()])
  assert.equal(data.includes('fingerprint'), false)
  assert.equal(data.includes('masked'), false)
  assert.equal(data.includes('nonce'), false)
})

test('partner card returns the verified shared name and pair date but never the partner phone', async () => {
  const { call, pass } = setup(config)
  await call('alice', 'profile', { displayName: '布布' })
  await call('bob', 'profile', { displayName: '一二' })
  const { code } = await call('alice', 'invite')
  pass(60_000)
  assert.equal((await call('bob', 'join', { code })).ok, true)
  await call('bob', 'bindPhone', { code: 'bob-demo-auth-code' })
  const alice = await call('alice', 'accountInfo')
  assert.equal(alice.account.partnerDisplayName, '一二')
  assert.equal(alice.account.pairedAt, '2026-12-03T02:04:00.000Z')
  assert.equal(alice.phone.bound, false)
  assert.equal(Object.keys(alice.account).some(key => /^partner.*(?:phone|id)$/i.test(key) && key !== 'partnerMemberId'), false)
  assert.doesNotMatch(JSON.stringify(alice), /13800138000|8000|bob-demo-auth-code/)
  const outsider = await call('outside', 'accountInfo', { pairId: alice.account.pairId })
  assert.equal(outsider.account.pairedAt, undefined)
  assert.ok(!outsider.account.partnerDisplayName)
  assert.equal((await call('bob', 'accountInfo')).account.pairedAt, alice.account.pairedAt)
})

test('preset avatar choices travel with each account through invite, join and later changes', async () => {
  const { call } = setup({})
  assert.equal((await call('a', 'avatar', { avatarChoice: 'https://foreign.example/other.png' })).code, 'BAD_AVATAR')
  assert.equal((await call('a', 'avatar', { avatarChoice: 'yier' })).account.avatarChoice, 'yier')
  assert.equal((await call('b', 'avatar', { avatarChoice: 'bubu' })).account.avatarChoice, 'bubu')
  const invitation = await call('a', 'invite')
  const joined = await call('b', 'join', { code: invitation.code })
  assert.equal(joined.account.avatarChoice, 'bubu')
  assert.equal(joined.account.partnerAvatarChoice, 'yier')
  assert.equal((await call('a', 'accountInfo')).account.partnerAvatarChoice, 'bubu')
  await call('b', 'avatar', { avatarChoice: 'yier', openId: 'a' })
  assert.equal((await call('a', 'accountInfo')).account.partnerAvatarChoice, 'yier')
  assert.equal((await call('stranger', 'accountInfo')).account.partnerAvatarChoice, undefined)
  assert.equal((await call('a', 'status')).account.avatarChoice, 'yier')
})
