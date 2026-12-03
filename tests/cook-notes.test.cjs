'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const vm = require('vm')
const path = require('path')
const { createService } = require('../cloudfunctions/coupleHub/service')
const { simulatedDb } = require('./simulated-db.cjs')
const id = 'tomato'
const dish = { _id: id, name: '番茄炒蛋' }

function setup() {
  let clock = Date.now()
  const serve = createService(simulatedDb(), { now: () => clock++, log: { error: () => {} } })
  function call(openId, action, fields) { return serve({ action, ...fields }, openId) }
  async function pair(first, second, a, b) {
    await call(first, 'profile', { displayName: a })
    await call(second, 'profile', { displayName: b })
    const invite = await call(first, 'invite')
    assert.equal((await call(second, 'join', { code: invite.code })).ok, true)
    assert.equal((await call(first, 'seedDishes', { dishes: [dish] })).ok, true)
  }
  return { call, pair }
}

test('both members see current recipe notes and can only edit or delete their own', async () => {
  const { call, pair } = setup()
  await pair('a', 'b', '一一', '布布')
  const write = (account, text) => call(account, 'cookNotes', { op: 'save', dishId: id, text })
  const list = account => call(account, 'cookNotes', { op: 'list', dishIds: [id, id] })
  assert.equal((await write('a', '先放番茄')).ok, true)
  assert.equal((await write('b', '鸡蛋单独炒')).ok, true)
  await write('a', '盐后放')
  const read = (await list('b')).notes
  assert.equal(read.length, 2)
  assert.deepEqual(read.map(row => [row.displayName, row.mine, row.text]), [
    ['一一', false, '盐后放'], ['布布', true, '鸡蛋单独炒']
  ])
  const remaining = await call('b', 'cookNotes', { op: 'remove', dishId: id, memberId: 'cook' })
  assert.deepEqual(remaining.notes.map(row => row.text), ['盐后放'])
  const activity = await call('a', 'activity')
  assert.ok(activity.items.some(row => row.entity === 'cookNotes' && row.summary === dish.name))
  assert.equal(JSON.stringify(activity).includes('盐后放'), false)
})

test('note content never leaks across couples or when unpaired and retired dishes are unavailable', async () => {
  const { call, pair } = setup()
  await pair('a', 'b', '一一', '布布')
  await pair('c', 'd', '红红', '火火')
  await call('a', 'cookNotes', { op: 'save', dishId: id, text: '两人暗号' })
  assert.deepEqual((await call('c', 'cookNotes', { op: 'list', dishIds: [id] })).notes, [])
  assert.equal((await call('x', 'cookNotes', { op: 'list', dishIds: [id] })).code, 'NOT_PAIRED')
  assert.equal((await call('a', 'cookNotes', { op: 'save', dishId: 'missing', text: 'note' })).code, 'DISH_NOT_FOUND')
  assert.equal((await call('a', 'cookNotes', { op: 'save', dishId: id, text: '1'.repeat(401) })).code, 'BAD_INPUT')
})

test('assistant notes editor opens, selects and writes via private feed and retains draft on failure', async () => {
  const account = { paired: true, memberId: 'cook', pairId: 'p' }
  const calls = []
  const app = {
    getAccount: () => account, globalData: { db: {} },
    fetchAllCloudDishes: async () => [dish, { _id:'dead', name:'旧菜', isActive:false }],
    coupleAction: async (action, payload) => {
      calls.push(JSON.parse(JSON.stringify([action, payload])))
      if (payload.op === 'save') throw Error('请重试')
      return { notes: [{ dishId:id, memberId:'order', displayName:'布布', mine:false, text:'先炒鸡蛋' }] }
    }
  }
  const module = { exports: {} }
  const file = path.join(__dirname, '../miniprogram/pages/assistant/cook-notes.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, getApp:()=>app }, { filename:file })
  const page = { data: module.exports.data, ...module.exports.methods, setData(data) { Object.assign(this.data, data) } }
  await page.openCookNotes()
  assert.equal(page.data.cookNotesDishes.length, 1)
  await page.selectCookNoteDish({ detail:{ value:'0' } })
  assert.equal(page.data.cookNotesRows[0].text, '先炒鸡蛋')
  page.typeCookNote({ detail:{ value:'后放盐' } })
  await page.saveCookNote()
  assert.deepEqual(calls[1], ['cookNotes', { op:'save', dishId:id, text:'后放盐' }])
  assert.equal(page.data.cookNotesDraft, '后放盐')
  assert.equal(page.data.cookNotesError, '请重试')
  page.closeCookNotes()
  assert.equal(page.data.cookNotesOpen, false)
})

test('next order view reads only visible dish notes and ignores an out-of-date refresh', async () => {
  let page
  const requests = []
  const app = {
    globalData:{ cloudReady:true }, getAccount:()=>({ paired:true, pairId:'p', memberId:'cook' }),
    coupleAction: (action, payload) => new Promise(resolve => requests.push({ action, payload, resolve }))
  }
  const file = path.join(__dirname, '../miniprogram/pages/order/order.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { Page:p=>{page=p}, getApp:()=>app }, { filename:file })
  page.setData = data => Object.assign(page.data, data)
  const oldRequest = page.refreshOrderCookNotes([{ dishId:id }, { dishId:id }])
  const newRequest = page.refreshOrderCookNotes([{ dishId:'new' }])
  assert.deepEqual(Array.from(requests[0].payload.dishIds), [id])
  requests[1].resolve({ notes: [{ dishId:'new', memberId:'cook', text:'新备注' }] })
  await newRequest
  requests[0].resolve({ notes: [{ dishId:id, memberId:'order', text:'旧备注' }] })
  await oldRequest
  assert.equal(page.data.sharedCookNotes[0].text, '新备注')
})
