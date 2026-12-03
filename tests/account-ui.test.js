'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

const KEY = 'coupleSignedInV2'
const account = {
  openId: 'private-wechat-open-id',
  displayName: '一布',
  paired: true,
  partnerDisplayName: '二布',
  pairId: 'private-pair-id'
}
const cap = { enabled: true, bound: false, masked: '' }
const off = { enabled: false, bound: false, masked: '' }

function harness({ cloud = true, signed = false, agreed = true, confirm = false, handlers = {} } = {}) {
  const file = path.join(__dirname, '..', 'miniprogram', 'pages', 'account', 'account.js')
  const events = []
  const storage = new Map([[KEY, signed]])
  let modalResult
  let page
  const app = {
    globalData: { cloudConfigured: cloud, privacyAgreed: agreed },
    getAccount: () => signed ? account : null,
    agreePrivacy() { this.globalData.privacyAgreed = true },
    clearSession() { events.push(['clearSession']); storage.delete(KEY) },
    async coupleAction(action, payload) {
      events.push([action, payload])
      if (!handlers[action]) throw new Error('Unexpected action: ' + action)
      return handlers[action](payload)
    }
  }
  const eventsOnly = (name) => (param) => { events.push([name, param]) }
  const wx = {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    navigateTo: eventsOnly('navigateTo'),
    reLaunch: eventsOnly('reLaunch'),
    showToast: eventsOnly('showToast'),
    stopPullDownRefresh: eventsOnly('stopPullDownRefresh'),
    showModal(options) {
      events.push(['showModal', options.title])
      modalResult = options.success({ confirm })
    }
  }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    getApp: () => app, wx, Page: (value) => { page = value }
  })
  page.setData = (data) => { Object.assign(page.data, data) }
  page.getTabBar = () => ({ setData: eventsOnly('tabBar') })
  return { page, events, storage, modal: () => modalResult }
}

test('no cloud or no saved sign-in means no implicit auth or account lookup', async () => {
  for (const config of [{ cloud: false, signed: true }, { cloud: true, signed: false }]) {
    const { page, events } = harness(config)
    await page.onShow()
    assert.equal(page.data.signedIn, false)
    assert.deepEqual(events.map(([name]) => name), ['tabBar'])
  }
})

test('declining first-login privacy notice keeps the user signed out', async () => {
  const { page, events, storage } = harness({ agreed: false })
  await page.onShow()
  await page.login()
  assert.deepEqual(events.map(([name]) => name), ['tabBar', 'showModal'])
  assert.equal(storage.get(KEY), false)
})

test('explicit login uses WeChat status and supports disabled phone capability independently', async () => {
  const { page, events, storage, modal } = harness({ agreed: false, confirm: true, handlers: {
    status: () => ({ account }),
    accountInfo: () => ({ account, phone: off })
  } })
  await page.onShow()
  await page.login()
  await modal()
  assert.equal(storage.get(KEY), true)
  assert.equal(page.data.account.displayName, '一布')
  assert.equal(page.data.phone.enabled, false)
  assert.deepEqual(events.map(([name]) => name), ['tabBar', 'showModal', 'status', 'accountInfo'])
  assert.equal(page.data.account.openId, undefined)
  await page.authorizePhone({ detail: { code: 'not-used-when-disabled' } })
  assert.equal(events.some(([action]) => action === 'bindPhone'), false)
})

test('phone authorization submits only the provider event code and shows masked output', async () => {
  const { page, events } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account, phone: cap }),
    bindPhone(payload) {
      assert.deepEqual(JSON.parse(JSON.stringify(payload)), { code: 'wx-one-time-code' })
      return { account, phone: { enabled: true, bound: true, masked: '138****1234', raw: '13812341234' } }
    }
  } })
  await page.onShow()
  await page.authorizePhone({ detail: { encryptedData: 'old-data', phone: '13812341234' } })
  assert.equal(events.some(([action]) => action === 'bindPhone'), false)
  assert.match(page.data.error, /未完成/)
  await page.authorizePhone({ detail: { code: 'wx-one-time-code', phone: '13812341234' } })
  assert.equal(page.data.phone.masked, '138****1234')
  assert.equal(page.data.phone.raw, undefined)
})

test('rejects an unmasked phone value even if returned under masked field', async () => {
  const { page } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account, phone: { enabled: true, bound: true, masked: '13812341234' } })
  } })
  await page.onShow()
  assert.equal(page.data.phone.bound, true)
  assert.equal(page.data.phone.masked, '')
})

