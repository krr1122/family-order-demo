'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

function harness(page, { cloud = true, agreed = true, signed = false, handlers = {} } = {}) {
  const events = []
  if(page==='home'){
    const slot={value:'',revision:0},member={breakfast:slot,dinner:slot,note:{...slot,reply:''}}
    const pair={date:new Date(Date.now()+28800000).toISOString().slice(0,10),me:member,peer:member}
    handlers.together=()=>pair
    handlers.kitchenDay=()=>({pair,planned:[],reminders:[],fridgeCount:0,today:{
      date:pair.date,missingIngredients:[],unknownDishes:[],meals:['breakfast','dinner'].map(mealType=>({mealType,confirmedDishes:[],draftOrders:[]}))
    }})
  }
  const storage = new Map([['coupleSignedInV2', signed]])
  let account = null
  let def
  let activeInterval
  const app = {
    globalData: { cloudConfigured: cloud, privacyAgreed: agreed },
    getAccount: () => account,
    agreePrivacy() { this.globalData.privacyAgreed = true },
    rejectPrivacy() {},
    async coupleAction(action, payload) {
      events.push([action, payload])
      if (!handlers[action]) throw new Error('Unexpected action ' + action)
      const response = await handlers[action](payload)
      if (response.account) account = response.account
      return response
    }
  }
  const nx = Object.fromEntries(['navigateTo', 'redirectTo', 'switchTab', 'showToast', 'setClipboardData', 'stopPullDownRefresh'].map((method) => [method, (value) => { events.push([method, value]) }]))
  const wx = Object.assign(nx, {
    getStorageSync: (key) => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    showModal: (modal) => { events.push(['showModal', modal]); modal.success({ confirm: true }) }
  })
  const file = path.join(__dirname, '..', 'miniprogram', 'pages', page, page + '.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    getApp: () => app, wx, Page: (value) => { def = value },
    require:require('node:module').createRequire(file),
    setTimeout: (fn) => { activeInterval = fn; return 1 },
    clearTimeout: () => { activeInterval = null },
    setInterval: (fn) => { activeInterval = fn; return 1 },
    clearInterval: () => { activeInterval = null }
  }, { filename: file })
  def.setData = (data) => { Object.assign(def.data, data) }
  return { def, events, storage, tick: () => activeInterval && activeInterval() }
}

const unpaired = { openId: 'wechat-identity', paired: false }
const paired = { openId: 'wechat-identity', paired: true, memberId: 'slot1', partnerMemberId: 'slot2', displayName: '一布', partnerDisplayName: '二布', pairId: 'one-pair' }
const choose = (role) => ({ currentTarget: { dataset: { role } } })
const type = (value) => ({ detail: { value } })

test('home preserves both paths for local demo only', () => {
  const { def, events } = harness('home', { cloud: false })
  def.onShow()
  def.openRole(choose('order'))
  def.openRole(choose('cook'))
  assert.deepEqual(events.map(([action, target]) => action + ':' + target.url), [
    'switchTab:/pages/index/index', 'navigateTo:/pages/cooking/cooking'
  ])
  assert.equal(def.data.statusText, '本机体验')
})

test('cloud home gates role entry behind login and privacy agreement', () => {
  const { def, events } = harness('home', { agreed: false })
  def.onShow()
  def.openRole(choose('order'))
  assert.deepEqual(events.map(([action]) => action), ['showModal', 'navigateTo'])
  assert.equal(events[1][1].url, '/pages/couple/couple')
})

test('both shared workflow paths and the separate moments page stay available after pairing', async () => {
  const { def, events } = harness('home', { signed: true, handlers: {
    status: async () => ({ account: paired }),
    dailyCook: async ({ date }) => ({ date, assignment: null })
  } })
  def.onShow()
  await new Promise((resolve) => setImmediate(resolve))
  def.openRole(choose('cook'))
  def.openRole(choose('order'))
  def.openMoments()
  assert.deepEqual(events.map(([action]) => action), ['status', 'kitchenDay', 'dailyCook', 'navigateTo', 'switchTab', 'navigateTo'])
  assert.equal(events[5][1].url, '/pages/moments/moments')
  def.onUnload()
})

