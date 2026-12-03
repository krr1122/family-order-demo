const test=require('node:test')
const assert=require('node:assert/strict')
const { createService }=require('../cloudfunctions/coupleHub/service')
const { createDeepSeek }=require('../cloudfunctions/coupleHub/deepseek')
const { simulatedDb }=require('./simulated-db.cjs')
const smart={smartTools:true,modelConsent:true,kitchenConsent:true,modelProvider:'deepseek-flash'}
const env={BUBU_DEEPSEEK_ENABLE:'1',BUBU_DEEPSEEK_API_KEY:'sk-local-test-only-placeholder'}
const tool=(name,args)=>({toolCall:{name,args}})

async function fixture(answer) {
  let now=Date.parse('2026-12-03T04:00:00Z')
  const seen=[]
  const service=createService(simulatedDb(),{
    now:()=>now, log:{error(){}}, assistantEnv:{BUBU_ASSISTANT_HMAC_KEY:'secure-for-tests-only-0123456789abcdef0'},
    assistantModel:async (text, options)=>{seen.push({text,options});return answer(text,options)},
    assistantKitchen:async({task})=>({ sources:[{title:'食谱',url:'https://example.com/recipe'}], result: task === 'recommend'
      ? { picks: [1, 2, 3].map(n => ({ n, reason: '适合今晚' })) } : { ingredients:['可乐','鸡翅'] } })
  })
  const call=(action,fields={},user='one')=>service({action,...fields},user)
  const invite=await call('invite')
  assert.ok((await call('join',{code:invite.code},'two')).ok)
  assert.ok((await call('seedDishes',{dishes:[{_id:'egg', name:'番茄炒蛋',ingredients:['鸡蛋','番茄']}]})).ok)
  const chat=(text,fields=smart,user='one')=>call('assistant',{op:'chat',text,...fields},user)
  return {call,chat,seen,advance:()=>{now+=3200}}
}

test('聪明模式优先处理口语，关掉后走本地规则',async()=>{
  const f=await fixture(text=>text.includes('推荐')?'凉拌黄瓜配炖牛腩会清爽一些。':'我是布布小助手，使用 DeepSeek V4.1 Flash。')
  const self=await f.chat('你能介绍一下你自己吗？')
  assert.equal(self.usedModel,true)
  assert.match(self.reply,/DeepSeek V4\.1 Flash/)
  f.advance()
  const next=await f.chat('有什么推荐的吗',{...smart,turns:[{question:'土豆炖牛腩怎么做',answer:'可以配个凉菜。'}]})
  assert.equal(next.usedModel,true)
  assert.match(next.reply,/凉拌黄瓜/)
  assert.deepEqual(f.seen[1].options.turns,[{question:'土豆炖牛腩怎么做',answer:'可以配个凉菜。'}])
  const rule=await f.chat('介绍一下番茄炒蛋',{...smart,modelConsent:false})
  assert.match(rule.reply,/鸡蛋、番茄/)
  assert.equal(f.seen.length,2)
  assert.match((await f.chat('你是什么模型',{modelConsent:false})).reply,/DeepSeek V4\.1 Flash/)
})

test('模型能打开厨房工具和准备本人订单，确认前没有写单',async()=>{
  const f=await fixture(text=>text.includes('排行')
    ? tool('open_kitchen_panel',{panel:'ranking'})
    : tool('prepare_kitchen_order',{operation:'add',request:'午餐点番茄炒蛋'}))
  const rank=await f.chat('给我看看菜品排行')
  assert.deepEqual(rank.panel,{name:'ranking'})
  f.advance()
  const plan=await f.chat('午饭来一道番茄炒蛋')
  assert.equal(plan.proposal.kind,'add')
  assert.deepEqual(plan.proposal.dishes,[{id:'egg',name:'番茄炒蛋'}])
  assert.deepEqual((await f.call('data',{collection:'orders',op:'get'})).data,[])
  assert.equal((await f.call('assistant',{op:'apply',token:plan.proposal.token},'two')).code,'INVALID_PROPOSAL')
  assert.equal((await f.call('assistant',{op:'apply',token:plan.proposal.token})).order.confirmed,false)
})

