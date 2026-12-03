const test=require('node:test')
const assert=require('node:assert/strict')
const {createService}=require('../cloudfunctions/coupleHub/service')
const {simulatedDb}=require('./simulated-db.cjs')
const {chinaDate,weekWindow}=require('../cloudfunctions/coupleHub/assistant')
async function fixture() {
  const db=simulatedDb()
  let timestamp=Date.parse('2026-12-02T16:03:00Z')
  const modelCalls=[]
  const service=createService(db,{
    now:()=>timestamp, log:{error(){}}, assistantEnv:{BUBU_ASSISTANT_HMAC_KEY:'secure-for-tests-only-0123456789abcdef0'},
    assistantModel: async (text)=>{modelCalls.push(text);return '可以考虑一种温和的替代做法。'}
  })
  const call=(user,action,fields)=>service({action,...fields},user)
  const bot=(user,op,fields)=>call(user,'assistant',{op,...fields})
  const chat=(user,text,fields)=>bot(user,'chat',{text,...fields})
  const apply=(user,token)=>bot(user,'apply',{token})
  const dishes=[
    {_id:'egg',name:'番茄炒蛋',ingredients:['番茄','鸡蛋'],description:'一份家常菜'},
    {_id:'beef',name:'土豆炖牛肉',cuisine:'home'},
    {_id:'rice',name:'米饭'}
  ]
  const pair=async(a,b,one,two)=>{
    assert.equal((await call(a,'profile',{displayName:one})).ok,true)
    assert.equal((await call(b,'profile',{displayName:two})).ok,true)
    const invite=await call(a,'invite')
    assert.equal((await call(b,'join',{code:invite.code})).ok,true)
    assert.equal((await call(a,'seedDishes',{dishes})).ok,true)
  }
  await pair('a','b','布布','一二')
  await pair('c','d','甲','乙')
  const order=async (u,date,meal,items,confirmed=false)=>{
    let r
    for(const dishId of items) r=await call(u,'appendOrderDish',{date,mealType:meal,dishId})
    assert.equal(r.ok,true)
    if(confirmed) assert.equal((await call(u,'confirmOrder',{orderId:r.data._id})).ok,true)
    return r.data._id
  }
  return {db, call, bot, chat, apply, order, modelCalls, advance:(ms)=>timestamp+=ms}
}
test('China time is stable across UTC midnight and week bounds include Chinese Sunday night',()=>{
  assert.equal(chinaDate(Date.parse('2026-12-02T16:00:00Z')),'2026-12-03')
  assert.deepEqual(weekWindow('2026-12-06'),{
    monday:'2026-11-30',sunday:'2026-12-06',start:'2026-11-29T16:00:00.000Z',end:'2026-12-06T15:59:59.999Z'
  })
})
test('weekly summaries use the pair’s evidence, including both 4+ and <=2, and private memories stay separate', async()=>{
  const {call, chat}=await fixture()
  await call('a','moments',{op:'favorite',dishId:'egg',liked:true})
  await call('b','moments',{op:'review',dishId:'beef',rating:2,text:'重口'})
  await call('b','moments',{op:'review',dishId:'rice',rating:3})
  await call('c','moments',{op:'review',dishId:'egg',rating:1})
  assert.match((await chat('a','记住我喜欢河粉')).reply,/河粉/)
  assert.match((await chat('a','记住我不喜欢香菜')).reply,/不喜欢香菜/)
  const pref=(await chat('a','我的口味记忆')).reply
  assert.match(pref,/河粉/);assert.match(pref,/香菜/)
  assert.doesNotMatch((await chat('b','我的口味记忆')).reply,/香菜|河粉/)
  const week=(await chat('a','本周我们喜欢和不喜欢什么菜')).reply
  assert.match(week,/布布：喜欢 番茄炒蛋；低评 暂无记录/)
  assert.match(week,/一二：喜欢 暂无记录；低评 土豆炖牛肉/)
  assert.doesNotMatch(week,/河粉|香菜|米饭|重口|甲|乙/)
  assert.match((await chat('b','本周偏好')).reply,/没记录不代表不喜欢/)
  assert.match((await chat('b','这周哪道菜最受欢迎')).reply,/本周最受欢迎：番茄炒蛋（1 人）/)
  assert.match((await chat('a','忘记我不喜欢香菜')).reply,/已删除/)
  assert.doesNotMatch((await chat('a','我的口味记忆')).reply,/香菜/)
  assert.match((await chat('a','清除我的口味记忆')).reply,/已清空/)
  assert.doesNotMatch((await chat('a','我的口味记忆')).reply,/河粉/)
})
test('uses real menu metadata, opts in to text-only optional model, and does not outsource known commands',async()=>{
  const {bot,chat,modelCalls}=await fixture()
  const info=await bot('a','info')
  assert.equal(info.modelAvailable,true);assert.equal(info.actionsAvailable,true)
  assert.match((await chat('a','介绍一下番茄炒蛋',{modelConsent:true,modelProvider:'deepseek-flash'})).reply,/一份家常菜.*\n食材：番茄、鸡蛋/)
  assert.match((await chat('a','土豆炖牛肉用什么食材',{modelConsent:true,modelProvider:'deepseek-flash'})).reply,/家常菜.*\n食材：菜单还没登记/)
  assert.doesNotMatch((await chat('a','想知道冰淇淋有什么食材')).reply,/牛奶/)
  assert.match((await chat('a','最近录入了哪些新菜')).reply,/录入菜单.*米饭/)
  assert.equal((await chat('a','你好')).usedModel,undefined)
  assert.equal((await chat('a','你好',{modelConsent:true})).usedModel,undefined)
  assert.equal((await chat('a','你好',{modelConsent:true,modelProvider:'other'})).usedModel,undefined)
  assert.equal((await chat('a','你好',{modelConsent:true,modelProvider:'deepseek-flash'})).usedModel,true)
  assert.equal((await chat('outsider','你好',{modelConsent:true,modelProvider:'deepseek-flash'})).code,'NOT_PAIRED')
  assert.deepEqual(modelCalls,['你好'])
})
test('yesterday copies confirmed dishes only, skips removed dishes, and signs for one member and a five-minute window', async()=>{
  const {call,chat,apply,order,advance}=await fixture()
  const today='2026-12-03', yesterday='2026-12-02', mealType='breakfast'
  await order('a',yesterday,mealType,['rice'])
  await order('b',yesterday,mealType,['egg','beef'],true)
  assert.equal((await call('b','data',{collection:'dishes',op:'update',id:'beef',data:{isActive:false}})).ok,true)
  const response=await chat('a','午餐和昨天一样')
  assert.equal(response.proposal.kind,'add')
  assert.equal(response.proposal.date,today)
  assert.deepEqual(response.proposal.dishes,[{id:'egg',name:'番茄炒蛋'}])
  assert.match(response.reply,/土豆炖牛肉.*不在菜单里.*没算进去/)
  assert.equal((await call('a','data',{collection:'orders',op:'get',where:{date:today}})).data.length,0)
  assert.equal((await apply('b',response.proposal.token)).code,'INVALID_PROPOSAL')
  assert.equal((await apply('c',response.proposal.token)).code,'INVALID_PROPOSAL')
  const token=response.proposal.token
  assert.equal((await apply('a',token.slice(0,-1)+(token.endsWith('A')?'B':'A'))).code,'INVALID_PROPOSAL')
  assert.equal((await apply('a',token)).ok,true)
  assert.equal((await apply('a',token)).code,'ASSISTANT_PLAN_USED')
  const fresh=await chat('a','明晚点米饭',{mealType:'dinner'})
  assert.equal(fresh.proposal.date,'2026-12-04')
  advance(300001)
  assert.equal((await apply('a',fresh.proposal.token)).code,'INVALID_PROPOSAL')
  assert.match((await chat('a','晚饭和昨天一样')).reply,/没有已确认/)
  assert.equal((await chat('a','我中午想吃番茄炒蛋')).proposal.mealType,'breakfast')
  assert.equal((await chat('a','我想吃番茄炒蛋')).proposal.mealType,'breakfast')
  const negative=await chat('a','明天午饭点番茄炒蛋，不要米饭')
  assert.equal(negative.proposal,undefined)
  assert.match(negative.reply,/排除条件/)
})
test('cancellation choices list only the sender’s orders, and stale confirmed action requires another proposal', async()=>{
  const {call,chat,apply,order}=await fixture()
  const today='2026-12-03'
  const own=await order('a',today,'breakfast',['egg'])
  const peer=await order('b',today,'breakfast',['beef'],true)
  await order('a','2026-12-04','dinner',['rice'],true)
  await order('a','2026-12-02','dinner',['rice'],true)
  assert.equal((await chat('a','不要取消订单')).cancelChoices,undefined)
  const offered=await chat('a','取消订单')
  assert.equal(offered.cancelChoices.length,2)
  assert.equal(offered.cancelChoices[0].orderId,own)
  assert.equal(offered.cancelChoices[1].confirmed,true)
  assert.ok(offered.cancelChoices.every(r=>r.orderId!==peer))
  const explicit=await chat('a','取消今天午餐')
  assert.equal(explicit.proposal.orderId,own)
  assert.equal((await call('a','confirmOrder',{orderId:own})).ok,true)
  assert.equal((await apply('a',explicit.proposal.token)).code,'ASSISTANT_ORDER_CHANGED')
  const fresh=await chat('a','取消今天午餐')
  const result=await apply('a',fresh.proposal.token)
  assert.equal(result.removedOrderId,own)
  assert.equal((await apply('a',fresh.proposal.token)).code,'ASSISTANT_PLAN_USED')
  assert.ok((await call('b','data',{collection:'orders',op:'get',id:peer})).data)
  assert.equal((await chat('a','取消昨天晚餐')).proposal,undefined)
})

test('菜品做法需本次同意，查询已登记配料时不调用模型', async () => {
  const { chat, modelCalls } = await fixture()
  const consent = { modelConsent: true, modelProvider: 'deepseek-flash' }
  const recipe = '我想吃番茄炒蛋，怎么做？'
  const off = await chat('a', recipe)
  assert.match(off.reply, /开启.*聪明模式/)
  assert.equal(off.proposal, undefined)
  assert.deepEqual(modelCalls, [])
  const metadata = await chat('a', '番茄炒蛋有哪些配料？', consent)
  assert.match(metadata.reply, /番茄、鸡蛋/)
  assert.deepEqual(modelCalls, [])
  const on = await chat('a', recipe, consent)
  assert.equal(on.usedModel, true)
  assert.equal(on.proposal, undefined)
  assert.deepEqual(modelCalls, [recipe.normalize('NFKC')])
  const substitution = '没有番茄，可以用什么食材替代？'
  const next = await chat('b', substitution, consent)
  assert.equal(next.usedModel, true)
  assert.deepEqual(modelCalls, [recipe.normalize('NFKC'), substitution.normalize('NFKC')])
})
