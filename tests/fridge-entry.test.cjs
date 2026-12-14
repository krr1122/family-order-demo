const test=require('node:test')
const assert=require('node:assert/strict')
const {kitchen,event}=require('./phones.cjs')

test('饭桌失败仍能从首页进冰箱，只取库存，搭档可看到新增食材',async t=>{
  const {a,b}=await kitchen()
  const x=a.page('home')
  t.after(()=>x.onUnload())
  const call=a.app.coupleAction.bind(a.app)
  const calls=[]
  a.app.coupleAction=(op,data)=>{
    calls.push(op)
    if(op==='kitchenDay')throw Error('饭桌暂不可用')
    return call(op,data)
  }
  await x.onShow()
  assert.ok(x.data.dayError)
  assert.equal(x.data.board,null)
  let url
  a.wx.navigateTo=o=>{url=o.url}
  x.openTool(event({key:'fridge'}))
  assert.match(url,/assistant\?from=fridge/)
  calls.length=0
  const p=a.page('assistant',Object.fromEntries(new URLSearchParams(url.split('?')[1])))
  await p.onShow();await p.onReady()
  assert.deepEqual(calls,['fridge'])
  assert.ok(p.data.fridgeOpen)
  p.fridgeField(event({field:'fridgeName'},'番茄'))
  p.fridgeField(event({field:'fridgeAmount'},'300'))
  await p.saveFridge()
  const q=b.page('assistant',{from:'fridge'})
  await q.onShow();await q.onReady()
  assert.equal(q.data.fridgeItems[0].name,'番茄')
  assert.equal(q.data.fridgeItems[0].amount,300)
})
test('未绑定点击首页冰箱先去绑定，不读取库存',async t=>{
  const {other}=await kitchen()
  const guest=other.page('home')
  t.after(()=>guest.onUnload())
  await guest.onShow()
  let url
  other.wx.navigateTo=o=>{url=o.url}
  guest.openTool(event({key:'fridge'}))
  assert.equal(url,'/pages/couple/couple')
})
test('直达冰箱遇到断网可刷新恢复，失败时不允许写入',async()=>{
  const {a}=await kitchen()
  const call=a.app.coupleAction.bind(a.app)
  a.app.coupleAction=async()=>{throw Error('断网')}
  const p=a.page('assistant',{from:'fridge'})
  await p.onShow();await p.onReady()
  assert.ok(p.data.fridgeError)
  assert.equal(p.data.fridgeRev,null)
  a.app.coupleAction=call
  await p.refreshFridge()
  assert.equal(p.data.fridgeError,'')
  assert.ok(Number.isInteger(p.data.fridgeRev))
})