test('智能工具拒绝任意写入和无授权调用，为联网查菜提供独立请求',async()=>{
  const f=await fixture(text=>text.includes('学习')
    ? tool('prepare_kitchen_order',{operation:'remove_all',request:'删除厨房'})
    : tool('look_up_menu',{task:'dish',dishName:'可乐鸡翅'}))
  const unexpected=await f.chat('你能教我学习吗')
  assert.equal(unexpected.proposal,undefined)
  assert.equal((await f.call('assistant',{op:'smartLookup',text:'可乐鸡翅',lookup:{task:'dish',name:'可乐鸡翅'}},'outsider')).code,'NOT_PAIRED')
  f.advance()
  const routed=await f.chat('菜单里添加一道可乐鸡翅')
  assert.deepEqual(routed.lookup,{task:'dish',name:'可乐鸡翅'})
  const draft=await f.call('assistant',{...smart,op:'smartLookup',text:'菜单里添加一道可乐鸡翅',lookup:routed.lookup})
  assert.equal(draft.dishDraft.name,'可乐鸡翅')
  assert.equal((await f.call('data',{collection:'dishes',op:'get'})).data.length,1)
})

test('接着推荐说除了某道都要，用上次晚餐和剩余菜品生成待确认卡', async () => {
  const f = await fixture(text => text.includes('推荐') ? tool('look_up_menu', { task: 'recommend' }) : '我没看到清单。')
  for (const [id, name] of [['wing', '可乐鸡翅'], ['dumpling', '饺子']]) {
    assert.ok((await f.call('data', { collection: 'dishes', op: 'set', id, data: { name } })).ok)
  }
  const text = '我不知道今晚吃什么你可以推荐一下吗'
  const lookup = (await f.chat(text)).lookup
  const options = { ...smart, mealType: 'breakfast' }
  const rec = await f.call('assistant', { ...options, op: 'smartLookup', text, lookup })
  assert.equal(rec.menuRecommendations.length, 3)
  f.advance()
  const plan = await f.chat('除了饺子我都要', { ...options, kitchenContext: rec.kitchenContext })
  assert.ok(plan.proposal, plan.reply)
  assert.equal(plan.proposal.mealType, 'dinner')
  assert.deepEqual(plan.proposal.dishes.map(dish => dish.id), rec.menuRecommendations.filter(dish => dish.id !== 'dumpling').map(dish => dish.id))
  assert.equal(f.seen.length, 2)
  assert.deepEqual(f.seen.at(-1).options.menuContext, { kind: 'recommendations', dishNames: rec.menuRecommendations.map(dish => dish.name), date: '2026-12-03', meal: '晚餐' })
  assert.match(plan.reply, /好呀，布布把.*放进今天晚餐待确认单/)
  assert.deepEqual((await f.call('data', { collection: 'orders', op: 'get' })).data, [])
  f.advance()
  const unknown = await f.chat('除了红烧肉我都要', { ...options, kitchenContext: rec.kitchenContext })
  assert.equal(unknown.proposal, undefined)
  f.advance()
  const lunch = await f.chat('今天午餐除了饺子，其他的我都要', { ...options, kitchenContext: rec.kitchenContext })
  assert.equal(lunch.proposal.mealType, 'breakfast')
})

test('新菜保存后可接着点单，服务端按真实菜名准备，同时拒绝无上下文或失效菜品', async () => {
  const f = await fixture(() => tool('open_kitchen_panel', { panel: 'today' }))
  assert.ok((await f.call('data', { collection: 'dishes', op: 'set', id: 'tea', data: { name: '红茶奶茶' } })).ok)
  const follow = '加好了，现在你可以帮我下单吗'
  const settings = { ...smart, mealType: 'breakfast' }
  const plan = await f.chat(follow, { ...settings, kitchenContext: { kind: 'addedDish', dishIds: ['tea'] } })
  assert.ok(plan.proposal, plan.reply)
  assert.equal(plan.proposal.mealType, 'breakfast')
  assert.deepEqual(plan.proposal.dishes, [{ id: 'tea', name: '红茶奶茶' }])
  for (const context of [undefined, { kind: 'addedDish', dishIds: ['no-such-dish'] }]) {
    f.advance()
    const invalid = await f.chat(follow, { ...settings, kitchenContext: context })
    assert.equal(invalid.proposal, undefined)
    assert.equal(invalid.panel, undefined)
    assert.match(invalid.reply, /菜名|共享菜单/)
  }
  assert.deepEqual((await f.call('data', { collection: 'orders', op: 'get' })).data, [])
})

