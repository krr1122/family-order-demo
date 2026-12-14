'use strict'
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const {createRequire}=require('node:module')
const {EventEmitter}=require('node:events')
const {simulatedDb}=require('./simulated-db.cjs')
const {phone,event,day,kitchen}=require('./phones.cjs')
const {createRecognizer}=require('../cloudfunctions/coupleHub/recognition')
const env={BUBU_MEDIA_ENABLE:'1',BUBU_MEDIA_WORKSPACE:'workspace-demo',BUBU_MEDIA_API_KEY:'local-placeholder'}
const picture=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(180)]).toString('base64')
const clip=Buffer.concat([Buffer.from('ID3'),Buffer.alloc(180)]).toString('base64')

function http(calls,status=200){
 return (options,callback)=>{
  const req=new EventEmitter()
  req.end=body=>{
   const json=JSON.parse(body)
   calls.push({options,json})
   const res=new EventEmitter()
   res.setEncoding=()=>{}
   res.resume=()=>{}
   res.statusCode=status
   callback(res)
   const content=json.messages[0].content[0].type==='image_url'?{items:['鸡蛋','番茄']}:{text:'今晚吃什么'}
   res.emit('data',JSON.stringify({choices:[{message:{content:JSON.stringify(content)}}]}))
   res.emit('end');req.emit('close')
  }
  return req
 }
}
function link(db,calls,id){
 const file=path.resolve(__dirname,'../cloudfunctions/coupleHub/index.js')
 const sdk={init(){},database:()=>db,getWXContext:()=>({OPENID:id,APPID:'local'})}
 const api={},load=createRequire(file)
 function resolver(name){
  if(name==='wx-server-sdk')return sdk
  if(name==='./recognition')return {createRecognizer:e=>createRecognizer(e,http(calls))}
  return load(name)
 }
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{exports:api,require:resolver,process:{env}},{filename:file})
 return phone(id,d=>api.main(d))
}
test('从两台模拟手机进入云函数，照片和录音分别组包，拒绝授权与放弃预览不联网',async()=>{
 const db=simulatedDb(),calls=[]
 const a=link(db,calls,'account-a'),b=link(db,calls,'account-b')
 const {code}=await a.app.coupleAction('invite')
 await b.app.coupleAction('join',{code});await a.app.coupleAction('status')
 await Promise.all([a.app.globalData.cloudSyncPromise,b.app.globalData.cloudSyncPromise])
 const p=a.page('assistant'),q=b.page('assistant')
 await p.onShow();await q.onShow()
 assert.equal(p.data.mediaAvailable,true)
 a.wx.chooseMedia=({success})=>success({tempFiles:[{tempFilePath:'demo.jpg'}]})
 a.wx.getFileSystemManager=()=>({readFile:o=>o.success({data:picture})})
 p.takePhoto();p.cancelMedia();await p.recognizeMedia()
 b.wx.getRecorderManager=()=>{let fail;return {onError:f=>fail=f,onStop(){},start:()=>fail()}}
 q.recordVoice();assert.match(q.data.mediaError,/权限/)
 assert.equal(calls.length,0)
 p.takePhoto();await Promise.all([p.recognizeMedia(),p.recognizeMedia()])
 assert.equal(calls.length,1);assert.equal(p.data.mediaText,'鸡蛋、番茄')
 p.useMedia();await p.planTable();assert.ok(p.data.tableResult,p.data.tableError)
 let finish
 b.wx.getRecorderManager=()=>({onError(){},onStop:f=>finish=f,start(){},stop:()=>finish({duration:2000,tempFilePath:'clip.mp3'})})
 b.wx.getFileSystemManager=()=>({readFile:o=>o.success({data:clip})})
 q.recordVoice();q.stopVoice();await q.recognizeMedia();q.useMedia()
 assert.equal(q.data.draft,'今晚吃什么')
 assert.equal(calls.length,2)
 assert.equal(calls[0].options.hostname,'workspace-demo.cn-beijing.maas.aliyuncs.com')
 assert.equal(calls[0].json.messages[0].content[0].image_url.url,'data:image/jpeg;base64,'+picture)
 assert.equal(calls[1].json.messages[0].content[0].input_audio.data,'data:audio/mpeg;base64,'+clip)
 for(const call of calls){
   assert.doesNotMatch(JSON.stringify(call.json),/account-a|account-b|local-placeholder/)
   assert.equal(call.json.stream,false)
 }
 assert.ok(![...db.dump()].some(([k])=>k.startsWith('bubu_orders/')))
})
test('服务未配置、响应限流、连接超时不会自动重试',async t=>{
 assert.equal(createRecognizer({}),null)
 const calls=[]
 const args={kind:'image',data:picture,mime:'image/jpeg'}
 await assert.rejects(createRecognizer(env,http(calls,429))(args))
 assert.equal(calls.length,1)
 t.mock.timers.enable({apis:['setTimeout']})
 let ended=0
 const hanging=createRecognizer(env,()=>{
   const req=new EventEmitter()
   req.destroy=()=>{ended++;req.emit('close')}
   req.end=()=>{}
   return req
 })
 const result=assert.rejects(hanging(args))
 t.mock.timers.tick(12001);await result;assert.equal(ended,1)
})
test('临期提醒只在本厨房出现，打开冰箱可处理，删除模拟食材后消失',async()=>{
 const {a,b,other,service,open}=await kitchen()
 const {code}=await other.app.coupleAction('invite')
 await service({action:'join',code},'outsider');await other.app.coupleAction('status')
 await other.app.globalData.cloudSyncPromise
 await a.app.coupleAction('fridge',{op:'add',date:day(),revision:0,name:'草莓',unit:'盒',amount:1,expires:day()})
 const q=await open(b),z=await open(other)
 assert.ok(q.data.overviewToday.reminders.some(x=>x.text.includes('草莓')))
 assert.ok(!JSON.stringify(z.data.overviewToday).includes('草莓'))
 await q.goReminder(event({target:'fridge'}))
 assert.ok(q.data.fridgeOpen)
 assert.equal(q.data.fridgeItems[0].name,'草莓')
 await q.removeFridge(event({index:0}));await q.removeFridge(event({index:0}))
 q.onHide();await q.onShow()
 assert.ok(!JSON.stringify(q.data.overviewToday).includes('草莓'))
})
