const test = require('node:test')
const assert = require('node:assert/strict')
const { createService } = require('../cloudfunctions/coupleHub/service')
const { createDeepSeekKitchen } = require('../cloudfunctions/coupleHub/deepseek')
const { simulatedDb } = require('./simulated-db.cjs')

const modelEnv = { BUBU_DEEPSEEK_ENABLE: '1', BUBU_DEEPSEEK_API_KEY: 'sk-local-test-only-placeholder' }
const source = { title: '家常食谱', url: 'https://example.com/recipe', snippet: '鸡翅和可乐' }
const consent = { modelConsent: true, modelProvider: 'deepseek-flash', kitchenConsent: true }

async function fixture() {
  const calls = []
  let now = Date.parse('2026-12-03T04:00:00Z')
  const db = simulatedDb()
  const serve = createService(db, {
    now: () => now,
    log: { error() {} },
    assistantKitchen: async (payload) => {
      calls.push(payload)
      return {
        sources: [{ title: source.title, url: source.url }],
        result: payload.task === 'dish'
          ? { ingredients: ['鸡翅 8只', '可乐 250毫升', '', '鸡翅 8只'], description: '家常做法', cuisine: 'home', price: 999, name: '模型擅自改名' }
          : { picks: [{ n: 999, reason: '菜名是我编的' }, { n: 1, reason: '一锅就能做' }, { n: 1, reason: '重复' }] }
      }
    }
  })
  const call = (action, fields, user = 'one') => serve({ action, ...fields }, user)
  const { code } = await call('invite')
  assert.ok((await call('join', { code }, 'two')).ok)
  const other = await call('invite', {}, 'outside')
  assert.ok((await call('join', { code: other.code }, 'other')).ok)
  assert.ok((await call('seedDishes', { dishes: [
    { _id: 'egg', name: '番茄炒蛋', ingredients: ['鸡蛋'] },
    { _id: 'beef', name: '小炒牛肉' }
  ] })).ok)
  assert.ok((await call('data', { collection: 'dishes', op: 'update', id: 'beef', data: { isActive: false } })).ok)
  assert.ok((await call('seedDishes', { dishes: [{ _id: 'private', name: '另一对的私房菜' }] }, 'outside')).ok)
  const chat = (text, opts = {}, user) => call('assistant', { op: 'chat', text, ...opts }, user)
  return { call, calls, chat, advance: () => { now += 3000 } }
}

test('任意用餐情景的联网推荐需同意且只展示当前菜单中的在售菜', async () => {
  const f = await fixture()
  const question = '今天下雨又有点累，联网搜一下在已有的菜单里推荐省事的菜'
  assert.match((await f.chat(question)).reply, /开启.*聪明模式/)
  assert.equal(f.calls.length, 0)
  const legacyConsent = { modelConsent: true, modelProvider: 'deepseek-flash' }
  assert.match((await f.chat(question, legacyConsent)).reply, /开启.*聪明模式/)
  assert.equal(f.calls.length, 0)
  const result = await f.chat(question, consent)
  assert.equal(result.usedModel, true)
  assert.deepEqual(result.menuRecommendations, [{ id: 'egg', name: '番茄炒蛋', reason: '一锅就能做' }])
  assert.deepEqual(result.kitchenSources, [{ title: source.title, url: source.url }])
  assert.deepEqual(f.calls, [{ task: 'recommend', text: question.normalize('NFKC'), names: ['番茄炒蛋'] }])
  assert.equal((await f.chat('心情不好，联网推荐好吃的菜', consent, 'unknown')).code, 'NOT_PAIRED')
})

test('新增菜品指令只返回合法草稿，旧有同名菜无需联网', async () => {
  const f = await fixture()
  assert.match((await f.chat('我想加一道可乐鸡翅进菜单')).reply, /开启.*聪明模式/)
  const result = await f.chat('往菜单里加一道可乐鸡翅', consent)
  assert.deepEqual(result.dishDraft, { name: '可乐鸡翅', ingredients: ['鸡翅 8只', '可乐 250毫升'], description: '家常做法', cuisine: 'home' })
  assert.equal(result.proposal, undefined)
  assert.equal(f.calls[0].task, 'dish')
  assert.equal(f.calls[0].text, '可乐鸡翅')
  assert.ok(!(await f.call('data', { collection: 'dishes', op: 'get' })).data.some(dish => dish.name === '可乐鸡翅'))
  assert.equal((await f.call('data', { collection: 'orders', op: 'get' })).data.length, 0)
  f.advance()
  assert.match((await f.chat('菜单里添加番茄炒蛋', consent)).reply, /已有.*番茄炒蛋/)
  assert.equal(f.calls.length, 1)
})

test('按官方接口先发搜索请求，再把真实来源和匿名候选交给结构化回答', async () => {
  const requests = []
  const kitchen = createDeepSeekKitchen(modelEnv, async (body, key, path) => {
    assert.equal(key, modelEnv.BUBU_DEEPSEEK_API_KEY)
    requests.push({ path, body: JSON.parse(body) })
    if (path === '/v1/tools/search') return { results: [source, { ...source, url: 'javascript:alert(1)' }] }
    return { choices: [{ finish_reason: 'stop', message: { content: '{"picks":[{"n":1,"reason":"适合想吃家常饭的时候"}]}' } }] }
  })
  const result = await kitchen({ task: 'recommend', text: '心情不好，联网推荐现有菜单的菜', names: ['番茄炒蛋'] })
  assert.equal(requests.length, 2)
  assert.equal(requests[0].path, '/v1/tools/search')
  assert.match(requests[0].body.query, /心情不好/)
  assert.doesNotMatch(requests[0].body.query, /番茄炒蛋/)
  assert.equal(requests[1].path, '/chat/completions')
  assert.equal(requests[1].body.response_format.type, 'json_object')
  assert.match(requests[1].body.messages[1].content, /番茄炒蛋/)
  assert.doesNotMatch(requests[1].body.messages[1].content, /javascript:/)
  assert.deepEqual(result.sources, [{ title: source.title, url: source.url }])
})

test('联网失败没有伪造来源，拒绝私密输入并跳过模型调用', async () => {
  let requests = 0
  const kitchen = createDeepSeekKitchen(modelEnv, async () => { requests++; return { results: [] } })
  assert.equal((await kitchen({ task: 'recommend', text: '我手机是13800138000，推荐菜', names: ['炒蛋'] })).error, 'private')
  assert.equal(requests, 0)
  assert.equal((await kitchen({ task: 'recommend', text: '我想吃辣，推荐菜', names: ['炒蛋'] })).error, 'search')
  assert.equal(requests, 1)
})
