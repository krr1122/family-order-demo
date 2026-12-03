'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDeepSeek } = require('../cloudfunctions/coupleHub/deepseek')
const base = { BUBU_DEEPSEEK_ENABLE:'1', BUBU_DEEPSEEK_API_KEY:'sk-local-test-only-placeholder' }
test('no explicit enable or valid key means no model integration', () => {
  assert.equal(createDeepSeek({ ...base, BUBU_DEEPSEEK_ENABLE: '0' }), null)
  assert.equal(createDeepSeek({ ...base, BUBU_DEEPSEEK_API_KEY: '' }), null)
  assert.equal(createDeepSeek({ ...base, BUBU_DEEPSEEK_API_KEY: 'not-a-deepseek-key' }), null)
})
test('one current, non-sensitive user message and no tools/database payload', async () => {
  const payloads = []
  const model = createDeepSeek(base, async (body, key) => {
    assert.equal(key, base.BUBU_DEEPSEEK_API_KEY)
    payloads.push(JSON.parse(body))
    return { choices:[{ message:{content:'可以试试少油清炒。'} }] }
  })
  assert.equal(await model('我的手机号是13800138000'), '')
  assert.equal(await model('这是什么？sk-local-test-only-placeholder'), '')
  assert.equal(await model({ text:'今晚吃什么', sharedOrders:['private'] }), '')
  assert.equal(await model('口味清淡可以怎样做？'), '可以试试少油清炒。')
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].messages.length, 2)
  assert.match(payloads[0].messages[0].content, /布布小助手.*不编造点过几次/)
  assert.equal(payloads[0].messages[1].content, '口味清淡可以怎样做？')
  assert.equal(payloads[0].tools, undefined)
  assert.equal(payloads[0].model, 'deepseek-flash')
  assert.deepEqual(payloads[0].thinking, { type: 'enabled' })
  assert.equal(payloads[0].max_tokens, 1024)
  assert.equal(payloads[0].reasoning_effort, 'low')
})
test('provider errors and false claims fall back rather than reporting a real change', async () => {
  const down = createDeepSeek(base, async () => { throw Error('key error') })
  const bluff = createDeepSeek(base, async () => ({choices:[{message:{content:'已经帮你取消订单。'}}]}))
  assert.equal(await down('教我做菜'), '')
  assert.equal(await bluff('教我做菜'), '')
})


test('uses official HTTPS host/path and a bearer header, without retry or redirect on auth and balance errors', async () => {
  const fs = require('node:fs')
  const vm = require('node:vm')
  const { EventEmitter } = require('node:events')
  const calls = []
  let code = 200
  const https = { request(options, cb) {
    const req = new EventEmitter()
    req.end = data => {
      calls.push({options, data})
      const response = new EventEmitter()
      response.statusCode = code
      response.resume = () => {}
      cb(response)
      if (code === 200) {
        response.emit('data', Buffer.from(JSON.stringify({choices:[{message:{content:'可以试试少油清炒。'}}]})))
        response.emit('end')
      }
      req.emit('close')
    }
    return req
  } }
  const module = {}
  const filename = require.resolve('../cloudfunctions/coupleHub/deepseek')
  vm.runInNewContext(fs.readFileSync(filename,'utf8'), { module, require: () => https, setTimeout, clearTimeout, Buffer }, { filename })
  const query = module.exports.createDeepSeek(base)
  assert.equal(await query('教我做菜'), '可以试试少油清炒。')
  code = 402
  assert.equal(await query('教我做菜'), '')
  code = 302
  assert.equal(await query('教我做菜'), '')
  assert.equal(calls.length, 3)
  for (const {options,data} of calls) {
    assert.equal(options.hostname, 'api.deepseek.com')
    assert.equal(options.path, '/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer ' + base.BUBU_DEEPSEEK_API_KEY)
    assert.doesNotMatch(data, /sk-local-test/)
  }
})


test('thinking text is never returned; incomplete or reasoning-only replies fall back', async () => {
  const finished = createDeepSeek(base, async () => ({choices:[{finish_reason:'stop',message:{content:'可以先焯水。',reasoning_content:'private reasoning only'}}]}))
  const unfinished = createDeepSeek(base, async () => ({choices:[{finish_reason:'length',message:{content:'回答被截断',reasoning_content:'not for the UI'}}]}))
  const onlyReasoning = createDeepSeek(base, async () => ({choices:[{message:{reasoning_content:'not for the UI'}}]}))
  assert.equal(await finished('怎么做饭'), '可以先焯水。')
  assert.equal(await unfinished('怎么做饭'), '')
  assert.equal(await onlyReasoning('怎么做饭'), '')
})