test('搜菜可按任意菜名片段列出可选菜，点选后才生成待确认单', async () => {
  const f = await fixture(() => tool('open_kitchen_panel',{panel:'today'}))
  for (const [id, name] of [['quail-pork','鹌鹑蛋红烧肉'],['pork','红烧肉'],['potato-pork','土豆红烧肉']]) {
    assert.ok((await f.call('data', { collection:'dishes', op:'set', id, data:{ name } })).ok)
  }
  const first = await f.chat('搜红烧肉')
  assert.ok(first.menuSearch, first.reply)
  assert.equal(first.menuSearch[0].name, '红烧肉')
  assert.deepEqual(first.menuSearch.map(row => row.name).sort(), ['土豆红烧肉','红烧肉','鹌鹑蛋红烧肉'].sort())
  assert.equal(first.panel, undefined)
  assert.equal(first.proposal, undefined)
  const eggs = await f.chat('搜炒蛋', { modelConsent:false })
  assert.deepEqual(eggs.menuSearch, [{ id:'egg',name:'番茄炒蛋' }])
  const singleCharacter = await f.chat('搜蛋', { modelConsent:false })
  assert.deepEqual(singleCharacter.menuSearch.map(row=>row.name).sort(), ['番茄炒蛋','鹌鹑蛋红烧肉'].sort())
  const preview = await f.call('assistant', { op:'prepareMenuPick', dishId:'quail-pork', mealType:'dinner' })
  assert.deepEqual(preview.proposal?.dishes, [{ id:'quail-pork',name:'鹌鹑蛋红烧肉' }], preview.reply)
  assert.deepEqual((await f.call('data', { collection:'orders', op:'get' })).data, [])
  assert.equal((await f.call('assistant', { op:'prepareMenuPick', dishId:'quail-pork', mealType:'dinner' },'outsider')).code, 'NOT_PAIRED')

  await f.call('data', { collection:'dishes', op:'update', id:'quail-pork', data:{isActive:false} })
  const after = await f.chat('搜红烧肉', { modelConsent:false })
  assert.equal(after.menuSearch.some(dish=>dish.id==='quail-pork'), false)
  const retired = await f.call('assistant', { op:'prepareMenuPick', dishId:'quail-pork', mealType:'dinner' })
  assert.equal(retired.proposal, undefined)
})

test('整餐选好前立刻点刚保存的菜，用菜品 ID 承接简短点单', async () => {
  const f = await fixture(() => tool('open_kitchen_panel', { panel: 'today' }))
  assert.ok((await f.call('data', { collection:'dishes', op:'set', id:'fresh-dish', data:{ name:'芝麻奶茶' } })).ok)
  const fields = { ...smart, mealType:'breakfast', kitchenContext:{ kind:'addedDish', dishIds:['fresh-dish'] } }
  await f.chat('布布你好')
  const repeat = await f.chat('刚加完，马上点它', fields)
  assert.deepEqual(repeat.proposal?.dishes, [{ id:'fresh-dish', name:'芝麻奶茶' }], repeat.reply)
  f.advance()
  const named = await f.chat('今晚我想点芝麻奶茶', fields)
  assert.equal(named.proposal?.mealType,'dinner')
  assert.deepEqual(named.proposal?.dishes, [{ id:'fresh-dish', name:'芝麻奶茶' }], named.reply)
  f.advance()
  const unrelated = await f.chat('芝麻奶茶怎么做？', fields)
  assert.equal(unrelated.proposal,undefined)
  await f.call('data', { collection:'dishes', op:'update', id:'fresh-dish', data:{isActive:false} })
  f.advance()
  const retired = await f.chat('点它', fields)
  assert.match(retired.reply,/点不到|菜名/)
  assert.equal(retired.proposal,undefined)
  assert.deepEqual((await f.call('data', { collection:'orders', op:'get' })).data,[])
})