test('a paired member can change the daily cook between both real display names', async () => {
  let assignment = null
  const { def, events, tick } = harness('home', { signed: true, handlers: {
    status: async () => ({ account: paired }),
    dailyCook: async ({ date, op, memberId }) => {
      assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
      if (op === 'set') {
        assignment = { memberId, displayName: memberId === 'slot1' ? '一布' : '二布' }
      }
      return { date, assignment }
    }
  } })
  def.onShow()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(def.data.cookKnown, true)
  assert.equal(def.data.assignment, null)
  await def.selectCook({ currentTarget: { dataset: { member: 'slot2' } } })
  assert.equal(def.data.assignment.displayName, '二布')
  await def.selectCook({ currentTarget: { dataset: { member: 'slot1' } } })
  assert.equal(def.data.assignment.displayName, '一布')
  assignment = { memberId: 'slot2', displayName: '二布' }
  await tick()
  assert.equal(def.data.assignment.displayName, '二布')
  const count = events.length
  def.onHide()
  await tick()
  assert.equal(events.length, count)
})

test('couple page asks for explicit login, accepts a code and renders partner activity', async () => {
  const { def, events, storage } = harness('couple', { handlers: {
    status: async () => ({ account: unpaired }),
    join: async ({ code }) => { assert.equal(code, 'ABCDEF123456'); return { account: paired } },
    activity: async () => ({ items: [{ _id: 'event', actorName: '二布', entity: 'dishes', operation: 'add', createdAt: '2026-12-03T10:30:00.000Z' }] })
  } })
  def.onShow()
  assert.equal(events.length, 0)
  await def.login()
  assert.equal(storage.get('coupleSignedInV2'), true)
  def.inputCode(type(' ABCDEF123456 '))
  await def.joinInvite()
  assert.equal(def.data.inviteCode, '')
  assert.equal(def.data.code, '')
  assert.equal(def.data.account.displayName, '一布')
  assert.equal(def.data.account.partnerDisplayName, '二布')
  assert.equal(def.data.items[0].actor, '二布')
  assert.equal(def.data.items[0].summary, '添加了菜品')
  assert.equal(def.data.activityLoaded, true)
  def.onUnload()
})

test('invite can be copied only before expiry', async () => {
  let expiresAt = Date.now() + 60000
  const { def, events } = harness('couple', { handlers: {
    status: async () => ({ account: unpaired }),
    invite: async (payload) => { assert.equal(payload, undefined); return { account: unpaired, code: 'ABCD2345EFGH', expiresAt } }
  } })
  def.onShow()
  await def.login()
  await def.createInvite()
  def.copyInvite()
  assert.equal(events.filter(([action]) => action === 'setClipboardData').length, 1)
  expiresAt = Date.now() - 1
  await def.createInvite()
  def.copyInvite()
  assert.equal(events.filter(([action]) => action === 'setClipboardData').length, 1)
  assert.equal(def.data.inviteValid, false)
})

test('a failed login is reported without marking the user signed in', async () => {
  const { def, storage } = harness('couple', { handlers: { status: async () => { throw new Error('暂时无法连接') } } })
  def.onShow()
  await def.login()
  assert.equal(def.data.error, '暂时无法连接')
  assert.equal(def.data.account, null)
  assert.equal(storage.get('coupleSignedInV2'), false)
})

test('profile updates the shared name and formats the daily activity with both names', async () => {
  const { def } = harness('couple', { handlers: {
    status: async () => ({ account: paired }),
    profile: async ({ displayName }) => {
      assert.equal(displayName, '布大厨')
      return { account: { ...paired, displayName } }
    },
    activity: async () => ({ items: [{ _id: 'cook-event', entity: 'dailyCook', operation: 'change',
      actorName: '二布', summary: '2026-12-03 · 布大厨' }] })
  } })
  def.onShow()
  await def.login()
  def.editDisplayName()
  def.inputDisplayName(type(' 布大厨 '))
  await def.saveDisplayName()
  assert.equal(def.data.account.displayName, '布大厨')
  assert.equal(def.data.editingName, false)
  assert.equal(def.data.items[0].actor, '二布')
  assert.equal(def.data.items[0].summary, '更改了做饭安排：2026-12-03 · 布大厨')
  def.onUnload()
})
