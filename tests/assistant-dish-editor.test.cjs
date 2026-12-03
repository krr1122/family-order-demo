const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')

function setup(version = 1) {
  const writes = []
  const saved = []
  const recent = []
  const account = { paired: true, pairId: 'p1', openId: 'one' }
  const dish = { name: '可乐鸡翅', cuisine: 'home', ingredients: ['鸡翅 8只', '可乐 250毫升'], description: '家常口味' }
  const app = {
    _sessionVersion: version,
    getAccount: () => account,
    canEnterKitchen: () => true,
    globalData: {
      privacyAgreed: true, cloudReady: true,
      assistantDishDraft: { version: 1, pairId: 'p1', openId: 'one', dish, onSaved: (id) => saved.push(id) },
      db: { collection: () => ({ doc: () => ({ set(entry) { writes.push(entry.data) } }) }) }
    },
    rememberSavedKitchenDish: (id) => recent.push(id),
    getStorageSync: () => [],
    saveDishes: () => true
  }
  let page
  const file = path.resolve(__dirname, '../miniprogram/pages/dish-edit/dish-edit.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    getApp: () => app, Page: value => { page = value },
    wx: { setNavigationBarTitle() {}, showToast() {}, navigateBack() {} },
    setTimeout: callback => callback(), console: { log() {} }
  }, { filename: file })
  page.setData = patch => Object.assign(page.data, patch)
  page.checkContentSecurity = async () => true
  return { page, app, writes, saved, recent }
}

test('助手食材带入已有编辑页，修改后点击确认才写菜单', async () => {
  const { page, app, writes, saved } = setup()
  page.onLoad({ source: 'assistant' })
  assert.equal(page.data.assistantDraft, true)
  assert.equal(page.data.name, '可乐鸡翅')
  assert.equal(page.data.price, '')
  assert.equal(page.data.ingredientsText, '鸡翅 8只\n可乐 250毫升')
  assert.equal(app.globalData.assistantDishDraft, null)
  assert.equal(writes.length, 0)
  assert.equal(saved.length, 0)
  page.onIngredientsInput({ detail: { value: '鸡翅 6只\n无糖可乐 200毫升' } })
  await page.saveDish()
  assert.equal(writes.length, 1)
  assert.equal(writes[0].name, '可乐鸡翅')
  assert.deepEqual(saved, [page._assistantDishId])
  assert.deepEqual(Array.from(writes[0].ingredients), ['鸡翅 6只', '无糖可乐 200毫升'])
})

test('从菜单管理新增成功后，也把真实菜品 ID 交给小助手', async () => {
  const { page, writes, saved, recent } = setup()
  page.onLoad({})
  page.setData({ name: '柠檬茶' })
  assert.deepEqual(recent, [])
  await page.saveDish()
  assert.equal(writes[0].name, '柠檬茶')
  assert.equal(recent.length, 1)
  assert.match(recent[0], /^dish_/)
  assert.deepEqual(saved, [])
})

test('换账号后的旧菜品草稿不会载入编辑页', async () => {
  const { page, writes } = setup(2)
  page.onLoad({ source: 'assistant' })
  assert.equal(page.data.loadFailed, true)
  assert.equal(page.data.name, '')
  await page.saveDish()
  assert.equal(writes.length, 0)
})

test('内容检测期间退出登录，助手草稿不可写入下一会话', async () => {
  const { page, app, writes, saved } = setup()
  page.onLoad({ source: 'assistant' })
  page.checkContentSecurity = async () => { app._sessionVersion++; return true }
  await page.saveDish()
  assert.equal(writes.length, 0)
  assert.equal(saved.length, 0)
})