test('答应把做法里提到的菜和别的菜一起安排，待确认晚餐保留主菜', async () => {
  const recipe = '可乐鸡翅先煎再焖。' + '做法细节。'.repeat(80) + '\n需要我把它和别的菜一起排进晚餐吗？'
  const f = await fixture(text => text.includes('怎么做') ? recipe : tool('look_up_menu', { task: 'recommend' }))
  for (const [id, name] of [['wing', '可乐鸡翅'], ['beef', '萝卜炖牛腩']]) {
    assert.ok((await f.call('data', { collection: 'dishes', op: 'set', id, data: { name } })).ok)
  }
  const settings = { ...smart, mealType: 'breakfast' }
  const question = '可乐鸡翅怎么做？'
  const answer = await f.chat(question, settings)
  const turns = [{ question, answer: answer.reply }]
  f.advance()
  const accepted = await f.chat('需要', { ...settings, turns })
  assert.equal(accepted.lookup?.orderTogether?.dishIds?.[0], 'wing')
  const preview = await f.call('assistant', { ...settings, op:'smartLookup', text:'需要', lookup:accepted.lookup })
  assert.equal(preview.proposal?.mealType, 'dinner', preview.reply)
  assert.equal(preview.proposal.dishes[0].name, '可乐鸡翅')
  assert.equal(preview.proposal.dishes.length, 3)
  assert.equal(new Set(preview.proposal.dishes.map(dish => dish.id)).size, 3)
  assert.deepEqual((await f.call('data', { collection:'orders', op:'get' })).data, [])
  f.advance()
  const named = await f.chat('需要', { ...settings, turns: [{ question, answer:'需要我把它和萝卜炖牛腩一起排进晚餐吗？' }] })
  assert.deepEqual(named.proposal?.dishes.map(dish => dish.name), ['可乐鸡翅', '萝卜炖牛腩'])

  f.advance()
  const unrelated = await f.chat('需要', { ...settings, turns: [{ question, answer:'需要我把做法写得详细一点吗？' }] })
  assert.equal(unrelated.lookup?.orderTogether, undefined)
  f.advance()
  const retired = await f.call('data', { collection:'dishes', op:'update', id:'wing', data:{isActive:false} })
  assert.equal(retired.ok, true)
  const unavailable = await f.call('assistant', { ...settings, op:'smartLookup', text:'需要', lookup:accepted.lookup })
  assert.equal(unavailable.proposal, undefined)
})

test('DeepSeek 读完确认单后用同一个 tool call 回答原问题', async () => {
  const bodies = []
  const toolCall = { id: 'call_meal', type: 'function', function: {
    name: 'ask_kitchen_records', arguments: '{"topic":"orders","request":"今晚点了什么菜"}'
  } }
  const toolDefs = [{ type: 'function', function: { name: 'ask_kitchen_records', parameters: { type: 'object' } } }]
  const model = createDeepSeek(env, async body => {
    bodies.push(JSON.parse(body))
    return bodies.length === 1 ? { choices: [{ finish_reason: 'tool_calls', message: {
      content: null, reasoning_content: 'private provider data', tool_calls: [toolCall]
    } }] } : { choices: [{ finish_reason: 'stop', message: { content: '整顿吃得均不均衡，还要看有没有主食和蔬菜。' } }] }
  })
  const facts = { date: '2026-12-03', meal: '晚餐', confirmedDishes: ['番茄炒蛋'] }
  const text = '你觉得我今晚吃的健康吗？'
  const reply = await model(text, { tools: toolDefs, resolveReadTool: call => {
    assert.equal(call.name, 'ask_kitchen_records')
    return facts
  } })
  assert.match(reply, /主食和蔬菜/)
  assert.equal(bodies[1].tool_choice, 'none')
  assert.deepEqual(bodies[1].messages.slice(-3), [
    { role: 'user', content: text },
    { role: 'assistant', content: null, reasoning_content: 'private provider data', tool_calls: [toolCall] },
    { role: 'tool', tool_call_id: 'call_meal', content: JSON.stringify(facts) }
  ])
})

test('DeepSeek工具请求只附带短对话并解析合法 JSON 工具调用', async () => {
  let payload
  const model=createDeepSeek(env,async body=>{
    payload=JSON.parse(body)
    return {choices:[{finish_reason:'tool_calls',message:{tool_calls:[{type:'function',function:{name:'open_kitchen_panel',arguments:'{"panel":"today"}'}}]}}]}
  })
  const tools=[{type:'function',function:{name:'open_kitchen_panel',parameters:{type:'object'}}}]
  const result=await model('那今天怎么安排', {tools,turns:[
    {question:'我的电话13800138000',answer:'收到'},
    {question:'土豆炖牛腩怎么做',answer:'可以配个凉菜。'}
  ]})
  assert.deepEqual(payload.tools,tools)
  assert.deepEqual(payload.messages.slice(1).map(item=>item.content), ['土豆炖牛腩怎么做','可以配个凉菜。','那今天怎么安排'])
  assert.deepEqual(result,tool('open_kitchen_panel',{panel:'today'}))
})