test('phone errors never show provider debug payload or full number', async () => {
  const { page } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account, phone: cap }),
    bindPhone() { throw new Error('unexpected response for 13812341234') }
  } })
  await page.onShow()
  await page.authorizePhone({ detail: { code: 'wx-one-time-code' } })
  assert.match(page.data.error, /暂时无法更改/)
  assert.doesNotMatch(page.data.error, /13812341234/)
})

test('name change trims the draft and does not reset masked phone', async () => {
  const { page } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account, phone: { enabled: true, bound: true, masked: '138****1234' } }),
    profile: ({ displayName }) => ({ account: { ...account, displayName } })
  } })
  await page.onShow()
  page.editName()
  page.inputName({ detail: { value: ' 一布大厨 ' } })
  await page.saveName()
  assert.equal(page.data.account.displayName, '一布大厨')
  assert.equal(page.data.phone.masked, '138****1234')
  assert.equal(page.data.editing, false)
})

test('confirmed unbind is available even when new phone binds are disabled', async () => {
  const { page, modal } = harness({ signed: true, confirm: true, handlers: {
    accountInfo: () => ({ account, phone: { enabled: false, bound: true, masked: '138****1234' } }),
    unbindPhone: () => ({ account, phone: off })
  } })
  await page.onShow()
  page.confirmUnbind()
  await modal()
  assert.equal(page.data.phone.bound, false)
  assert.equal(page.data.account.paired, true)
})

test('confirmed logout only clears local session, never calls unbind', async () => {
  const { page, events, storage, modal } = harness({ signed: true, confirm: true, handlers: {
    accountInfo: () => ({ account, phone: cap })
  } })
  await page.onShow()
  page.confirmLogout()
  await modal()
  assert.equal(storage.has(KEY), false)
  assert.equal(page.data.signedIn, false)
  assert.deepEqual(events.map(([name]) => name), ['tabBar', 'accountInfo', 'showModal', 'clearSession', 'reLaunch'])
})

test('markup uses the official authorization button and never a hand-entered phone form', () => {
  const mark = fs.readFileSync(path.join(__dirname, '..', 'miniprogram', 'pages', 'account', 'account.wxml'), 'utf8')
  assert.match(mark, /open-type="getPhoneNumber" bindgetphonenumber="authorizePhone"/)
  assert.equal((mark.match(/<input /g) || []).length, 1)
  assert.match(mark, /bindinput="inputName"/)
})

test('paired account view keeps only the partner name and local-calendar binding date, not private fields', async () => {
  const { page } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account: { ...account, pairedAt: new Date(2026, 11, 5, 12).toISOString(),
      partnerPhone: '15812345678', partnerOpenId: 'private-id', partnerAvatarUrl: 'private-avatar' }, phone: cap }),
    profile: ({ displayName }) => ({ account: { ...account, displayName } })
  } })
  await page.onShow()
  const v = JSON.parse(JSON.stringify(page.data.account))
  assert.deepEqual(v, { displayName: '一布', paired: true, partnerDisplayName: '二布', partnerInitial: '二', pairedDate: '2026年12月5日' })
  page.editName()
  page.inputName({ detail: { value: '一布大厨' } })
  await page.saveName()
  assert.equal(page.data.account.pairedDate, '2026年12月5日')
})

test('unpaired account view does not retain partner name or binding date', async () => {
  const { page } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account: { ...account, paired: false, pairedAt: '2026-12-03T09:10:00Z' }, phone: cap })
  } })
  await page.onShow()
  assert.equal(page.data.account.paired, false)
  assert.equal(page.data.account.pairedDate, '')
  assert.equal(page.data.account.partnerDisplayName, '')
  assert.equal(page.data.account.partnerInitial, '')
})

test('preset picker only accepts local avatars, displays partner avatar, and saves the current member choice', async () => {
  const cap = { enabled: false, bound: false }
  const { page, events } = harness({ signed: true, handlers: {
    accountInfo: () => ({ account: { ...account, avatarChoice: 'bubu', partnerAvatarChoice: 'yier' }, phone: cap }),
    avatar: ({ avatarChoice }) => ({ account: { ...account, avatarChoice, partnerAvatarChoice: 'yier' } })
  } })
  await page.onShow()
  assert.equal(page.data.account.partnerPortrait, '/images/avatars/yier.jpg')
  await page.chooseAvatar({ currentTarget: { dataset: { avatar: 'https://invalid.example' } } })
  await page.chooseAvatar({ currentTarget: { dataset: { avatar: 'yier' } } })
  assert.equal(page.data.account.avatarChoice, 'yier')
  assert.equal(events.filter(([name]) => name === 'avatar').length, 1)
})
